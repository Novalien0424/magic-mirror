import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { bootSequence } from '../../src/main/boot'
import { createConfigService, type ConfigService } from '../../src/main/config-service'
import type { MirrorConfig } from '../../src/shared/types'
import { avatarCatalogFor } from '../../src/shared/avatar-profiles'
import type { ConsoleConfigDiff } from '../../src/shared/console-types'

type ProbeStatus = 'available' | 'unavailable'

interface TestRuntimeOptions {
  readonly operatorLoopActive?: () => boolean
  readonly currentMirrorMode?: () => 'conversation' | 'studio' | 'magic'
  readonly configService?: ConfigService
  readonly useRealResolution?: boolean
  readonly onFatalFailure?: (reason: string) => void
  readonly rebuildWakeOwner?: () => Promise<{ status: 'success' | 'failed'; reason: string }>
  readonly read?: () => Promise<unknown>
  readonly completeSleepForDemo?: boolean
  readonly clientSecretBroker?: {
    issue?(request: unknown): Promise<unknown>
    probeModelAvailability(request: { readonly modelId: string }): Promise<{ readonly status: ProbeStatus }>
  }
  readonly realtimeDialogue?: unknown
  readonly openSqlite?: () => unknown
  readonly initialize?: () => Promise<unknown>
  readonly wake?: { readonly phrase: string; readonly modelVersion: string; readonly packageId: string }
  readonly wakeMicrophoneHandoff?: {
    release(): Promise<{ readonly status: 'success' | 'failed'; readonly reason: string }>
    acquire(): Promise<{ readonly status: 'success' | 'failed' | 'degraded'; readonly reason: string }>
  }
  readonly dispatchRealtimeRuntimeCommand?: (command: { readonly operation: string }) => {
    readonly status: 'success'
    readonly reason: 'runtime_command_delivered'
  }
  readonly scheduleRealtimeTimer?: (callback: () => void, delayMs: number) => unknown
  readonly cancelRealtimeTimer?: (handle: unknown) => void
  readonly isPackaged?: boolean
  readonly events?: unknown[]
}

function createTestRuntime(options: TestRuntimeOptions = {}) {
  let session = 0
  const runtime = bootSequence({
    operatorLoopActive: options.operatorLoopActive,
    currentMirrorMode: options.currentMirrorMode,
    mirrorModeForSession: options.currentMirrorMode,
    onFatalFailure: options.onFatalFailure,
    rebuildWakeOwner: options.rebuildWakeOwner,
    createRealtimeSessionId: () => `session-${++session}`,
    completeSleepForDemo: options.completeSleepForDemo,
    isPackaged: options.isPackaged,
    createTelemetry: () => ({
      emit(event: unknown) { options.events?.push(event) },
      readPage: () => ({ events: [], nextBeforeSequence: null }),
      flush: async () => {},
      close: async () => {},
    } as never),
    configService: options.configService ?? {
      initialize: options.initialize ?? (async () => ({ active: { wake: options.wake } })),
      read: options.read ?? (async () => ({ active: { wake: options.wake } })),
    } as never,
    resolveModelSettings: options.useRealResolution ? undefined : () => ({
      active: {
        slot: 'active',
        configVersion: 1,
        fingerprint: 'a'.repeat(64),
        realtimeDialogue: options.realtimeDialogue,
        inputTranscription: 'configured-transcription-model',
        memoryExtractor: 'configured-memory-model',
        voice: 'marin',
        reasoningEffort: 'low',
        turnDetectionProfile: 'semantic-vad-interruptible',
      },
    } as never),
    clientSecretBroker: options.clientSecretBroker as never,
    openSqlite: (options.openSqlite ?? (() => ({ close() {} }))) as never,
    createMockModuleFactory: () => ({ create: () => ({}) } as never),
    createModuleRegistry: () => ({
      getStatus: () => 'not_implemented',
      snapshot: () => ({}),
      probe: async () => ({ status: 'not_implemented' }),
    } as never),
    wakeMicrophoneHandoff: options.wakeMicrophoneHandoff,
    dispatchRealtimeRuntimeCommand: options.dispatchRealtimeRuntimeCommand ?? (() => ({
      status: 'success',
      reason: 'runtime_command_delivered',
    })),
    scheduleRealtimeTimer: options.scheduleRealtimeTimer,
    cancelRealtimeTimer: options.cancelRealtimeTimer,
    mockDraftProbe: async () => ({ result: 'mock_passed', reason: 'cause=all_configured_ids_observed' }),
  })
  return runtime
}

async function startRuntime(runtime: ReturnType<typeof createTestRuntime>): Promise<void> {
  await runtime.ready
  const result = await runtime.manualStart()
  expect(result).toEqual({ status: 'success', reason: 'runtime_command_delivered' })
}

afterEach(() => vi.useRealTimers())

describe('operator loop lifecycle ownership', () => {
  it('blocks manual and wake activation while operator playback owns the surface', async () => {
    let loop = true
    const dispatch = vi.fn(() => ({ status: 'success' as const, reason: 'runtime_command_delivered' as const }))
    const runtime = createTestRuntime({ operatorLoopActive: () => loop, dispatchRealtimeRuntimeCommand: dispatch })
    await runtime.ready
    expect(await runtime.manualStart()).toMatchObject({ status: 'ignored', reason: 'operator_loop_active' })
    await runtime.handleSimulator({ type: 'wake' })
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    expect(dispatch).not.toHaveBeenCalled()
    loop = false
    await startRuntime(runtime)
    expect(runtime.snapshot().lifecycle).toBe('activating')
    await runtime.shutdown()
  })
  it.each([false, true])('waits for renderer stop when replacing an active=%s session', async connected => {
    let loop = false
    const commands: string[] = []
    const runtime = createTestRuntime({ operatorLoopActive: () => loop, dispatchRealtimeRuntimeCommand: command => {
      commands.push(command.operation); return { status: 'success', reason: 'runtime_command_delivered' }
    } })
    await startRuntime(runtime)
    if (connected) await runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    loop = true
    await runtime.suspendForOperatorLoop?.()
    expect(runtime.snapshot().lifecycle).toBe('suspending')
    expect(commands).toEqual(['start', 'stop'])
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    await runtime.shutdown()
  })
})

describe('Main lifecycle remediation', () => {
  const success = { status: 'success' as const, reason: 'synthetic_ready' }
  async function active(options: TestRuntimeOptions = {}) {
    const runtime = createTestRuntime(options)
    await startRuntime(runtime)
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    return runtime
  }
  it.each(['config', 'sqlite'] as const)('keeps persistent %s faults in stable Maintenance with Console available', async failure => {
    vi.useFakeTimers()
    const fatal = vi.fn(), rebuild = vi.fn(async () => success)
    const runtime = createTestRuntime({ onFatalFailure: fatal, rebuildWakeOwner: rebuild,
      ...(failure === 'config' ? { initialize: async () => { throw Error('synthetic_invalid_config') } }
        : { openSqlite: () => ({ ok: false, error: { code: 'sqlite_open_failed', reason: 'open_failed' } }) }) })
    await runtime.ready
    const original = runtime.snapshot()
    expect(original.lifecycle).toBe('maintenance')
    runtime.handleMirrorRendererGone()
    await runtime.handleMirrorRendererReady()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'maintenance', lastError: original.lastError, maintenance: original.maintenance })
    expect(runtime.console.getOverview().ok).toBe(true)
    expect(fatal).not.toHaveBeenCalled()
    expect(rebuild).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it.each(['start_media_stream_timeout', 'start_cleanup_failed'])('waits for renderer release after %s before restoring wake', async reason => {
    vi.useFakeTimers()
    const fatal = vi.fn(), acquire = vi.fn(async () => success), commands: string[] = []
    const runtime = createTestRuntime({ onFatalFailure: fatal,
      wakeMicrophoneHandoff: { release: async () => success, acquire },
      dispatchRealtimeRuntimeCommand: command => { commands.push(command.operation); return { status: 'success', reason: 'runtime_command_delivered' } } })
    await startRuntime(runtime)
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'failed', reason })
    expect(commands).toEqual(['start', 'stop'])
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'suspending', lastError: { module: 'audio', error_code: reason } })
    expect(runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'late_connected' })).toMatchObject({ status: 'ignored' })
    expect(acquire).not.toHaveBeenCalled()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    await vi.advanceTimersByTimeAsync(31_000)
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    expect(acquire).toHaveBeenCalledOnce()
    expect(fatal).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it('keeps wake closed while a late microphone request prevents cleanup', async () => {
    vi.useFakeTimers()
    const fatal = vi.fn(), rebuild = vi.fn(async () => success), acquire = vi.fn(async () => success), commands: string[] = []
    const runtime = createTestRuntime({ onFatalFailure: fatal, rebuildWakeOwner: rebuild,
      wakeMicrophoneHandoff: { release: async () => success, acquire },
      dispatchRealtimeRuntimeCommand: command => { commands.push(command.operation); return { status: 'success', reason: 'runtime_command_delivered' } } })
    await startRuntime(runtime)
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'failed', reason: 'start_media_stream_timeout' })
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'failed', reason: 'stop_start_media_stream_pending' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(commands).toEqual(['start', 'stop', 'stop'])
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
    expect(acquire).not.toHaveBeenCalled()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    expect(acquire).toHaveBeenCalledOnce()
    expect(rebuild).toHaveBeenCalledOnce()
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    expect(fatal).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it('treats activation timeout as cloud failure only after renderer stop, without using the audio retry', async () => {
    vi.useFakeTimers()
    const fatal = vi.fn(), rebuild = vi.fn(async () => success), acquire = vi.fn(async () => success), commands: string[] = []
    const runtime = createTestRuntime({ onFatalFailure: fatal, rebuildWakeOwner: rebuild,
      wakeMicrophoneHandoff: { release: async () => success, acquire },
      dispatchRealtimeRuntimeCommand: command => { commands.push(command.operation); return { status: 'success', reason: 'runtime_command_delivered' } } })
    await startRuntime(runtime)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(commands).toEqual(['start', 'stop'])
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'activating', maintenance: null,
      lastError: { module: 'openai', error_code: 'realtime_activation_timeout' } })
    expect(acquire).not.toHaveBeenCalled()
    expect(runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'late_connected' })).toMatchObject({ status: 'ignored' })
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    expect(acquire).toHaveBeenCalledOnce()
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'offlineLoop', maintenance: null,
      lastError: { module: 'openai', error_code: 'realtime_activation_timeout' } })
    expect(rebuild).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(commands).toEqual(['start', 'stop'])
    // A subsequent real stop failure still has its one audio recovery attempt.
    await runtime.handleSimulator({ type: 'cloud_recovery' })
    await runtime.manualStart()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    await runtime.manualStop()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'failed', reason: 'stop_cleanup_failed' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(commands.slice(-2)).toEqual(['stop', 'stop'])
    expect(fatal).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it.each(['audio', 'renderer'] as const)('lets a persistent core fault supersede pending %s recovery', async mode => {
    vi.useFakeTimers()
    const fatal = vi.fn(), rebuild = vi.fn(async () => success)
    const runtime = await active({ onFatalFailure: fatal, rebuildWakeOwner: rebuild })
    if (mode === 'renderer') runtime.handleMirrorRendererGone()
    else {
      await runtime.manualStop()
      await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'failed', reason: 'synthetic_stop_failure' })
    }
    await runtime.handleSimulator({ type: 'sqlite_failure' })
    await runtime.handleMirrorRendererReady()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'maintenance', lastError: { error_code: 'sqlite_open_failed' } })
    expect(fatal).not.toHaveBeenCalled()
    expect(rebuild).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it.each(['failed', 'ignored'] as const)('closes the old renderer after %s rollover before wake acquires', async status => {
    const calls: string[] = []
    const runtime = await active({ wakeMicrophoneHandoff: {
      release: async () => success, acquire: async () => { calls.push('wake_acquire'); return success },
    }, dispatchRealtimeRuntimeCommand: command => { calls.push(command.operation); return { status: 'success', reason: 'runtime_command_delivered' } } })
    await runtime.rolloverAtSafeBoundary()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'rollover', status, reason: 'rollover_setup_failed' })
    expect(runtime.snapshot().lifecycle).toBe('suspending')
    expect(calls).toEqual(['start', 'rollover', 'stop'])
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'ignored', reason: 'stop_no_active_session' })
    expect(calls).toEqual(['start', 'rollover', 'stop', 'wake_acquire'])
    expect(runtime.snapshot().lifecycle).toBe('offlineLoop')
    expect(runtime.snapshot().realtimeSessionId).toBeNull()
    await runtime.shutdown()
  })
  it('clears renderer authority and playback timers, then waits for replacement readiness', async () => {
    vi.useFakeTimers()
    const fatal = vi.fn(), acquire = vi.fn(async () => success)
    const runtime = await active({ onFatalFailure: fatal, wakeMicrophoneHandoff: { release: async () => success, acquire } })
    runtime.noteRealtimeActivity('assistant_playback_started', runtime.snapshot().realtimeSessionId!)
    runtime.handleMirrorRendererGone()
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'maintenance', realtimeSessionId: null })
    await expect(runtime.requestRealtimeClientSecret()).rejects.toMatchObject({ code: 'realtime_session_unavailable' })
    expect(acquire).not.toHaveBeenCalled()
    await runtime.handleMirrorRendererReady()
    expect(acquire).toHaveBeenCalledOnce()
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fatal).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it('exits through the configured supervisor boundary if renderer readiness never returns', async () => {
    vi.useFakeTimers()
    const fatal = vi.fn(), runtime = await active({ onFatalFailure: fatal })
    runtime.handleMirrorRendererGone()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fatal).toHaveBeenCalledExactlyOnceWith('maintenance_recovery_exhausted')
    await runtime.shutdown()
  })
  it('keeps authority closed when the renderer crashes before boot finishes', async () => {
    vi.useFakeTimers()
    let finishConfig!: (value: unknown) => void
    const acquire = vi.fn(async () => success), fatal = vi.fn()
    const runtime = createTestRuntime({ onFatalFailure: fatal,
      initialize: () => new Promise(resolve => { finishConfig = resolve }),
      wakeMicrophoneHandoff: { release: async () => success, acquire } })
    runtime.handleMirrorRendererGone()
    finishConfig({ active: {} })
    await runtime.ready
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
    expect(acquire).not.toHaveBeenCalled()
    await runtime.handleMirrorRendererReady()
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    expect(acquire).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fatal).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it('retries an audio owner once after a closed renderer receipt and sends RETRY_STARTUP', async () => {
    vi.useFakeTimers()
    const fatal = vi.fn(), rebuild = vi.fn(async () => success), acquire = vi.fn(async () => success), commands: string[] = []
    const runtime = await active({ onFatalFailure: fatal, rebuildWakeOwner: rebuild,
      wakeMicrophoneHandoff: { release: async () => success, acquire },
      dispatchRealtimeRuntimeCommand: command => { commands.push(command.operation); return { status: 'success', reason: 'runtime_command_delivered' } } })
    const states: string[] = []
    runtime.subscribe(snapshot => states.push(snapshot.lifecycle))
    await runtime.manualStop()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'failed', reason: 'stop_cleanup_failed' })
    await vi.advanceTimersByTimeAsync(1000)
    expect(commands).toEqual(['start', 'stop', 'stop'])
    expect(rebuild).not.toHaveBeenCalled()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    expect(rebuild).toHaveBeenCalledOnce()
    expect(acquire).toHaveBeenCalledOnce()
    expect(states).toContain('starting')
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(fatal).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it('bounds an unsuccessful owner rebuild and cancels recovery on shutdown', async () => {
    vi.useFakeTimers()
    const fatal = vi.fn(), rebuild = vi.fn(async () => ({ status: 'failed' as const, reason: 'synthetic_failed' }))
    const runtime = await active({ onFatalFailure: fatal, rebuildWakeOwner: rebuild })
    await runtime.manualStop()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'failed', reason: 'stop_cleanup_failed' })
    await vi.advanceTimersByTimeAsync(1000)
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'ignored', reason: 'stop_no_active_session' })
    await vi.advanceTimersByTimeAsync(14_000)
    expect(fatal).toHaveBeenCalledOnce()
    expect(rebuild).toHaveBeenCalledOnce()
    await runtime.shutdown()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fatal).toHaveBeenCalledOnce()
  })
  it('lets a confirmed unowned unavailable wake module degrade after a closed conversation', async () => {
    const runtime = await active({ wakeMicrophoneHandoff: { release: async () => success,
      acquire: async () => ({ status: 'degraded', reason: 'wake_worker_unavailable' }) } })
    await runtime.setWakeRuntimeStatus('failed', 'wake_worker_unavailable')
    await runtime.manualStop()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    expect(runtime.snapshot()).toMatchObject({ lifecycle: 'dormant', modules: { wake: 'failed' } })
    await runtime.shutdown()
  })
  it('keeps a real acquire failure in Maintenance when cloud recovery timers fire', async () => {
    vi.useFakeTimers()
    const runtime = await active({ wakeMicrophoneHandoff: { release: async () => success,
      acquire: async () => ({ status: 'failed', reason: 'wake_microphone_open_failed' }) } })
    await runtime.handleRealtimeFailure({ kind: 'ice', realtimeSessionId: runtime.snapshot().realtimeSessionId!, reason: 'ice_failed' })
    await vi.advanceTimersByTimeAsync(0)
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
    await vi.advanceTimersByTimeAsync(61_000)
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
    await runtime.shutdown()
  })
  it('serves published public controls, scenes and model files without Console or disk reads', async () => {
    const config = { wake: { phrase: 'synthetic-wake', modelVersion: 'v1', packageId: 'synthetic-package' },
      spells: [{ phrase: 'synthetic-spell' }], visualAssets: [], musicAssets: [], sceneActions: [], scenes: [], adapters: {},
      avatarCatalog: { activeAvatarId: 'synthetic-avatar', avatars: [{ id: 'synthetic-avatar', sleepPhrase: 'synthetic-sleep',
        spells: [{ phrase: 'synthetic-avatar-spell' }] }], models: [{ id: 'model-test', files: ['model.json'] }] } }
    const read = vi.fn(async () => ({ active: config, draft: config, previous: config }))
    const runtime = createTestRuntime({ read, initialize: read })
    await runtime.ready
    const count = read.mock.calls.length
    for (let i = 0; i < 20; i++) {
      expect(runtime.getPublishedControlPhrasesForRuntime()).toEqual(['synthetic-spell', 'synthetic-avatar-spell', 'synthetic-sleep', 'synthetic-wake', '魔鏡阿魔鏡'])
      expect(runtime.getAvatarModelForRuntime('model-test')?.files).toEqual(['model.json'])
      expect((await runtime.getPublishedSceneConfigForRuntime()).wake.phrase).toBe('synthetic-wake')
    }
    expect(read).toHaveBeenCalledTimes(count)
    await runtime.shutdown()
  })
  it('throws when control phrases are unavailable so the caller cannot extract control evidence', async () => {
    const runtime = createTestRuntime()
    await runtime.ready
    expect(() => runtime.getPublishedControlPhrasesForRuntime()).toThrow('memory_control_phrases_unavailable')
    await runtime.shutdown()
  })
  it('refreshes public caches for draft reads, publish and rollback while controls remain published', async () => {
    const source = JSON.parse(readFileSync('resources/config/default.json', 'utf8')) as MirrorConfig
    source.avatarCatalog = avatarCatalogFor(source)
    const files = new Map<string, string>([['/synthetic-default.json', JSON.stringify(source)]])
    const service = createConfigService({ configDir: '/synthetic-config', defaultConfigPath: '/synthetic-default.json',
      files: { ensureDirectory: async () => {}, readText: async path => files.get(path) ?? null, remove: async path => { files.delete(path) } },
      atomicWriter: { write: async (path, value) => { files.set(path, value) } }, events: { emit() {} } })
    const runtime = createTestRuntime({ configService: service, useRealResolution: true })
    await runtime.ready
    const original = runtime.getPublishedControlPhrasesForRuntime()
    const draft = structuredClone((await service.read()).draft)
    draft.avatarCatalog!.avatars[0]!.sleepPhrase = 'synthetic-new-sleep'
    draft.avatarCatalog!.models.push({ id: 'model-test', name: 'Synthetic', manifestFileName: 'test.model3.json', files: ['test.model3.json'] })
    await service.saveDraft(draft)
    const config = await runtime.console.getConfig()
    expect(config.ok).toBe(true)
    expect(runtime.getPublishedControlPhrasesForRuntime()).toEqual(original)
    expect(runtime.getAvatarModelForRuntime('model-test')?.files).toEqual(['test.model3.json'])
    const confirmation = (diff: ConsoleConfigDiff) => ({ operation: diff.operation, expectedActiveVersion: diff.expectedActiveVersion,
      changedPaths: diff.changed.map(change => change.path).sort(), nonModelChanges: diff.nonModelChanges, confirmationDigest: diff.confirmationDigest })
    expect((await runtime.console.testDraft()).ok).toBe(true)
    if (!config.ok) throw Error('synthetic_config_unavailable')
    const published = await runtime.console.publish(confirmation(config.value.publishDiff))
    expect(published.ok).toBe(true)
    expect(runtime.getPublishedControlPhrasesForRuntime()).toContain('synthetic-new-sleep')
    if (!published.ok) throw Error('synthetic_publish_failed')
    expect((await runtime.console.rollback(confirmation(published.value.rollbackDiff))).ok).toBe(true)
    expect(runtime.getPublishedControlPhrasesForRuntime()).toEqual(original)
    expect(runtime.getAvatarModelForRuntime('model-test')).toBeUndefined()
    await runtime.shutdown()
  })
  describe('after a failed config refresh', () => {
    async function staleRuntime() {
      const source = JSON.parse(readFileSync('resources/config/default.json', 'utf8')) as MirrorConfig
      source.avatarCatalog = avatarCatalogFor(source)
      const files = new Map<string, string>([['/refresh-default.json', JSON.stringify(source)]])
      const raw = createConfigService({ configDir: '/refresh-config', defaultConfigPath: '/refresh-default.json',
        files: { ensureDirectory: async () => {}, readText: async path => files.get(path) ?? null, remove: async path => { files.delete(path) } },
        atomicWriter: { write: async (path, value) => { files.set(path, value) } }, events: { emit() {} } })
      const state = { failReads: 0, reads: 0, gate: null as Promise<void> | null }
      const service: ConfigService = { initialize: () => raw.initialize(), saveDraft: candidate => raw.saveDraft(candidate),
        deleteAvatar: id => raw.deleteAvatar(id), rollback: () => raw.rollback(), diff: (from, to) => raw.diff(from, to),
        read: async () => {
          state.reads += 1
          await state.gate
          if (state.failReads > 0) { state.failReads -= 1; throw Error('synthetic_read_failed') }
          return raw.read()
        },
        // Both the refresh and its one immediate retry fail after this publish.
        publish: async () => { const result = await raw.publish(); state.failReads = 2; return result } }
      const events: Array<{ event?: string; status?: string; reason?: string }> = []
      const runtime = createTestRuntime({ configService: service, useRealResolution: true, events: events as unknown[],
        clientSecretBroker: { issue: async () => ({ value: 'synthetic-secret', expiresAt: 9999999999 }), probeModelAvailability: async () => ({ status: 'available' }) } })
      await runtime.ready
      const draft = structuredClone((await service.read()).draft)
      draft.avatarCatalog!.avatars[0]!.sleepPhrase = 'synthetic-refresh-sleep'
      await service.saveDraft(draft)
      expect((await runtime.console.testDraft()).ok).toBe(true)
      const config = await runtime.console.getConfig()
      if (!config.ok) throw Error('synthetic_config_unavailable')
      const diff = config.value.publishDiff
      expect(await runtime.console.publish({ operation: diff.operation, expectedActiveVersion: diff.expectedActiveVersion,
        changedPaths: diff.changed.map(change => change.path).sort(), nonModelChanges: diff.nonModelChanges, confirmationDigest: diff.confirmationDigest }))
        .toEqual({ ok: false, error: 'console_config_refresh_failed', reason: 'cause=refresh_failed' })
      expect(() => runtime.getPublishedControlPhrasesForRuntime()).toThrow('memory_control_phrases_unavailable')
      const retried = () => events.filter(event => event.event === 'config_refresh_retried')
      return { runtime, state, retried }
    }

    it('re-runs the refresh once at session start and serves the newly published config', async () => {
      const { runtime, state, retried } = await staleRuntime()
      await startRuntime(runtime)
      const reads = state.reads
      const bundle = await runtime.requestRealtimeClientSecret()
      expect(bundle.identity).toEqual({ realtimeSessionId: 'session-1', sessionGeneration: 1 })
      expect(state.reads).toBe(reads + 1)
      expect(runtime.getPublishedControlPhrasesForRuntime()).toContain('synthetic-refresh-sleep')
      expect(retried()).toEqual([expect.objectContaining({ status: 'success', reason: 'cause=session_start;result=recovered' })])
      await runtime.requestRealtimeClientSecret()
      expect(state.reads).toBe(reads + 1)
      await runtime.shutdown()
    })

    it('refuses with the existing reason when the retried refresh fails too', async () => {
      const { runtime, state, retried } = await staleRuntime()
      state.failReads = Number.POSITIVE_INFINITY
      await startRuntime(runtime)
      const reads = state.reads
      await expect(runtime.requestRealtimeClientSecret()).rejects.toThrow('realtime_client_secret_unavailable')
      expect(state.reads).toBe(reads + 1)
      expect(retried()).toEqual([expect.objectContaining({ status: 'failed', error_code: 'console_config_refresh_failed',
        reason: 'cause=session_start;result=refresh_failed' })])
      await runtime.shutdown()
    })

    it('awaits a refresh already in flight instead of starting a second one', async () => {
      const { runtime, state, retried } = await staleRuntime()
      await startRuntime(runtime)
      let open!: () => void
      state.gate = new Promise(resolve => { open = resolve })
      const reads = state.reads
      const models = runtime.console.getModels()
      await new Promise(resolve => setImmediate(resolve))
      expect(state.reads).toBe(reads + 1)
      const secret = runtime.requestRealtimeClientSecret()
      await new Promise(resolve => setImmediate(resolve))
      expect(state.reads).toBe(reads + 1)
      state.gate = null
      open()
      expect((await models).ok).toBe(true)
      await secret
      // One shared refresh plus the Models read itself.
      expect(state.reads).toBe(reads + 2)
      expect(retried()).toEqual([expect.objectContaining({ status: 'success' })])
      await runtime.shutdown()
    })
  })

  it('pins skill authorization across publication and applies the new selection at the next conversation', async () => {
    const source = JSON.parse(readFileSync('resources/config/default.json', 'utf8')) as MirrorConfig
    source.avatarCatalog = avatarCatalogFor(source)
    const files = new Map<string, string>([['/skills-default.json', JSON.stringify(source)]])
    const service = createConfigService({ configDir: '/skills-config', defaultConfigPath: '/skills-default.json',
      files: { ensureDirectory: async () => {}, readText: async path => files.get(path) ?? null, remove: async path => { files.delete(path) } },
      atomicWriter: { write: async (path, value) => { files.set(path, value) } }, events: { emit() {} } })
    const runtime = createTestRuntime({ configService: service, useRealResolution: true, currentMirrorMode: () => 'studio',
      clientSecretBroker: { issue: async () => ({ value: 'synthetic-secret', expiresAt: 9999999999 }), probeModelAvailability: async () => ({ status: 'available' }) } })
    await startRuntime(runtime)
    const first = await runtime.requestRealtimeClientSecret()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    expect(first.avatar?.skills?.imageGeneration).toBe(true)
    const draft = structuredClone((await service.read()).draft)
    draft.avatarCatalog!.avatars[0]!.skills = { imageGeneration: false }
    await service.saveDraft(draft)
    const config = await runtime.console.getConfig()
    expect((await runtime.console.testDraft()).ok).toBe(true)
    if (!config.ok) throw Error('synthetic_config_unavailable')
    const diff = config.value.publishDiff
    expect((await runtime.console.publish({ operation: diff.operation, expectedActiveVersion: diff.expectedActiveVersion,
      changedPaths: diff.changed.map(c => c.path).sort(), nonModelChanges: diff.nonModelChanges, confirmationDigest: diff.confirmationDigest })).ok).toBe(true)
    expect(runtime.getAvatarSkillsForRuntime().imageGeneration).toBe(false)
    expect(runtime.getAvatarSkillsForRuntime(first.identity).imageGeneration).toBe(true)
    expect((await runtime.requestRealtimeClientSecret()).avatar?.skills?.imageGeneration).toBe(true)
    expect((await runtime.getPublishedWakeConfigForRuntime()).phrase).toBe(source.wake.phrase)
    await runtime.rolloverAtSafeBoundary()
    const rollover = await runtime.requestRealtimeClientSecret()
    expect(rollover.identity).not.toEqual(first.identity)
    expect(rollover.avatar?.skills?.imageGeneration).toBe(true)
    expect(runtime.getAvatarSkillsForRuntime(rollover.identity).imageGeneration).toBe(true)
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'rollover', status: 'success', reason: 'rolled_over' })
    await runtime.manualStop()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
    await runtime.manualStart()
    const next = await runtime.requestRealtimeClientSecret()
    expect(next.identity).not.toEqual(first.identity)
    expect(next.avatar?.skills?.imageGeneration).toBe(false)
    expect(next.avatar?.experience?.defaultMode).toBe('conversation')
    expect(runtime.getAvatarSkillsForRuntime(next.identity).imageGeneration).toBe(false)
    expect(runtime.getAvatarSkillsForRuntime({ realtimeSessionId: 'forged', sessionGeneration: 99 }).imageGeneration).toBe(false)
    await runtime.shutdown()
  })
})

describe('BootRuntime realtime runtime outcome reason', () => {
  it('completes media-requested sleep through the offline simulator without stopping a nonexistent renderer session', async () => {
    const dispatch = vi.fn(() => ({ status: 'success' as const, reason: 'runtime_command_delivered' as const }))
    const runtime = createTestRuntime({ completeSleepForDemo: true, dispatchRealtimeRuntimeCommand: dispatch })
    await runtime.ready
    expect((await runtime.handleSimulator({ type: 'wake' })).op).toBe('success')
    expect(runtime.snapshot().lifecycle).toBe('active')
    expect(await runtime.requestSleep()).toEqual({ status: 'success', reason: 'simulated_sleep_handoff' })
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    expect(runtime.snapshot().realtimeSessionId).toBeNull()
    expect(dispatch).not.toHaveBeenCalled()
    await runtime.shutdown()
  })
  it('makes the sanitized failed reason readable before OfflineLoop subscribers run', async () => {
    const runtime = createTestRuntime()
    await startRuntime(runtime)

    const observedReasons: Array<string | null> = []
    runtime.subscribe(() => observedReasons.push(runtime.getLastRealtimeRuntimeOutcomeReason()))

    const result = runtime.handleRealtimeRuntimeOutcome({
      operation: 'start',
      status: 'failed',
      reason: 'broker_failed',
    })

    expect(result).toEqual({ status: 'failed', reason: 'broker_failed' })
    expect(runtime.snapshot().lifecycle).toBe('offlineLoop')
    expect(runtime.getLastRealtimeRuntimeOutcomeReason()).toBe('broker_failed')
    expect(observedReasons).toContain('broker_failed')
  })

  it('clears the reason when a new manual start begins and on shutdown', async () => {
    const runtime = createTestRuntime()
    await startRuntime(runtime)
    runtime.handleRealtimeRuntimeOutcome({
      operation: 'start',
      status: 'failed',
      reason: 'broker_failed',
    })
    expect(runtime.getLastRealtimeRuntimeOutcomeReason()).toBe('broker_failed')

    await runtime.handleSimulator({ type: 'cloud_recovery' })
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    await runtime.manualStart()
    expect(runtime.getLastRealtimeRuntimeOutcomeReason()).toBeNull()

    await runtime.shutdown()
    expect(runtime.getLastRealtimeRuntimeOutcomeReason()).toBeNull()
  })
})

describe('BootRuntime configured model availability probe', () => {
  it('pauses idle throughout avatar speech, ignores late transcripts, and grants a full interval after playback', async () => {
    vi.useFakeTimers()
    const operations: string[] = []
    const runtime = createTestRuntime({
      dispatchRealtimeRuntimeCommand: (command) => {
        operations.push(command.operation)
        return { status: 'success', reason: 'runtime_command_delivered' }
      },
      scheduleRealtimeTimer: (callback, delayMs) => setTimeout(callback, delayMs),
      cancelRealtimeTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    })
    try {
      await startRuntime(runtime)
      runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
      const sessionId = runtime.snapshot().realtimeSessionId!
      await vi.advanceTimersByTimeAsync(299_000)
      runtime.noteRealtimeActivity('assistant_playback_started', sessionId)
      runtime.noteRealtimeActivity('user_turn', sessionId)
      await vi.advanceTimersByTimeAsync(390_000)
      expect(runtime.snapshot().lifecycle).toBe('active')
      expect(operations).toEqual(['start'])
      runtime.noteRealtimeActivity('assistant_playback', 'stale-session')
      await vi.advanceTimersByTimeAsync(301_000)
      expect(operations).toEqual(['start'])
      runtime.noteRealtimeActivity('assistant_playback', sessionId)
      await vi.advanceTimersByTimeAsync(299_999)
      expect(operations).toEqual(['start'])
      await vi.advanceTimersByTimeAsync(1)
      expect(operations).toEqual(['start', 'stop'])
      runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'stopped' })
      await startRuntime(runtime)
      runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
      runtime.noteRealtimeActivity('assistant_playback_started', sessionId)
      await vi.advanceTimersByTimeAsync(300_000)
      expect(operations).toEqual(['start', 'stop', 'start', 'stop'])
    } finally {
      await runtime.shutdown()
      vi.useRealTimers()
    }
  })

  it('holds idle for scenes and overlapping speech, ignores stale finishes, and resumes the full interval', async () => {
    vi.useFakeTimers()
    const runtime = createTestRuntime({ scheduleRealtimeTimer: (fn, ms) => setTimeout(fn, ms),
      cancelRealtimeTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) })
    try {
      await startRuntime(runtime)
      runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
      const session = runtime.snapshot().realtimeSessionId!
      await vi.advanceTimersByTimeAsync(299_000)
      runtime.noteSceneActivity('started', 'scene-a')
      runtime.noteRealtimeActivity('user_turn', session)
      runtime.noteRealtimeActivity('assistant_playback_started', session)
      runtime.noteRealtimeActivity('assistant_playback', session)
      await vi.advanceTimersByTimeAsync(600_000)
      expect(runtime.snapshot().lifecycle).toBe('active')
      runtime.noteSceneActivity('started', 'scene-b')
      runtime.noteSceneActivity('finished', 'scene-a')
      runtime.noteSceneActivity('finished', 'stale-run')
      await vi.advanceTimersByTimeAsync(301_000)
      expect(runtime.snapshot().lifecycle).toBe('active')
      runtime.noteRealtimeActivity('assistant_playback_started', session)
      runtime.noteSceneActivity('finished', 'scene-b')
      await vi.advanceTimersByTimeAsync(301_000)
      expect(runtime.snapshot().lifecycle).toBe('active')
      runtime.noteRealtimeActivity('assistant_playback', session)
      await vi.advanceTimersByTimeAsync(299_999)
      expect(runtime.snapshot().lifecycle).toBe('active')
      await vi.advanceTimersByTimeAsync(1)
      expect(runtime.snapshot().lifecycle).toBe('suspending')
    } finally { await runtime.shutdown(); vi.useRealTimers() }
  })

  it('owns one resettable configured 300-second Developer Mode idle timer and dispatches idle stop', async () => {
    const timers = new Map<number, { callback: () => void; delayMs: number }>()
    let nextHandle = 0
    const cancelled: number[] = []
    const operations: string[] = []
    const runtime = createTestRuntime({
      scheduleRealtimeTimer: (callback, delayMs) => {
        const handle = ++nextHandle
        timers.set(handle, { callback, delayMs })
        return handle
      },
      cancelRealtimeTimer: (handle) => {
        cancelled.push(handle as number)
        timers.delete(handle as number)
      },
      dispatchRealtimeRuntimeCommand: (command) => {
        operations.push(command.operation)
        return { status: 'success', reason: 'runtime_command_delivered' }
      },
    })

    await runtime.ready
    await runtime.manualStart()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    const firstIdle = [...timers.entries()].find(([, timer]) => timer.delayMs === 300_000)
    expect(firstIdle).toBeDefined()

    runtime.noteRealtimeActivity('user_turn')
    const activeIdleTimers = [...timers.entries()].filter(([, timer]) => timer.delayMs === 300_000)
    expect(activeIdleTimers).toHaveLength(1)
    expect(cancelled).toContain(firstIdle?.[0])

    activeIdleTimers[0]?.[1].callback()
    await vi.waitFor(() => expect(operations).toEqual(['start', 'stop']))
    expect(runtime.snapshot().lifecycle).toBe('suspending')
  })

  it('keeps the published 300-second idle duration outside Developer Mode', async () => {
    const delays: number[] = []
    const runtime = createTestRuntime({
      isPackaged: true,
      scheduleRealtimeTimer: (_callback, delayMs) => {
        delays.push(delayMs)
        return delays.length
      },
      cancelRealtimeTimer: () => {},
    })

    await runtime.ready
    await runtime.manualStart()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })

    expect(delays).toContain(300_000)
  })

  it('releases wake capture before Realtime start and reacquires only after renderer stop', async () => {
    const calls: string[] = []
    const runtime = createTestRuntime({
      wakeMicrophoneHandoff: {
        release: async () => {
          calls.push('wake_release')
          return { status: 'success', reason: 'wake_microphone_released' }
        },
        acquire: async () => {
          calls.push('wake_acquire')
          return { status: 'success', reason: 'wake_microphone_acquired' }
        },
      },
      dispatchRealtimeRuntimeCommand: (command) => {
        calls.push(`renderer_${command.operation}`)
        return { status: 'success', reason: 'runtime_command_delivered' } as const
      },
    })
    await runtime.ready

    await runtime.manualStart()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    await runtime.manualStop()
    await runtime.handleRealtimeRuntimeOutcome({ operation: 'stop', status: 'success', reason: 'closed' })

    expect(calls).toEqual(['wake_release', 'renderer_start', 'renderer_stop', 'wake_acquire'])
    expect(runtime.snapshot().lifecycle).toBe('dormant')
  })

  it('enters Maintenance without dispatch when wake microphone release fails', async () => {
    let dispatches = 0
    const runtime = createTestRuntime({
      wakeMicrophoneHandoff: {
        release: async () => ({ status: 'failed', reason: 'wake_worker_unavailable' }),
        acquire: async () => ({ status: 'success', reason: 'wake_microphone_acquired' }),
      },
      dispatchRealtimeRuntimeCommand: () => {
        dispatches += 1
        return { status: 'success', reason: 'runtime_command_delivered' } as const
      },
    })

    const result = await runtime.manualStart()

    expect(result).toEqual({ status: 'failed', reason: 'wake_microphone_release_failed' })
    expect(dispatches).toBe(0)
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
  })

  it('enters Maintenance if wake capture cannot reacquire after renderer stop', async () => {
    const runtime = createTestRuntime({
      wakeMicrophoneHandoff: {
        release: async () => ({ status: 'success', reason: 'wake_microphone_released' }),
        acquire: async () => ({ status: 'failed', reason: 'wake_worker_unavailable' }),
      },
    })
    await runtime.ready
    await runtime.manualStart()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    await runtime.manualStop()

    const result = await runtime.handleRealtimeRuntimeOutcome({
      operation: 'stop',
      status: 'success',
      reason: 'closed',
    })

    expect(result).toEqual({ status: 'failed', reason: 'wake_microphone_acquire_failed' })
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
  })

  it('does not reacquire wake or enter cloud recovery when renderer cleanup failed', async () => {
    const acquire = vi.fn(async () => ({ status: 'success' as const, reason: 'wake_microphone_acquired' }))
    const runtime = createTestRuntime({ wakeMicrophoneHandoff: {
      release: async () => ({ status: 'success', reason: 'wake_microphone_released' }), acquire,
    } })
    await runtime.ready; await runtime.manualStart()
    runtime.handleRealtimeRuntimeOutcome({ operation: 'start', status: 'success', reason: 'connected' })
    const realtimeSessionId = runtime.snapshot().realtimeSessionId!
    await runtime.handleRealtimeFailure({ kind: 'ice', realtimeSessionId, reason: 'realtime_cleanup_failed' })
    expect(runtime.snapshot().lifecycle).toBe('maintenance')
    expect(acquire).not.toHaveBeenCalled()
  })

  it('publishes the Main-only wake config and updates wake status without gating lifecycle', async () => {
    const wake = {
      phrase: '魔鏡阿魔鏡',
      modelVersion: 'test-v1',
      packageId: 'magic-mirror-zh-test-v1',
    }
    const runtime = createTestRuntime({ wake })

    const published = await runtime.getPublishedWakeConfigForRuntime()
    await runtime.setWakeRuntimeStatus('degraded', 'wake_package_manifest_invalid')

    expect(published).toEqual(wake)
    expect(Object.isFrozen(published)).toBe(true)
    expect(runtime.snapshot().modules.wake).toBe('degraded')
    expect(runtime.snapshot().lifecycle).not.toBe('maintenance')
  })

  it('keeps Magic Mirror and Studio wake phrases independent of the published Chat phrase', async () => {
    const wake = { phrase: '有請渡鴉大人', modelVersion: 'test-v1', packageId: 'magic-mirror-zh-test-v1' }
    let mode: 'conversation' | 'studio' | 'magic' = 'studio'
    const runtime = createTestRuntime({ wake, currentMirrorMode: () => mode })
    expect(await runtime.getPublishedWakeConfigForRuntime()).toEqual({ ...wake, phrase: '招喚渡鴉使者' })
    mode = 'magic'
    expect(await runtime.getPublishedWakeConfigForRuntime()).toEqual({ ...wake, phrase: '魔鏡阿魔鏡' })
    mode = 'conversation'
    expect(await runtime.getPublishedWakeConfigForRuntime()).toEqual(wake)
  })

  it('uses the published Magic Mirror phrase for detection and the session transcription hint', async () => {
    const source = JSON.parse(readFileSync('resources/config/default.json', 'utf8')) as MirrorConfig
    source.avatarCatalog = avatarCatalogFor(source)
    const avatar = source.avatarCatalog.avatars[0]!
    avatar.magicWakePhrase = '魔鏡你好'
    avatar.wakeTuning = { enabled: true, phrase: source.wake.phrase, threshold: 0.55 }
    const runtime = createTestRuntime({
      currentMirrorMode: () => 'magic', initialize: async () => ({ active: source }), read: async () => ({ active: source }),
      realtimeDialogue: 'configured-realtime-model',
      clientSecretBroker: { issue: async () => ({ value: 'synthetic-secret', expiresAt: 9999999999 }), probeModelAvailability: async () => ({ status: 'available' }) },
    })
    await startRuntime(runtime)
    expect(await runtime.getPublishedWakeConfigForRuntime()).toEqual({ ...source.wake, phrase: '魔鏡你好' })
    expect((await runtime.requestRealtimeClientSecret()).avatar?.wakePhrase).toBe('魔鏡你好')
    await runtime.shutdown()
  })

  it('selects only the published tuning for the current mode and active avatar', async () => {
    const source = JSON.parse(readFileSync('resources/config/default.json', 'utf8')) as MirrorConfig
    source.avatarCatalog = avatarCatalogFor(source)
    const avatar = source.avatarCatalog.avatars[0]!
    avatar.wakeTuning = { enabled: true, phrase: source.wake.phrase, threshold: 0.55 }
    avatar.magicWakeTuning = { enabled: true, phrase: '魔鏡阿魔鏡', threshold: 0.23 }
    avatar.studioWakeTuning = { enabled: true, phrase: '招喚渡鴉使者', score: 1.2 }
    // Even when Chat and Magic Mirror use identical words, their tuning stays independent.
    let mode: 'conversation' | 'studio' | 'magic' = 'conversation'
    const runtime = createTestRuntime({
      currentMirrorMode: () => mode, initialize: async () => ({ active: source }), read: async () => ({ active: source }),
    })
    expect(await runtime.getPublishedWakeConfigForRuntime()).toMatchObject({ tuning: avatar.wakeTuning })
    mode = 'magic'
    expect(await runtime.getPublishedWakeConfigForRuntime()).toMatchObject({ phrase: '魔鏡阿魔鏡', tuning: avatar.magicWakeTuning })
    mode = 'studio'
    expect(await runtime.getPublishedWakeConfigForRuntime()).toMatchObject({ phrase: '招喚渡鴉使者', tuning: avatar.studioWakeTuning })
    await runtime.shutdown()
  })

  it('publishes the validated Main-only session model snapshot after ready', async () => {
    const runtime = createTestRuntime({ realtimeDialogue: 'configured-realtime-model' })

    const snapshot = await runtime.getPublishedSessionModelSnapshotForDiagnostics()

    expect(snapshot).toEqual(expect.objectContaining({
      configVersion: 1,
      fingerprint: 'a'.repeat(64),
      sdkVersion: '0.20.0',
      realtimeDialogue: 'configured-realtime-model',
      inputTranscription: 'configured-transcription-model',
      voice: 'marin',
    }))
    expect(Object.isFrozen(snapshot)).toBe(true)
  })

  it('waits for ready, probes the validated active model, and returns available unchanged', async () => {
    let releaseInitialize!: () => void
    const initializeGate = new Promise<void>((resolve) => {
      releaseInitialize = resolve
    })
    const probeRequests: Array<{ readonly modelId: string }> = []
    const runtime = createTestRuntime({
      initialize: async () => {
        await initializeGate
        return {}
      },
      realtimeDialogue: 'configured-realtime-model',
      clientSecretBroker: {
        probeModelAvailability: async (request) => {
          probeRequests.push(request)
          return { status: 'available' }
        },
      },
    })

    const resultPromise = runtime.probeConfiguredModelAvailability()
    await Promise.resolve()
    expect(probeRequests).toHaveLength(0)

    releaseInitialize()

    await expect(resultPromise).resolves.toBe('available')
    expect(probeRequests).toEqual([{ modelId: 'configured-realtime-model' }])
  })

  it('returns unavailable unchanged when the broker reports unavailable', async () => {
    const runtime = createTestRuntime({
      realtimeDialogue: 'configured-realtime-model',
      clientSecretBroker: {
        probeModelAvailability: async () => ({ status: 'unavailable' }),
      },
    })

    await expect(runtime.probeConfiguredModelAvailability()).resolves.toBe('unavailable')
  })

  it('returns probe_failed without probing when the broker or model is missing', async () => {
    const missingBrokerRuntime = createTestRuntime({ realtimeDialogue: 'configured-realtime-model' })
    await expect(missingBrokerRuntime.probeConfiguredModelAvailability()).resolves.toBe('probe_failed')

    let probeCount = 0
    const missingModelRuntime = createTestRuntime({
      clientSecretBroker: {
        probeModelAvailability: async () => {
          probeCount += 1
          return { status: 'available' }
        },
      },
    })
    await expect(missingModelRuntime.probeConfiguredModelAvailability()).resolves.toBe('probe_failed')
    expect(probeCount).toBe(0)
  })

  it('returns probe_failed when the broker rejects', async () => {
    const runtime = createTestRuntime({
      realtimeDialogue: 'configured-realtime-model',
      clientSecretBroker: {
        probeModelAvailability: async () => {
          throw new Error()
        },
      },
    })

    await expect(runtime.probeConfiguredModelAvailability()).resolves.toBe('probe_failed')
  })
})
