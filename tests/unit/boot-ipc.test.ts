import * as imageService from '../../src/main/avatar/image-service'
import { defaultExperience, sessionExperience, STUDIO_MIRROR_CHANNEL } from '../../src/shared/portrait-studio'
import { LIVE_CONFIG } from '../../src/shared/live-config'
import { describe, expect, it, vi } from 'vitest'

import {
  bootSequence,
  createStartingSnapshot,
  projectAppSnapshot,
} from '../../src/main/boot'
import { ConfigServiceError } from '../../src/main/config-service'
import * as mainIpc from '../../src/main/ipc'
import {
  authorizeSender,
  CONSOLE_IPC_CHANNELS,
  MIRROR_IPC_CHANNELS,
  publishSnapshot,
  registerIpcHandlers,
  validateSimulatorPayload,
} from '../../src/main/ipc'
import { createLifecycleActor } from '../../src/main/lifecycle'
import { DEFAULT_MODULE_STATUSES } from '../../src/main/module-registry'
import { DEFAULT_PRESENTATION } from '../../src/shared/presentation'
import type { ModuleId, ModuleStatus, OpStatus } from '../../src/shared/types'

const RAW_CONFIG_ERROR = 'synthetic-config-raw-error'
const RAW_MODEL_ERROR = 'synthetic-model-raw-error'
const RAW_SQLITE_ERROR = 'synthetic-sqlite-raw-error'
const RAW_DELIVERY_ERROR = 'synthetic-snapshot-delivery-error'
const MODEL_ID_SENTINEL = 'synthetic-configured-model-id'
const PROFILE_ID_SENTINEL = 'synthetic-profile-id'
const GUEST_ID_SENTINEL = 'synthetic-guest-id'
const CANDIDATE_ID_SENTINEL = 'synthetic-candidate-profile-id'
const ACTIVATION_ID_SENTINEL = 'synthetic-activation-id'
const REALTIME_SESSION_ID_SENTINEL = 'synthetic-realtime-session-id'
const FIXED_TIME = '2026-08-19T00:00:00.000Z'
const REPORT_REALTIME_METADATA_CHANNEL = 'mirror:report-realtime-metadata' as const

type RendererMetadataKind = 'session' | 'mic' | 'playback' | 'transcript' | 'cleanup' | 'avatar'
type RendererMetadataStatus = 'success' | 'degraded' | 'failed' | 'info'
type RendererMetadataReport = {
  readonly kind: RendererMetadataKind
  readonly status: RendererMetadataStatus
  readonly reason: string
  readonly durationMs?: number
  readonly sessionId?: string
}

type MetadataEvent = Record<string, unknown>

it('suppresses snapshot publication after shutdown before checking closed windows', async () => {
  const emit = vi.fn()
  await publishSnapshot('mirror', {}, {}, { emit }, () => true)
  expect(emit).not.toHaveBeenCalled()
})
type ModuleStatuses = Partial<Record<ModuleId, ModuleStatus>>
type BootFailure = 'config' | 'model' | 'sqlite'
type SimulatorResult = {
  readonly op: OpStatus
  readonly lifecycleEvent?: string
}

interface BootRuntimeLike {
  readonly ready: Promise<void>
  snapshot(): Record<string, unknown>
  handleSimulator(command: unknown): Promise<SimulatorResult> | SimulatorResult
}

interface HarnessOptions {
  readonly failure?: BootFailure
  readonly configError?: Error
  readonly pendingConfig?: boolean
  readonly moduleStatuses?: ModuleStatuses
}

interface BootHarness {
  readonly options: unknown
  readonly calls: string[]
  readonly events: MetadataEvent[]
  readonly sentLifecycleEvents: MetadataEvent[]
  readonly releaseConfig: () => void
}

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

interface IpcMainRegistrar {
  handle(channel: string, handler: IpcHandler): void
  on(channel: string, handler: IpcHandler): void
}

interface RegisteredIpcHarness {
  readonly ipcMain: IpcMainRegistrar
  readonly handlers: Map<string, IpcHandler>
}

function rawFailure(message: string, code: string): Error & { code: string } {
  const failure = new Error(message) as Error & { code: string }
  failure.code = code
  return failure
}

function unsupportedSchemaConfigError(): ConfigServiceError {
  const failure = new ConfigServiceError('config_schema_invalid', [
    { path: RAW_CONFIG_ERROR, message: RAW_CONFIG_ERROR },
  ])
  Object.defineProperty(failure, 'code', { value: 'config_schema_unsupported' })
  return failure
}

function makeTelemetry(events: MetadataEvent[]): Record<string, unknown> {
  return {
    emit(event: MetadataEvent) {
      events.push({ ...event })
    },
    readPage() {
      return { events: [], nextBeforeSequence: null }
    },
    getStats() {
      return {
        telemetryDroppedCount: 0,
        ramEvictedCount: 0,
        rejectedEventCount: 0,
        extraFieldStrippedCount: 0,
        writerFailureCount: 0,
        rotationFailureCount: 0,
        schedulerFailureCount: 0,
        ramEventCount: events.length,
        queueDepth: 0,
        closed: false,
      }
    },
    flush: async () => {},
    close: async () => {},
  }
}

function makeConfig(configVersion = 7): Record<string, unknown> {
  return {
    configVersion,
    persona: { name: 'synthetic-persona', instructions: 'synthetic-instructions' },
    voice: 'synthetic-voice',
    idleSeconds: 300,
    aiModels: {
      realtimeDialogue: { modelId: MODEL_ID_SENTINEL },
      inputTranscription: { modelId: MODEL_ID_SENTINEL },
      memoryExtractor: { modelId: MODEL_ID_SENTINEL },
    },
    wake: {
      phrase: 'synthetic-wake-phrase',
      modelVersion: 'synthetic-wake-model',
      packageId: 'synthetic-wake-package',
    },
    faceModel: {
      detectorId: 'synthetic-face-detector',
      recognizerId: 'synthetic-face-recognizer',
    },
    assets: {
      offlineLoopVideo: 'synthetic/offline-loop.mp4',
      avatarDir: 'synthetic/avatar',
      musicDir: 'synthetic/music',
    },
    spells: [],
    scenes: [],
    adapters: { lighting: 'mock', fog: 'mock', music: 'mock' },
  }
}

function makeModelResolution(): Record<string, unknown> {
  const settings = {
    slot: 'active',
    configVersion: 7,
    fingerprint: 'synthetic-config-fingerprint',
    realtimeDialogue: MODEL_ID_SENTINEL,
    inputTranscription: MODEL_ID_SENTINEL,
    memoryExtractor: MODEL_ID_SENTINEL,
    voice: 'synthetic-voice',
  }
  return {
    active: settings,
    draft: { ...settings, slot: 'draft' },
    previous: { ...settings, slot: 'previous' },
  }
}

function makeModuleRegistry(
  events: MetadataEvent[],
  moduleStatuses: ModuleStatuses,
): Record<string, unknown> {
  const snapshot: Record<ModuleId, ModuleStatus> = { ...DEFAULT_MODULE_STATUSES, ...moduleStatuses }

  return {
    getStatus(module: ModuleId) {
      return snapshot[module]
    },
    snapshot: () => ({ ...snapshot }),
    async probe(module: ModuleId) {
      const status = snapshot[module]
      if (status === 'ready') {
        events.push({
          module,
          event: 'module_probe',
          status: 'success',
          reason: 'probe_success',
          source: 'runtime',
        })
        return {
          module,
          eventDelivery: 'emitted',
          kind: 'success',
          status: 'ready',
          opStatus: 'success',
          reason: 'probe_success',
        }
      }
      if (status === 'degraded') {
        events.push({
          module,
          event: 'module_probe',
          status: 'degraded',
          error_code: 'module_probe_degraded',
          reason: 'probe_degraded',
          source: 'runtime',
        })
        return {
          module,
          eventDelivery: 'emitted',
          kind: 'degraded',
          status: 'degraded',
          opStatus: 'degraded',
          reason: 'probe_degraded',
          errorCode: 'module_probe_degraded',
        }
      }
      if (status === 'failed') {
        events.push({
          module,
          event: 'module_probe',
          status: 'failed',
          error_code: 'module_probe_failed',
          reason: 'probe_failed',
          source: 'runtime',
        })
        return {
          module,
          eventDelivery: 'emitted',
          kind: 'failed',
          status: 'failed',
          opStatus: 'failed',
          reason: 'probe_failed',
          errorCode: 'module_probe_failed',
        }
      }
      events.push({
        module,
        event: 'module_probe',
        status: 'info',
        error_code: 'module_adapter_missing',
        reason: 'module_missing',
        source: 'runtime',
      })
      return {
        module,
        eventDelivery: 'emitted',
        kind: 'missing',
        status: 'not_implemented',
        opStatus: 'info',
        reason: 'module_missing',
        errorCode: 'module_adapter_missing',
      }
    },
  }
}

function makeBootHarness(harnessOptions: HarnessOptions = {}): BootHarness {
  const calls: string[] = []
  const events: MetadataEvent[] = []
  const sentLifecycleEvents: MetadataEvent[] = []
  const telemetry = makeTelemetry(events)
  const slots = {
    active: makeConfig(7),
    draft: makeConfig(7),
    previous: makeConfig(6),
  }
  const modelResolution = makeModelResolution()
  const moduleStatuses = harnessOptions.moduleStatuses ?? {}
  let releaseConfig: () => void = () => {}

  const configService = {
    initialize: () => {
      calls.push('configService.initialize')
      if (harnessOptions.configError !== undefined) {
        return Promise.reject(harnessOptions.configError)
      }
      if (harnessOptions.failure === 'config') {
        return Promise.reject(rawFailure(RAW_CONFIG_ERROR, 'config_read_failed'))
      }
      if (harnessOptions.pendingConfig) {
        return new Promise<Record<string, unknown>>((resolve) => {
          releaseConfig = () => resolve(slots)
        })
      }
      return Promise.resolve(slots)
    },
  }

  const moduleRegistry = makeModuleRegistry(events, moduleStatuses)
  const mockFactory = {
    create(id: string) {
      return {
        id,
        initialStatus: 'not_implemented',
        probe: () => 'success',
        setOutcome: () => {},
      }
    },
  }

  const innerActor = createLifecycleActor({
    telemetry: {
      emit(event) {
        events.push({ ...event })
      },
    },
  })
  const actor = {
    send(event: MetadataEvent) {
      sentLifecycleEvents.push({ ...event })
      innerActor.send(event as never)
    },
    getState: innerActor.getState,
    getContext: innerActor.getContext,
    subscribe: innerActor.subscribe,
  }

  const options = {
    appVersion: 'synthetic-app-version',
    buildCommit: 'synthetic-build-commit',
    createTelemetry: () => {
      calls.push('createTelemetry')
      return telemetry
    },
    configService,
    resolveModelSettings: () => {
      calls.push('resolveModelSettings')
      if (harnessOptions.failure === 'model') {
        throw rawFailure(RAW_MODEL_ERROR, 'model_settings_invalid_config')
      }
      return modelResolution
    },
    openSqlite: () => {
      calls.push('openSqlite')
      if (harnessOptions.failure === 'sqlite') {
        throw rawFailure(RAW_SQLITE_ERROR, 'sqlite_open_failed')
      }
      return {
        ok: true,
        value: {
          health: () => ({
            status: 'ready',
            schemaVersion: 1,
            journalMode: 'wal',
            foreignKeys: true,
            integrity: 'ok',
            failure: null,
          }),
          close: () => ({ ok: true, value: undefined }),
        },
      }
    },
    createMockModuleFactory: () => {
      calls.push('createMockModuleFactory')
      return mockFactory
    },
    createModuleRegistry: () => {
      calls.push('createModuleRegistry')
      return moduleRegistry
    },
    createLifecycleActor: () => {
      calls.push('createLifecycleActor')
      return actor
    },
    now: () => FIXED_TIME,
    createActivationId: () => ACTIVATION_ID_SENTINEL,
    createRealtimeSessionId: () => REALTIME_SESSION_ID_SENTINEL,
  }

  return {
    options,
    calls,
    events,
    sentLifecycleEvents,
    releaseConfig: () => releaseConfig(),
  }
}

function startBoot(options: unknown): BootRuntimeLike {
  return (bootSequence as unknown as (value: unknown) => BootRuntimeLike)(options)
}

function startingSnapshot(): Record<string, unknown> {
  return (createStartingSnapshot as unknown as () => Record<string, unknown>)()
}

function projectSnapshot(input: unknown): Record<string, unknown> {
  return (projectAppSnapshot as unknown as (value: unknown) => Record<string, unknown>)(input)
}

function serialize(value: unknown): string {
  return JSON.stringify(value)
}

function collectKeys(value: unknown, result: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, result)
    return result
  }
  if (typeof value !== 'object' || value === null) return result
  for (const [key, child] of Object.entries(value)) {
    result.push(key)
    collectKeys(child, result)
  }
  return result
}

function expectNoIdentifierKeys(value: unknown): void {
  expect(collectKeys(value).some((key) => /guest|profile|candidate|modelid/i.test(key))).toBe(false)
}

function expectNoPrivateSentinels(value: unknown): void {
  const encoded = serialize(value)
  for (const sentinel of [
    RAW_CONFIG_ERROR,
    RAW_MODEL_ERROR,
    RAW_SQLITE_ERROR,
    RAW_DELIVERY_ERROR,
    MODEL_ID_SENTINEL,
    PROFILE_ID_SENTINEL,
    GUEST_ID_SENTINEL,
    CANDIDATE_ID_SENTINEL,
    ACTIVATION_ID_SENTINEL,
  ]) {
    expect(encoded).not.toContain(sentinel)
  }
}

function expectNoRealtimeSessionSentinel(value: unknown): void {
  expect(serialize(value)).not.toContain(REALTIME_SESSION_ID_SENTINEL)
}

function expectReasonedMetadataEvents(events: readonly MetadataEvent[]): void {
  for (const event of events) {
    expect(event.reason).toEqual(expect.any(String))
    expect(event.source).toEqual(expect.any(String))
    expect(Object.keys(event)).not.toContain('time')
    expectNoPrivateSentinels(event)
  }
}

function expectSuccessfulSimulatorResult(result: SimulatorResult): void {
  expect(result.op).toBe('success')
  expect(Object.keys(result)).toContain('op')
  expect(Object.keys(result).every((key) => key === 'op' || key === 'lifecycleEvent')).toBe(true)
}

function expectSimulatorResultShape(value: unknown): asserts value is SimulatorResult {
  expect(value).toEqual(expect.objectContaining({ op: expect.any(String) }))
  expect(['success', 'degraded', 'failed']).toContain((value as SimulatorResult).op)
  expect(Object.keys(value as object).every((key) => key === 'op' || key === 'lifecycleEvent')).toBe(true)
}

function makeIpcMainRegistrar(): RegisteredIpcHarness {
  const handlers = new Map<string, IpcHandler>()
  return {
    handlers,
    ipcMain: {
      handle(channel, handler) {
        handlers.set(channel, handler)
      },
      on(channel, handler) {
        handlers.set(channel, handler)
      },
    },
  }
}

function registerTestIpcHandlers(
  runtime: BootRuntimeLike,
  windows: unknown,
  events: MetadataEvent[],
  emit: (event: MetadataEvent) => void = (event) => events.push({ ...event }),
  extra: Record<string, unknown> = {},
): RegisteredIpcHarness & { control: mainIpc.SceneRuntimeControl } {
  const registered = makeIpcMainRegistrar()
  const register = registerIpcHandlers as unknown as (options: {
    ipcMain: IpcMainRegistrar
    runtime: BootRuntimeLike
    windows: unknown
    telemetry: { emit(event: MetadataEvent): void }
  }) => mainIpc.SceneRuntimeControl
  const control = register({
    ...extra,
    ipcMain: registered.ipcMain,
    runtime,
    windows,
    telemetry: { emit },
  })
  return { ...registered, control }
}

function makeTrackedRendererWindows() {
  const mirrorFrame = {}
  const consoleFrame = {}
  const mirrorSender = {
    id: 801,
    mainFrame: mirrorFrame,
    isDestroyed: () => false,
    send: (..._args: unknown[]) => {},
  }
  const consoleSender = {
    id: 802,
    mainFrame: consoleFrame,
    isDestroyed: () => false,
    send: () => {},
  }
  return {
    windows: {
      mirror: { webContents: mirrorSender, webContentsId: 801 },
      console: { webContents: consoleSender, webContentsId: 802 },
    },
    mirrorFrame,
    consoleFrame,
    mirrorSender,
    consoleSender,
  }
}

function makeLifecycleNeutralMetadataRuntime(
  calls: string[],
  snapshot: Record<string, unknown>,
) {
  return {
    ready: Promise.resolve(),
    snapshot: () => snapshot,
    handleSimulator: () => {
      calls.push('simulator')
      return { op: 'success' as const }
    },
    manualStart: () => {
      calls.push('manual_start')
    },
    manualStop: () => {
      calls.push('manual_stop')
    },
    handleRealtimeRuntimeOutcome: () => {
      calls.push('realtime_outcome')
    },
    handleRealtimeFailure: () => {
      calls.push('realtime_failure')
    },
  }
}

describe('Phase 0 Task 8 Main boot and IPC RED contract', () => {
  it('discovers and displays authorized pictures, denies locked or wrong-kind assets, and waits for decode', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const send = vi.spyOn(fixtures.mirrorSender, 'send')
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'image-session', sessionGeneration: 3 }
    const image = { kind: 'image', assetId: 'night-sky', name: '星河夜空', aliases: ['靈魂形狀'] }
    const config = { musicAssets: [], visualAssets: [{ id: image.assetId, kind: 'image' }], avatarCatalog: {
      activeAvatarId: 'raven', locks: [] as { kind: string; resourceId: string; avatarId: string }[],
      avatars: [{ id: 'raven', mediaSkill: { enabled: true, fadeMs: 0, gain: .5, resources: [image] } }],
    } }
    const registered = registerTestIpcHandlers({ ...makeLifecycleNeutralMetadataRuntime([], snapshot), getPublishedSceneConfigForRuntime: async () => config } as never, fixtures.windows, events)
    const event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }, identity = { realtimeSessionId: 'image-session', sessionGeneration: 3 }
    const find = registered.handlers.get(MIRROR_IPC_CHANNELS.findMedia)!, play = registered.handlers.get(MIRROR_IPC_CHANNELS.mediaSkill)!
    const envelope = { request: { action: 'play', kind: 'image', assetId: image.assetId, mode: 'once' }, identity }
    config.avatarCatalog.locks = [{ kind: 'visual', resourceId: image.assetId, avatarId: 'other' }]
    expect(await find(event, { request: { query: '欣河夜空', kind: 'image' }, identity })).toMatchObject({ total: 0 })
    expect(await play(event, envelope)).toMatchObject({ status: 'rejected', code: 'media_not_found' })
    config.avatarCatalog.locks = []
    expect(await find(event, { request: { query: '欣河夜空', kind: 'image' }, identity }))
      .toMatchObject({ code: 'media_discovery_phonetic', total: 1, resources: [{ kind: 'image', assetId: image.assetId }] })
    expect(send).not.toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_visual' }))
    config.visualAssets[0]!.kind = 'video'
    expect(await play(event, envelope)).toMatchObject({ status: 'rejected', code: 'media_not_found' })
    config.visualAssets[0]!.kind = 'image'
    let settled = false
    const pending = Promise.resolve(play(event, envelope)).then(result => { settled = true; return result })
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_visual', playback: 'still', fit: 'contain' })))
    expect(settled).toBe(false)
    const command = send.mock.calls.find(call => (call[1] as any)?.type === 'scene_visual' && (call[1] as any)?.action === 'start')![1] as any
    registered.handlers.get(MIRROR_IPC_CHANNELS.reportSceneVisual)!(event, { ...command.context, type: 'ready' })
    expect(await pending).toBe('accepted')
    expect(await play(event, { request: { action: 'stop' }, identity })).toBe('accepted')
    expect(JSON.stringify(events)).not.toMatch(/星河|欣河|靈魂/)
  })
  it('discovers only current authorized local resources and discards stale YouTube searches without logging clues', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'discovery-session', sessionGeneration: 3 }
    const own = { kind: 'music', assetId: 'own-rain', name: 'Rain piano', aliases: [], origin: 'own' }
    const shared = { kind: 'music', assetId: 'shared-rain', name: 'Rain guitar', aliases: [], origin: 'shared' }
    const locked = { kind: 'music', assetId: 'other', name: 'Rain locked', aliases: [] }
    const config = { musicAssets: [{ id: 'other' }], visualAssets: [], avatarCatalog: { activeAvatarId: 'raven',
      avatars: [{ id: 'raven', mediaSkill: { enabled: true, fadeMs: 0, gain: .5, resources: [locked] } }],
      locks: [{ kind: 'music', resourceId: 'other', avatarId: 'other-avatar' }] } }
    const getFolderMedia = vi.fn(() => [own, shared])
    let resolveSearch!: (value: unknown) => void
    const searchYoutube = vi.fn(() => new Promise(resolve => { resolveSearch = resolve }))
    const registered = registerTestIpcHandlers({ ...makeLifecycleNeutralMetadataRuntime([], snapshot), getPublishedSceneConfigForRuntime: async () => config } as never,
      fixtures.windows, events, undefined, { getFolderMedia, searchYoutube })
    const event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }, identity = { realtimeSessionId: 'discovery-session', sessionGeneration: 3 }
    const find = registered.handlers.get(MIRROR_IPC_CHANNELS.findMedia)!, search = registered.handlers.get(MIRROR_IPC_CHANNELS.searchYoutube)!
    expect(await find(event, { request: { query: 'Rain', kind: 'music' }, identity })).toMatchObject({ status: 'accepted', total: 2 })
    expect(getFolderMedia).toHaveBeenCalledWith('raven')
    getFolderMedia.mockReturnValue([own])
    expect(await find(event, { request: { query: 'Rain', kind: 'music' }, identity })).toMatchObject({ total: 1 })
    getFolderMedia.mockReturnValue([{ ...shared, name: '天使葛利果女祭司版本' }])
    expect(await find(event, { request: { query: '天使葛麗果女祭司版本', kind: 'music' }, identity }))
      .toMatchObject({ code: 'media_discovery_phonetic', total: 1, resources: [{ assetId: shared.assetId }] })
    expect(events).toContainEqual(expect.objectContaining({ reason: 'media_discovery_phonetic' }))
    expect(await find(event, { request: { query: '天使葛麗果女祭司版本', kind: 'video' }, identity }))
      .toMatchObject({ code: 'media_discovery_kind_mismatch', total: 1, resources: [{ assetId: shared.assetId, kind: 'music' }] })
    expect(await find(event, { request: { query: '不存在的影片', kind: 'video' }, identity }))
      .toMatchObject({ code: 'media_discovery_no_match', total: 0 })
    expect(JSON.stringify(events)).not.toContain('葛')
    expect(await search({ sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }, { request: { query: 'private-query' }, identity })).toMatchObject({ status: 'rejected' })
    expect(searchYoutube).not.toHaveBeenCalled()
    const pending = search(event, { request: { query: 'private-query' }, identity })
    snapshot.sessionGeneration++
    resolveSearch({ status: 'accepted', code: 'youtube_search_results', videos: [{ url: 'https://youtu.be/abcdefghijk', title: 'Fixture', channel: 'Fixture' }] })
    expect(await pending).toEqual({ status: 'rejected', code: 'youtube_search_stale', videos: [] })
    expect(JSON.stringify(events)).not.toContain('private-query')
    expect(JSON.stringify(events)).not.toContain('Rain')
  })
  it('hands every YouTube play-once and loop to Dormant through the existing media lifecycle', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = [], send = vi.spyOn(fixtures.mirrorSender, 'send')
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'youtube-session', sessionGeneration: 3 }
    const config = { configVersion: 1, spells: [], scenes: [], sceneActions: [], adapters: { lighting: 'mock', fog: 'mock' },
      musicAssets: [], visualAssets: [], avatarCatalog: { activeAvatarId: 'raven', locks: [], avatars: [{ id: 'raven' }] } }
    let report!: (value: any) => void, context: any
    const youtube = { play: vi.fn((request, callback) => { context = request.context; report = callback; return true }), stop: vi.fn() }
    const requestSleep = vi.fn(async () => ({ status: 'success' })), mediaWakeMicrophone = vi.fn()
    const searchYoutube = vi.fn(async () => ({ status: 'accepted', code: 'youtube_search_results', videos: [{ url: 'https://www.youtube.com/watch?v=abcdefghijk', title: 'Song', channel: 'Channel' }] }))
    const registered = registerTestIpcHandlers({ ...makeLifecycleNeutralMetadataRuntime([], snapshot), requestSleep, getPublishedSceneConfigForRuntime: async () => config } as never,
      fixtures.windows, events, undefined, { youtube, mediaWakeMicrophone, searchYoutube } as never)
    const handler = registered.handlers.get(MIRROR_IPC_CHANNELS.mediaSkill)!, event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    const identity = { realtimeSessionId: 'youtube-session', sessionGeneration: 3 }, request = { action: 'play_youtube', kind: 'music', url: 'https://youtu.be/abcdefghijk', mode: 'once' }
    // Main plays only a video its own search returned for this session, never an invented URL.
    expect(await handler(event, { request, identity })).toEqual({ status: 'rejected', code: 'media_not_found' })
    expect(events.some(entry => entry.reason === 'media_youtube_not_searched')).toBe(true)
    expect(youtube.play).not.toHaveBeenCalled()
    await registered.handlers.get(MIRROR_IPC_CHANNELS.searchYoutube)!(event, { request: { query: 'song' }, identity })
    expect(await handler(event, { request: { ...request, url: 'https://youtu.be/zzzzzzzzzzz' }, identity })).toEqual({ status: 'rejected', code: 'media_not_found' })
    const once = handler(event, { request, identity })
    await vi.waitFor(() => expect(youtube.play).toHaveBeenCalledOnce())
    report({ ...context, status: 'acknowledged' }); expect(await once).toBe('accepted')
    expect(requestSleep).toHaveBeenCalledOnce()
    // The wake listener gives up the Jabra microphone before Dormant and returns after the song.
    expect(mediaWakeMicrophone.mock.calls).toEqual([[true]])
    expect(mediaWakeMicrophone.mock.invocationCallOrder[0]).toBeLessThan(requestSleep.mock.invocationCallOrder[0]!)
    report({ ...context, status: 'completed' })
    expect(mediaWakeMicrophone.mock.calls).toEqual([[true], [false]])
    expect(send).toHaveBeenLastCalledWith('mirror:avatar-control', expect.objectContaining({ active: false, hideAvatar: false }))
    const loop = handler(event, { request: { ...request, mode: 'loop' }, identity })
    await vi.waitFor(() => expect(youtube.play).toHaveBeenCalledTimes(2))
    report({ ...context, status: 'acknowledged' }); expect(await loop).toBe('accepted')
    expect(requestSleep).toHaveBeenCalledTimes(2)
    // Loops play without the wake listener too (owner: sync over voice control); a stop restores it.
    expect(mediaWakeMicrophone.mock.calls).toEqual([[true], [false], [true]])
    await registered.control.stopAll({ preserveSleepingMedia: true })
    expect(youtube.stop).toHaveBeenCalledOnce()
    await registered.control.stopAll()
    expect(youtube.stop).toHaveBeenCalledTimes(2)
  })
  it('takes one camera still for the current view request and drops stale captures', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'camera-session', sessionGeneration: 3 }
    const bytes = Buffer.alloc(600_000, 0xff)
    bytes.set([0xff, 0xd8, 0xff]); bytes.set([0xff, 0xd9], bytes.length - 2)
    const frame = { dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`, width: 1920, height: 1080 }
    const captureCamera = vi.fn(async () => frame)
    const registered = registerTestIpcHandlers({ ...makeLifecycleNeutralMetadataRuntime([], snapshot), getPublishedSceneConfigForRuntime: async () => ({}) } as never,
      fixtures.windows, events, undefined, { captureCamera })
    const handler = registered.handlers.get('mirror:capture-camera')!
    const event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    const identity = { realtimeSessionId: 'camera-session', sessionGeneration: 3 }
    const request = (request: { action: string; language?: 'en' }) => registered.handlers.get('mirror:image-skill')!(event, { request, identity })
    const reserve = async () => {
      const reply = await request({ action: 'camera_view', language: 'en' })
      expect(reply).toMatchObject({ status: 'accepted', code: 'image_camera_requested', runId: expect.any(String) })
      return (reply as { runId: string }).runId
    }
    expect(await handler(event, identity, 'unused')).toBeNull()
    expect(events).toContainEqual(expect.objectContaining({ reason: 'camera_capture_request_required' }))
    const oldId = await reserve()
    const runId = await reserve()
    expect(await handler({ sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }, identity, runId)).toBeNull()
    expect(await handler(event, { ...identity, path: '/private' }, runId)).toBeNull()
    expect(await handler(event, { ...identity, sessionGeneration: 2 }, runId)).toBeNull()
    expect(await handler(event, identity, oldId)).toBeNull()
    expect(captureCamera).not.toHaveBeenCalled()
    expect(await handler(event, identity, runId) === frame).toBe(true)
    expect(await handler(event, identity, runId)).toBeNull()
    expect(captureCamera).toHaveBeenCalledOnce()

    let resolveFirst!: (value: typeof frame) => void
    captureCamera.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve }))
    const lateId = await reserve()
    const late = handler(event, identity, lateId)
    await vi.waitFor(() => expect(captureCamera).toHaveBeenCalledTimes(2))
    expect(await handler(event, identity, lateId)).toBeNull()
    expect(await request({ action: 'camera_view', language: 'en' })).toMatchObject({ code: 'image_busy' })
    await request({ action: 'dismiss' })
    const queued = handler(event, identity, await reserve())
    await request({ action: 'dismiss' })
    const next = handler(event, identity, await reserve())
    expect(captureCamera).toHaveBeenCalledTimes(2)
    resolveFirst({ ...frame })
    expect(await late).toBeNull()
    expect(await queued).toBeNull()
    expect(await next === frame).toBe(true)
    expect(captureCamera).toHaveBeenCalledTimes(3)

    const lastId = await reserve()
    captureCamera.mockImplementationOnce(async () => { snapshot.sessionGeneration++; return frame })
    expect(await handler(event, identity, lastId)).toBeNull()
    expect(JSON.stringify(events)).not.toContain('data:image')
    expect(events).toContainEqual(expect.objectContaining({ reason: 'camera_capture_session_stale' }))
    const check = registered.handlers.get('console:check-camera')!
    expect(await check(event)).toMatchObject({ ok: false })
    const checked = await check({ sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame })
    expect(checked).toEqual({ ok: true, value: { status: 'ready', width: 1920, height: 1080 } })
    expect(JSON.stringify(checked)).not.toContain('data:image')
  })
  it('gates preview by command, revokes pending frames and serializes full-resolution capture', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'developer-session', sessionGeneration: 3 }
    const identity = { realtimeSessionId: snapshot.realtimeSessionId, sessionGeneration: snapshot.sessionGeneration }
    let mode: 'magic' | 'conversation' = 'magic'
    let sessionMode: typeof mode | 'conversation' = 'magic'
    const mirrorMode = { get: () => mode, sessionMode: () => sessionMode, set: () => false, subscribe: () => () => {} }
    const frame = { dataUrl: 'data:image/jpeg;base64,/9j//9k=', width: 1920, height: 1080, faceCount: 1,
      faces: [{ x: 0.25, y: 0.25, width: 0.5, height: 0.5 }] }
    let finish!: (value: typeof frame) => void
    const captureCamera = vi.fn(() => new Promise<typeof frame>(resolve => { finish = resolve }))
    const registered = registerTestIpcHandlers(makeLifecycleNeutralMetadataRuntime([], snapshot) as never,
      fixtures.windows, events, undefined, { captureCamera, mirrorMode })
    const preview = registered.handlers.get(MIRROR_IPC_CHANNELS.readDeveloperFrame)!
    const mirror = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    const console = { sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }
    expect(await preview(console, identity)).toBeNull()
    expect(await preview(mirror, { ...identity, path: '/private' })).toBeNull()
    expect(await preview(mirror, { ...identity, sessionGeneration: 2 })).toBeNull()
    snapshot.lifecycle = 'dormant'
    expect(await preview(mirror, identity)).toBeNull()
    snapshot.lifecycle = 'active'
    mode = 'conversation'
    expect(await preview(mirror, identity)).toBeNull()
    mode = 'magic'
    sessionMode = 'conversation'
    expect(await preview(mirror, identity)).toBeNull()
    sessionMode = 'magic'
    expect(captureCamera).not.toHaveBeenCalled()

    const command = registered.handlers.get(MIRROR_IPC_CHANNELS.setDeveloperMode)!
    expect(await preview(mirror, identity)).toBeNull()
    expect(await command(console, identity, '進入工程模式')).toBe(false)
    expect(await command(mirror, identity, '不要進入工程模式')).toBe(false)
    expect(await command(mirror, identity, '「進入工程模式」')).toBe(false)
    expect(await command(mirror, { ...identity, sessionGeneration: 2 }, '進入工程模式')).toBe(false)
    expect(captureCamera).not.toHaveBeenCalled()
    expect(await command(mirror, identity, '進入工程模式。')).toBe(true)
    const pending = preview(mirror, identity)
    const check = registered.handlers.get('console:check-camera')!(console)
    await Promise.resolve()
    expect(captureCamera).toHaveBeenCalledExactlyOnceWith(true)
    const small = { ...frame, width: 960, height: 540, sourceScale: 2 }
    finish(small)
    expect(await pending).toEqual(small)
    await Promise.resolve()
    expect(captureCamera).toHaveBeenLastCalledWith(false)
    expect(await preview(mirror, identity)).toBeNull()
    finish(frame)
    expect(await check).toEqual({ ok: true, value: { status: 'ready', width: frame.width, height: frame.height } })
    expect(await registered.handlers.get('mirror:capture-camera')!(mirror, identity, 'unused')).toBeNull()
    const revoked = preview(mirror, identity)
    expect(await command(mirror, identity, '退出工程模式')).toBe(true)
    expect(await preview(mirror, identity)).toBeNull()
    expect(await command(mirror, identity, '進入工程模式')).toBe(true)
    finish(small)
    expect(await revoked).toBeNull()
    const stale = preview(mirror, identity)
    await Promise.resolve()
    expect(captureCamera).toHaveBeenCalledTimes(4)
    snapshot.sessionGeneration++
    finish(small)
    expect(await stale).toBeNull()
    expect(JSON.stringify(events)).not.toContain('工程模式')
    expect(JSON.stringify(events)).not.toContain('data:image')
  })
  it('restricts folder configuration to Console and rejects renderer-supplied paths', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const mediaFolders = vi.fn(async () => ({ own: null, shared: null, entries: [] }))
    const registered = registerTestIpcHandlers(makeLifecycleNeutralMetadataRuntime([], { ...createStartingSnapshot() }), fixtures.windows, events, undefined, { mediaFolders })
    const handler = registered.handlers.get('console:media-folders')!
    const event = { sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }
    expect(await handler({ sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }, { action: 'choose', scope: 'shared' })).toMatchObject({ ok: false })
    expect(await handler(event, { action: 'choose', scope: 'shared', path: '/private' })).toMatchObject({ ok: false })
    expect(await handler(event, { action: 'choose', scope: 'own' })).toMatchObject({ ok: false })
    expect(mediaFolders).not.toHaveBeenCalled()
    expect(await handler(event, { action: 'choose', scope: 'own', avatarId: 'raven' })).toMatchObject({ ok: true })
    expect(mediaFolders).toHaveBeenCalledWith({ action: 'choose', scope: 'own', avatarId: 'raven' })
  })
  it('authorizes folder media from the active avatar catalog and rejects unavailable IDs', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const send = vi.spyOn(fixtures.mirrorSender, 'send')
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'session-media', sessionGeneration: 3 }
    const config = { configVersion: 1, spells: [], scenes: [], sceneActions: [], adapters: { lighting: 'mock', fog: 'mock' },
      musicAssets: [], visualAssets: [], avatarCatalog: { activeAvatarId: 'raven', locks: [], avatars: [{ id: 'raven' }] } }
    const getFolderMedia = vi.fn((id: string) => id === 'raven' ? [{ kind: 'music', assetId: 'folder-rain', name: 'Rain', aliases: [], origin: 'shared' }] : [])
    const requestSleep = vi.fn(async () => ({ status: 'success' }))
    const prepareFolderMedia = vi.fn(async () => true)
    const registered = registerTestIpcHandlers({ ...makeLifecycleNeutralMetadataRuntime([], snapshot), requestSleep, getPublishedSceneConfigForRuntime: async () => config } as never, fixtures.windows, events, undefined, { getFolderMedia, prepareFolderMedia })
    const handler = registered.handlers.get(MIRROR_IPC_CHANNELS.mediaSkill)!
    const event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    const identity = { realtimeSessionId: 'session-media', sessionGeneration: 3 }
    // Even an earlier unavailable scene creates a cached executor with global stops.
    await registered.handlers.get(CONSOLE_IPC_CHANNELS.runScene)!({ sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }, 'absent-scene')
    expect(await handler(event, { request: { action: 'play', kind: 'music', assetId: 'folder-other', mode: 'once' }, identity })).toEqual({ status: 'rejected', code: 'media_not_found' })
    const started = handler(event, { request: { action: 'play', kind: 'music', assetId: 'folder-rain', mode: 'loop' }, identity })
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_music', action: 'play' })))
    const command = send.mock.calls.find(call => (call[1] as any)?.type === 'scene_music' && (call[1] as any)?.action === 'play')![1] as any
    // Linked-folder media is copied locally for the active avatar before the player starts.
    expect(prepareFolderMedia).toHaveBeenCalledExactlyOnceWith('folder-rain', 'raven')
    expect(requestSleep).not.toHaveBeenCalled()
    registered.handlers.get(MIRROR_IPC_CHANNELS.reportSceneAction)!(event, { ...command.context, status: 'acknowledged' })
    expect(await started).toBe('accepted')
    expect(requestSleep).toHaveBeenCalledOnce()
    send.mockClear()
    await registered.control.stopAll({ preserveSleepingMedia: true })
    expect(send).not.toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'media_skill_state', active: false }))
    expect(send).not.toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_music', action: 'stop' }))
    expect(send).not.toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_visual', action: 'stop' }))
    await registered.control.stopAll()
    expect(send).toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'media_skill_state', active: false }))
    expect(getFolderMedia).toHaveBeenCalledWith('raven')
    await handler(event, { request: { action: 'stop' }, identity })
  })
  it('authorizes media against current session, published resources and avatar locks', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const send = vi.spyOn(fixtures.mirrorSender, 'send')
    const snapshot = { ...createStartingSnapshot(), lifecycle: 'active', realtimeSessionId: 'session-media', sessionGeneration: 3 }
    const resource = { kind: 'music', assetId: 'music-test', name: 'Tone', aliases: [] }
    const config = { musicAssets: [{ id: 'music-test' }], visualAssets: [], avatarCatalog: {
      activeAvatarId: 'host', locks: [] as { kind: string; resourceId: string; avatarId: string }[],
      avatars: [{ id: 'host', mediaSkill: { enabled: true, fadeMs: 0, gain: 0.5, resources: [resource] } }],
    } }
    const runtime = { ...makeLifecycleNeutralMetadataRuntime([], snapshot), getPublishedSceneConfigForRuntime: async () => config,
      requestSleep: async () => ({ status: 'success' }) }
    const registered = registerTestIpcHandlers(runtime, fixtures.windows, events)
    const handler = registered.handlers.get(MIRROR_IPC_CHANNELS.mediaSkill)!
    const event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    const envelope = { request: { action: 'play', kind: 'music', assetId: 'music-test', mode: 'loop' },
      identity: { realtimeSessionId: 'session-media', sessionGeneration: 3 } }
    expect(await handler({ sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }, envelope)).toBe('rejected')
    expect(await handler(event, { ...envelope, identity: { ...envelope.identity, sessionGeneration: 2 } })).toBe('ignored')
    expect(await handler(event, { ...envelope, request: { ...envelope.request, assetId: '../private' } })).toBe('rejected')
    config.avatarCatalog.locks.push({ kind: 'music', resourceId: 'music-test', avatarId: 'other' })
    expect(await handler(event, envelope)).toEqual({ status: 'rejected', code: 'media_not_found' })
    config.avatarCatalog.locks = []
    const started = handler(event, envelope)
    await vi.waitFor(() => expect(send).toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_music', action: 'play' })))
    const command = send.mock.calls.find(call => (call[1] as any)?.type === 'scene_music' && (call[1] as any)?.action === 'play')![1] as any
    registered.handlers.get(MIRROR_IPC_CHANNELS.reportSceneAction)!(event, { ...command.context, status: 'acknowledged' })
    expect(await started).toBe('accepted')
    expect(send).toHaveBeenCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'scene_music', action: 'play', loop: true }))
    expect(await handler(event, { ...envelope, request: { action: 'stop' } })).toBe('accepted')
    expect(send).toHaveBeenLastCalledWith('mirror:avatar-control', expect.objectContaining({ type: 'media_skill_state', active: false }))
  })
  it('resolves only managed video refs owned by the active avatar for Mirror presentation', async () => {
    const fixtures = makeTrackedRendererWindows(), events: MetadataEvent[] = []
    const presentation = { ...DEFAULT_PRESENTATION, mode: 'reflective', entranceMs: 4000, exitMs: 2400,
      entranceVideoId: 'mist-in', exitVideoId: 'mist-out' }
    const active = { presentation, visualAssets: [
      { id: 'mist-in', kind: 'video', fileName: 'managed-in.webm' },
      { id: 'mist-out', kind: 'video', fileName: 'managed-out.webm' },
    ], avatarCatalog: { activeAvatarId: 'host', avatars: [{ id: 'host', modelId: 'builtin-ren' }, { id: 'other' }], models: [],
      locks: [] as { kind: string; resourceId: string; avatarId: string }[] } }
    const getConfig = vi.fn(async () => ({ ok: true, value: { active } }))
    const runtime = makeLifecycleNeutralMetadataRuntime([], startingSnapshot())
    const registered = registerTestIpcHandlers(runtime, fixtures.windows, events, undefined, { console: { getConfig } })
    const handler = registered.handlers.get('mirror:get-presentation')!
    const event = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    const result = await handler(event)
    expect(result).toMatchObject({ config: presentation, background: null,
      entranceVideo: { id: 'mist-in', kind: 'video' }, exitVideo: { id: 'mist-out', kind: 'video' } })
    expect(JSON.stringify(result)).not.toContain('fileName'); expect(JSON.stringify(result)).not.toContain('host')
    active.avatarCatalog.locks = [{ kind: 'visual', resourceId: 'mist-in', avatarId: 'other' }]
    active.visualAssets[1].kind = 'image'
    expect(await handler(event)).toMatchObject({ entranceVideo: null, exitVideo: null })
    active.visualAssets = []
    expect(await handler(event)).toMatchObject({ entranceVideo: null, exitVideo: null })
    expect(await handler(event, { path: 'unmanaged.webm' })).toBeNull()
    expect(await handler({ sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame })).toBeNull()
  })

  it('strictly validates ritual video refs in preload while accepting legacy payloads', async () => {
    vi.resetModules()
    let exposed: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
    const config = { ...DEFAULT_PRESENTATION, mode: 'reflective', entranceMs: 4000, entranceVideoId: 'mist-in', exitVideoId: 'mist-out' }
    const valid = { config, background: null, entranceVideo: { id: 'mist-in', kind: 'video' }, exitVideo: { id: 'mist-out', kind: 'video' } }
    let payload: unknown = valid
    vi.doMock('electron', () => ({ contextBridge: { exposeInMainWorld: (_name: string, bridge: typeof exposed) => { exposed = bridge } },
      ipcRenderer: { invoke: vi.fn(async () => payload), on: vi.fn(), removeListener: vi.fn(), send: vi.fn() } }))
    try {
      await import('../../src/preload/mirror')
      expect(await exposed.getPresentation()).toEqual(valid)
      for (const video of [{ id: 'missing', kind: 'video' }, { id: 'mist-in', kind: 'image' },
        { id: 'mist-in', kind: 'video', path: 'unmanaged.webm' }, { id: '../mist-in', kind: 'video' }, undefined]) {
        payload = { ...valid, entranceVideo: video }
        expect(await exposed.getPresentation()).toBeNull()
      }
      payload = { ...valid, unexpected: true }
      expect(await exposed.getPresentation()).toBeNull()
      payload = { config: DEFAULT_PRESENTATION, background: null }
      expect(await exposed.getPresentation()).toEqual(payload)
      payload = { ...valid, entranceVideo: null, exitVideo: null }
      expect(await exposed.getPresentation()).toEqual(payload)
    } finally { vi.doUnmock('electron'); vi.resetModules() }
  })

  it('passes only valid Interactive Studio Console commands, including the Mirror mode switch', async () => {
    vi.resetModules()
    let exposed: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
    const invoke = vi.fn(async () => ({ ok: true }))
    vi.doMock('electron', () => ({ contextBridge: { exposeInMainWorld: (_name: string, bridge: typeof exposed) => { exposed = bridge } },
      ipcRenderer: { invoke, on: vi.fn(), removeListener: vi.fn(), send: vi.fn() } }))
    try {
      await import('../../src/preload/console')
      for (const command of [{ action: 'status' }, { action: 'mode', mode: 'studio' }, { action: 'mode', mode: 'conversation' }]) {
        await exposed.studio(command)
        expect(invoke).toHaveBeenLastCalledWith('console:studio', command)
      }
      invoke.mockClear()
      for (const command of [{ action: 'mode' }, { action: 'mode', mode: 'party' }, { action: 'status', mode: 'studio' }, { action: 'delete' }]) {
        await expect(exposed.studio(command)).resolves.toMatchObject({ ok: false, error: 'console_request_invalid' })
      }
      expect(invoke).not.toHaveBeenCalled()
    } finally { vi.doUnmock('electron'); vi.resetModules() }
  })

  it('limits media imports to valid Console picker requests and sanitizes failures', async () => {
    const fixtures = makeTrackedRendererWindows()
    const events: MetadataEvent[] = []
    const importer = vi.fn(async () => [])
    const runtime = makeLifecycleNeutralMetadataRuntime([], startingSnapshot())
    const registered = registerTestIpcHandlers(runtime, fixtures.windows, events, undefined, { importMedia: importer })
    const handler = registered.handlers.get('console:import-media')!
    const consoleEvent = { sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }
    const mirrorEvent = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
    await expect(handler(mirrorEvent, { kind: 'all', multiple: true })).resolves.toMatchObject({ ok: false })
    for (const request of [{ kind: 'all', multiple: true, path: 'private-path' }, { kind: 'all' }, { kind: 'invalid', multiple: true }]) {
      await expect(handler(consoleEvent, request)).resolves.toMatchObject({ ok: false, error: 'console_request_invalid' })
    }
    expect(importer).not.toHaveBeenCalled()
    await expect(handler(consoleEvent, { kind: 'all', multiple: true })).resolves.toEqual({ ok: true, value: [] })
    expect(importer).toHaveBeenCalledWith({ kind: 'all', multiple: true })
    importer.mockRejectedValueOnce(new Error('private-path'))
    const failure = await handler(consoleEvent, { kind: 'visual', multiple: false })
    expect(failure).toMatchObject({ ok: false, reason: 'cause=runtime_action_failed' })
    expect(JSON.stringify({ events, failure })).not.toContain('private-path')
  })
  it('creates the renderer-safe Starting snapshot before local initialization', () => {
    const snapshot = startingSnapshot()

    expect(snapshot.lifecycle).toBe('starting')
    expect(snapshot.configVersion).toBeNull()
    expect(snapshot.modules).toEqual(DEFAULT_MODULE_STATUSES)
    expect(snapshot.identityStatus).toBe('unassigned')
    expect(snapshot.realtimeSessionId).toBeNull()
    expect(snapshot.lastError).toBeNull()
    expect(snapshot.maintenance).toBeNull()
    expect(Object.prototype.hasOwnProperty.call(snapshot, 'activeProfileId')).toBe(false)
    expectNoIdentifierKeys(snapshot)
    expectNoPrivateSentinels(snapshot)
  })

  it('runs injected boot factories in the exact accepted order', async () => {
    const harness = makeBootHarness()
    const runtime = startBoot(harness.options)

    expect(await runtime.ready).toBeUndefined()
    expect(harness.calls).toEqual([
      'createTelemetry',
      'configService.initialize',
      'resolveModelSettings',
      'openSqlite',
      'createMockModuleFactory',
      'createModuleRegistry',
      'createLifecycleActor',
    ])
    expect(runtime.snapshot().lifecycle).toBe('dormant')
    expectNoPrivateSentinels(runtime.snapshot())
    expectReasonedMetadataEvents(harness.events)
  })

  it('keeps Starting visible while ConfigService.initialize is pending', async () => {
    const harness = makeBootHarness({ pendingConfig: true })
    const runtime = startBoot(harness.options)

    expect(runtime.snapshot().lifecycle).toBe('starting')
    expect(harness.calls.slice(0, 2)).toEqual([
      'createTelemetry',
      'configService.initialize',
    ])

    harness.releaseConfig()
    await runtime.ready
    expect(runtime.snapshot().lifecycle).toBe('dormant')
  })

  it.each([
    { failure: 'config' as const, code: 'config_read_failed', sentinel: RAW_CONFIG_ERROR },
    { failure: 'model' as const, code: 'model_settings_invalid_config', sentinel: RAW_MODEL_ERROR },
    { failure: 'sqlite' as const, code: 'sqlite_open_failed', sentinel: RAW_SQLITE_ERROR },
  ])(
    'routes $failure local-essential failure to stable Maintenance without the raw sentinel',
    async ({ failure, code, sentinel }) => {
      const harness = makeBootHarness({ failure })
      const runtime = startBoot(harness.options)

      await runtime.ready
      const snapshot = runtime.snapshot()

      expect(snapshot.lifecycle).toBe('maintenance')
      expect(snapshot.maintenance).toEqual(expect.objectContaining({ code }))
      expect(harness.calls).toContain('createModuleRegistry')
      expect(harness.calls).toContain('createLifecycleActor')
      expect(serialize(snapshot)).not.toContain(sentinel)
      expectNoPrivateSentinels(snapshot)
      expectReasonedMetadataEvents(harness.events)
    },
  )

  it('routes a ConfigServiceError for unsupported schema to Maintenance with safe metadata only', async () => {
    const harness = makeBootHarness({ configError: unsupportedSchemaConfigError() })
    const runtime = startBoot(harness.options)

    await runtime.ready
    const snapshot = runtime.snapshot()

    expect(snapshot.lifecycle).toBe('maintenance')
    expect(snapshot.maintenance).toEqual({
      code: 'config_schema_unsupported',
      detail: 'config_schema_unsupported',
    })
    expect(snapshot.lastError).toEqual(expect.objectContaining({
      module: 'config',
      error_code: 'config_schema_unsupported',
    }))
    expect(harness.events).toContainEqual(expect.objectContaining({
      module: 'config',
      event: 'local_core_failed',
      status: 'failed',
      error_code: 'config_schema_unsupported',
      reason: 'operation=initialize;cause=read_failed',
      source: 'runtime',
    }))
    expectNoIdentifierKeys(snapshot)
    expectNoPrivateSentinels(snapshot)
    expectNoPrivateSentinels(harness.events)
    expect(serialize(snapshot)).not.toContain(RAW_CONFIG_ERROR)
    expect(serialize(harness.events)).not.toContain(RAW_CONFIG_ERROR)
    expectReasonedMetadataEvents(harness.events)
  })

  it('keeps failed and degraded non-core modules visible without gating Dormant', async () => {
    const harness = makeBootHarness({
      moduleStatuses: {
        openai: 'failed',
        wake: 'degraded',
        camera: 'failed',
        lighting: 'degraded',
      },
    })
    const runtime = startBoot(harness.options)

    await runtime.ready
    const snapshot = runtime.snapshot()

    expect(snapshot.lifecycle).toBe('dormant')
    expect((snapshot.modules as ModuleStatuses).openai).toBe('failed')
    expect((snapshot.modules as ModuleStatuses).wake).toBe('degraded')
    expect((snapshot.modules as ModuleStatuses).camera).toBe('failed')
    expect((snapshot.modules as ModuleStatuses).lighting).toBe('degraded')
    expect(harness.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ module: 'openai', reason: 'probe_failed' }),
      expect.objectContaining({ module: 'wake', reason: 'probe_degraded' }),
      expect.objectContaining({ module: 'camera', reason: 'probe_failed' }),
      expect.objectContaining({ module: 'lighting', reason: 'probe_degraded' }),
    ]))
    expectReasonedMetadataEvents(harness.events)
  })

  it('projects only bounded identity status and Main-owned metadata', () => {
    const snapshot = projectSnapshot({
      state: 'active',
      context: {
        activationId: ACTIVATION_ID_SENTINEL,
        realtimeSessionId: REALTIME_SESSION_ID_SENTINEL,
        sessionGeneration: 4,
        activeProfileId: PROFILE_ID_SENTINEL,
        guestId: GUEST_ID_SENTINEL,
        candidateProfileId: CANDIDATE_ID_SENTINEL,
        modelId: MODEL_ID_SENTINEL,
        lastInteractionAt: FIXED_TIME,
        sceneInvocationId: 'synthetic-scene-invocation',
      },
      appVersion: 'synthetic-app-version',
      buildCommit: 'synthetic-build-commit',
      configVersion: 7,
      modules: DEFAULT_MODULE_STATUSES,
      lastError: null,
      maintenance: null,
    })

    expect(snapshot.lifecycle).toBe('active')
    expect(snapshot.identityStatus).toBe('active')
    expect(snapshot.configVersion).toBe(7)
    expect(snapshot.realtimeSessionId).toBe(REALTIME_SESSION_ID_SENTINEL)
    expect(Object.prototype.hasOwnProperty.call(snapshot, 'activeProfileId')).toBe(false)
    expectNoIdentifierKeys(snapshot)
    expectNoPrivateSentinels(snapshot)
  })

  it('preserves the R2 simulator result shape while sequencing wake events', async () => {
    const harness = makeBootHarness()
    const runtime = startBoot(harness.options)
    await runtime.ready

    const result = await runtime.handleSimulator({ type: 'wake' })

    expectSuccessfulSimulatorResult(result)
    expect(harness.sentLifecycleEvents.slice(-2)).toEqual([
      {
        type: 'WAKE_DETECTED',
        activationId: ACTIVATION_ID_SENTINEL,
        lastInteractionAt: FIXED_TIME,
      },
      {
        type: 'REALTIME_READY',
        realtimeSessionId: REALTIME_SESSION_ID_SENTINEL,
      },
    ])
    expectNoPrivateSentinels(result)
    expectNoRealtimeSessionSentinel(result)
    expectReasonedMetadataEvents(harness.events)
  })

  it('returns the authoritative result shape and records a reason when wake is ignored outside Dormant', async () => {
    const harness = makeBootHarness()
    const runtime = startBoot(harness.options)
    await runtime.ready

    await runtime.handleSimulator({ type: 'wake' })
    const eventCountBeforeIgnoredCommand = harness.events.length
    const lifecycleEventCountBeforeIgnoredCommand = harness.sentLifecycleEvents.length

    const ignored = await runtime.handleSimulator({ type: 'wake' })

    expectSimulatorResultShape(ignored)
    expectNoPrivateSentinels(ignored)
    expectNoRealtimeSessionSentinel(ignored)
    expect(runtime.snapshot().lifecycle).toBe('active')
    expect(harness.sentLifecycleEvents).toHaveLength(lifecycleEventCountBeforeIgnoredCommand)
    expect(harness.events.slice(eventCountBeforeIgnoredCommand)).toContainEqual(expect.objectContaining({
      module: 'app',
      event: 'simulator_command_ignored',
      reason: 'state=active;command=wake;cause=not_dormant',
      source: 'simulator',
    }))
    expectReasonedMetadataEvents(harness.events)
  })

  it('does not expose a public realtime readiness simulator command', () => {
    const rejected = (validateSimulatorPayload as unknown as (value: unknown) => unknown)({
      type: 'realtime_ready',
    })

    expect(rejected).toEqual({ ok: false, reason: 'ipc_payload_invalid' })
    expectNoPrivateSentinels(rejected)
  })

  it('routes cloud failure to OfflineLoop and recovers to clean Dormant', async () => {
    const harness = makeBootHarness()
    const runtime = startBoot(harness.options)
    await runtime.ready

    await runtime.handleSimulator({ type: 'wake' })
    const failed = await runtime.handleSimulator({ type: 'cloud_failure' })
    expectSuccessfulSimulatorResult(failed)
    expect(runtime.snapshot().lifecycle).toBe('offlineLoop')

    const recovered = await runtime.handleSimulator({ type: 'cloud_recovery' })
    expectSuccessfulSimulatorResult(recovered)
    const snapshot = runtime.snapshot()
    expect(snapshot.lifecycle).toBe('dormant')
    expect(snapshot.identityStatus).toBe('unassigned')
    expect(snapshot.realtimeSessionId).toBeNull()
    expect(snapshot.lastError).toBeNull()
    expect(snapshot.maintenance).toBeNull()
    expectNoPrivateSentinels({ failed, recovered, snapshot })
  })

  it('exchanges a Live offer only once for an issued current Mirror visit', async () => {
    const fixture = makeTrackedRendererWindows()
    const identity = { realtimeSessionId: 'synthetic-live', sessionGeneration: 1 }
    const snapshot = { configVersion: 7, fingerprint: 'synthetic-fingerprint', sdkVersion: '0.20.0',
      realtimeDialogue: LIVE_CONFIG.model, inputTranscription: 'synthetic-transcribe', memoryExtractor: 'synthetic-model',
      voice: 'cedar', reasoningEffort: 'low', turnDetectionProfile: 'semantic-vad', takenAt: FIXED_TIME }
    const broker = vi.fn(async () => ({ ok: true, sdp: 'synthetic-answer' }))
    const runtime = { ready: Promise.resolve(), snapshot: startingSnapshot, handleSimulator: async () => ({ op: 'success' as const }),
      requestRealtimeClientSecret: async () => ({ identity, snapshot, clientSecret: { value: 'ek_synthetic-secret' } }),
      isRealtimeSessionCurrent: (candidate: typeof identity) => candidate.realtimeSessionId === identity.realtimeSessionId
        && candidate.sessionGeneration === identity.sessionGeneration }
    const registered = registerTestIpcHandlers(runtime, fixture.windows, [], undefined, { openLiveSession: broker })
    const mirror = { sender: fixture.mirrorSender, senderFrame: fixture.mirrorFrame }
    const console = { sender: fixture.consoleSender, senderFrame: fixture.consoleFrame }
    const open = registered.handlers.get(MIRROR_IPC_CHANNELS.openLiveSession)!
    const offer = { identity, voice: 'cedar', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
      instructions: 'Synthetic persona', backendInstructions: 'Synthetic backend', tools: [] }
    expect(await open(mirror, offer)).toMatchObject({ ok: false, reason: 'live_session_stale' })
    expect(await registered.handlers.get(MIRROR_IPC_CHANNELS.requestRealtimeClientSecret)!(mirror)).toMatchObject({ status: 'accepted' })
    expect(await open(console, offer)).toMatchObject({ ok: false, reason: 'live_session_sender_rejected' })
    expect(await open(mirror, { ...offer, voice: 'marin' })).toMatchObject({ ok: false, reason: 'live_session_stale' })
    expect(await open(mirror, offer)).toEqual({ ok: true, sdp: 'synthetic-answer' })
    expect(await open(mirror, offer)).toMatchObject({ ok: false, reason: 'live_session_stale' })
    expect(broker).toHaveBeenCalledOnce()
  })

  it.each(['studio_default', 'chat'] as const)('scopes Live Studio offers to each Main-owned visit (%s)', async mode => {
    const fixture = makeTrackedRendererWindows()
    const identity = { realtimeSessionId: 'synthetic-studio', sessionGeneration: 1 }
    const snapshot = { configVersion: 7, fingerprint: 'synthetic-fingerprint', sdkVersion: '0.20.0',
      realtimeDialogue: LIVE_CONFIG.model, inputTranscription: 'synthetic-transcribe', memoryExtractor: 'synthetic-model',
      voice: 'cedar', reasoningEffort: 'low', turnDetectionProfile: 'semantic-vad', takenAt: FIXED_TIME }
    const experience = { ...defaultExperience(), defaultMode: mode === 'studio_default' ? 'portrait_studio' as const : 'conversation' as const,
      visitorMayRequest: true }
    const avatar = { name: 'Synthetic', personality: 'Synthetic persona', speakingStyle: 'Plain',
      wakeGreeting: 'Hello', sleepFarewell: 'Goodbye', experience: sessionExperience(experience) }
    const appSnapshot = { ...startingSnapshot(), lifecycle: 'active', ...identity }
    const broker = vi.fn(async () => ({ ok: true, sdp: 'synthetic-answer' }))
    const runtime = { ready: Promise.resolve(), snapshot: () => appSnapshot,
      handleSimulator: async () => ({ op: 'success' as const }),
      getAvatarSkillsForRuntime: () => ({ imageGeneration: true }),
      getPublishedSceneConfigForRuntime: async () => ({
        avatarCatalog: { activeAvatarId: 'synthetic', avatars: [{ id: 'synthetic', experience }] },
      }),
      requestRealtimeClientSecret: async () => ({ identity, snapshot, avatar, clientSecret: { value: 'ek_synthetic-secret' } }),
      isRealtimeSessionCurrent: (candidate: typeof identity) => candidate.realtimeSessionId === identity.realtimeSessionId
        && candidate.sessionGeneration === identity.sessionGeneration }
    const images = imageService.createAvatarImageService({
      credentials: { get: async () => ({ accessToken: 'synthetic', accountId: 'synthetic' }),
        refreshAfterRejection: async () => null, status: async () => ({ status: 'signed_in' }) },
      report: vi.fn(),
      fetchImpl: vi.fn(async () => { throw Error('unexpected_provider_request') }),
    })
    const spy = vi.spyOn(imageService, 'createAvatarImageService').mockReturnValue(images)
    try {
      const registered = registerTestIpcHandlers(runtime, fixture.windows, [], undefined, { openLiveSession: broker })
      const mirror = { sender: fixture.mirrorSender, senderFrame: fixture.mirrorFrame }
      const open = registered.handlers.get(MIRROR_IPC_CHANNELS.openLiveSession)!
      const issue = () => registered.handlers.get(MIRROR_IPC_CHANNELS.requestRealtimeClientSecret)!(mirror)
      const request = (request: unknown) => registered.handlers.get(STUDIO_MIRROR_CHANNEL)!(mirror, { identity, request })
      const chat = { identity, voice: 'cedar', sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
        instructions: 'Synthetic persona', backendInstructions: 'Synthetic backend', tools: [] }
      const studio = { ...chat, studio: true, tools: [{ name: 'studio_answer', description: 'Answer', parameters: {} }] }
      const stale = { ok: false, reason: 'live_session_stale' }
      const accepted = { ok: true, sdp: 'synthetic-answer' }
      expect(await open(mirror, studio)).toEqual(stale)
      expect(await issue()).toMatchObject({ status: 'accepted' })
      if (mode === 'studio_default') {
        expect(await open(mirror, { ...studio, tools: [{ name: 'memory', description: 'Memory', parameters: {} }] }))
          .toMatchObject({ ok: false, reason: 'live_session_invalid_offer' })
        expect(await open(mirror, studio)).toEqual(accepted)
        expect(await open(mirror, studio)).toEqual(stale)
      } else {
        expect(await open(mirror, studio)).toEqual(stale)
        expect(await open(mirror, chat)).toEqual(accepted)
      }
      const start = () => request({ action: 'start', source: 'visitor' })
      expect(await start()).toMatchObject({ status: 'accepted' })
      expect(await open(mirror, studio)).toEqual(mode === 'studio_default' ? stale : accepted)
      expect(await issue()).toMatchObject({ status: 'accepted' })
      expect(await open(mirror, studio)).toEqual(stale)
      expect(await request({ action: 'exit' })).toMatchObject({ status: 'accepted' })
      expect(await open(mirror, studio)).toEqual(stale)
      expect(await open(mirror, chat)).toEqual(mode === 'studio_default' ? accepted : stale)
      expect(await start()).toMatchObject({ status: 'accepted' })
      // Leaving a Studio while its SDP exchange is pending retires the offer.
      let resolveAnswer!: (value: typeof accepted) => void
      broker.mockImplementationOnce(() => new Promise(resolve => { resolveAnswer = resolve }))
      const pending = open(mirror, studio)
      await vi.waitFor(() => expect(broker).toHaveBeenCalledTimes(3))
      expect(await request({ action: 'exit' })).toMatchObject({ status: 'accepted' })
      resolveAnswer(accepted)
      expect(await pending).toEqual(stale)
      // A later authorized run may still have one fresh Live transport.
      expect(await start()).toMatchObject({ status: 'accepted' })
      expect(await open(mirror, studio)).toEqual(accepted)
      expect(await open(mirror, studio)).toEqual(stale)
      expect(await request({ action: 'exit' })).toMatchObject({ status: 'accepted' })
      expect(broker).toHaveBeenCalledTimes(4)
    } finally { spy.mockRestore() }
  })

  it('keeps exact Mirror and Console channel allowlists', () => {
    expect(MIRROR_IPC_CHANNELS).toEqual({
      reportRealtimeRuntimeOutcome: 'mirror:report-realtime-runtime-outcome',
      reportRealtimeFailure: 'mirror:report-realtime-failure',
      reportRealtimeMetadata: REPORT_REALTIME_METADATA_CHANNEL,
      sleepRequest: 'mirror:sleep-request',
      mediaSkill: 'mirror:media-skill',
      findMedia: 'mirror:find-media',
      searchYoutube: 'mirror:search-youtube',
      setDeveloperMode: 'mirror:set-developer-mode',
      readDeveloperFrame: 'mirror:read-developer-frame',
      realtimeRuntimeCommand: 'mirror:realtime-runtime-command',
      getSnapshot: 'mirror:get-snapshot',
      snapshot: 'mirror:snapshot',
      requestRealtimeClientSecret: 'mirror:request-realtime-client-secret',
      openLiveSession: 'mirror:open-live-session',
      interrupt: 'mirror:interrupt',
      avatarControl: 'mirror:avatar-control',
      reportAvatarRuntime: 'mirror:report-avatar-runtime',
      reportSceneAction: 'mirror:report-scene-action',
      reportSceneVisual: 'mirror:report-scene-visual',
      getSceneCatalog: 'mirror:get-scene-catalog',
      triggerScene: 'mirror:trigger-scene',
      stopScene: 'mirror:stop-scene',
      sceneStatus: 'mirror:scene-status',
      ready: 'boot:renderer-ready',
    })
    expect(CONSOLE_IPC_CHANNELS).toEqual({
      getSnapshot: 'console:get-snapshot',
      snapshot: 'console:snapshot',
      simulate: 'console:simulate',
      startConversation: 'console:start-conversation',
      disconnect: 'console:disconnect',
      interrupt: 'console:interrupt',
      overview: 'console:get-overview',
      events: 'console:get-events',
      config: 'console:get-config',
      models: 'console:get-models',
      phaseTests: 'console:get-phase-tests',
      avatarRuntime: 'console:get-avatar-runtime',
      avatarControl: 'console:avatar-control',
      runScene: 'console:run-scene',
      stopScenes: 'console:stop-scenes',
      sceneStatus: 'console:scene-status',
      uploadMusic: 'console:upload-music',
      uploadVisual: 'console:upload-visual',
      finalizeVisual: 'console:finalize-visual',
      cancelVisual: 'console:cancel-visual',
      saveModelDraft: 'console:save-model-draft',
      saveDraft: 'console:save-draft',
      loadAvatar: 'console:load-avatar',
      deleteAvatar: 'console:delete-avatar',
      testDraft: 'console:test-draft',
      publish: 'console:publish',
      rollback: 'console:rollback',
      nextRuntime: 'console:create-next-runtime',
      ready: 'boot:renderer-ready',
    })
    expect(CONSOLE_IPC_CHANNELS as unknown as Record<string, unknown>).not.toHaveProperty(
      'reportRealtimeMetadata',
    )
  })

  describe('P1-U7F3 Mirror renderer realtime metadata transport', () => {
    it('forwards only exact session playback boundaries to idle tracking', async () => {
      const events: MetadataEvent[] = []
      const fixtures = makeTrackedRendererWindows()
      const noteRealtimeActivity = vi.fn()
      const runtime = { ...makeLifecycleNeutralMetadataRuntime([], startingSnapshot()), noteRealtimeActivity }
      const registered = registerTestIpcHandlers(runtime, fixtures.windows, events)
      const handler = registered.handlers.get(REPORT_REALTIME_METADATA_CHANNEL) as IpcHandler
      const sender = { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }
      for (const reason of ['cause=output_started', 'cause=output_stopped', 'cause=output_interrupted']) {
        await handler(sender, { kind: 'session', status: 'success', reason, sessionId: 'session-7' })
      }
      await handler(sender, { kind: 'playback', status: 'degraded', reason: 'audio_device_enumeration_failed' })
      await handler(sender, { kind: 'session', status: 'success', reason: 'cause=output_started' })
      await handler(sender, { kind: 'session', status: 'failed', reason: 'cause=output_started', sessionId: 'session-7' })
      expect(noteRealtimeActivity.mock.calls).toEqual([
        ['assistant_playback_started', 'session-7'], ['assistant_playback', 'session-7'], ['assistant_playback', 'session-7'],
      ])
    })

    const validReports: ReadonlyArray<{
      readonly report: RendererMetadataReport
      readonly event: string
    }> = [
      {
        report: {
          kind: 'session',
          status: 'success',
          reason: 'session_started',
          durationMs: 42,
          sessionId: 'session-7',
        },
        event: 'realtime_session_metadata',
      },
      {
        report: {
          kind: 'mic',
          status: 'degraded',
          reason: 'handoff_degraded',
        },
        event: 'realtime_mic_metadata',
      },
      {
        report: {
          kind: 'playback',
          status: 'failed',
          reason: 'playback_failed',
        },
        event: 'realtime_playback_metadata',
      },
      {
        report: {
          kind: 'transcript',
          status: 'info',
          reason: 'transcript_unavailable',
        },
        event: 'realtime_transcript_metadata',
      },
      {
        report: {
          kind: 'cleanup',
          status: 'success',
          reason: 'cleanup_completed',
        },
        event: 'realtime_cleanup_metadata',
      },
      {
        report: {
          kind: 'avatar',
          status: 'success',
          reason: 'cubism_avatar_ready',
        },
        event: 'avatar_runtime_metadata',
      },
    ]

    it('keeps the metadata channel and method Mirror-only', () => {
      expect(MIRROR_IPC_CHANNELS as unknown as Record<string, unknown>).toHaveProperty(
        'reportRealtimeMetadata',
        REPORT_REALTIME_METADATA_CHANNEL,
      )
      expect(CONSOLE_IPC_CHANNELS as unknown as Record<string, unknown>).not.toHaveProperty(
        'reportRealtimeMetadata',
      )
    })

    it.each(validReports)(
      'registers and normalizes $report.kind metadata without lifecycle callbacks',
      async ({ report, event }) => {
        const events: MetadataEvent[] = []
        const calls: string[] = []
        const snapshot = startingSnapshot()
        const snapshotBefore = serialize(snapshot)
        const fixtures = makeTrackedRendererWindows()
        const runtime = makeLifecycleNeutralMetadataRuntime(calls, snapshot)
        const registered = registerTestIpcHandlers(runtime, fixtures.windows, events)
        const handler = registered.handlers.get(REPORT_REALTIME_METADATA_CHANNEL) as IpcHandler

        expect(handler).toBeTypeOf('function')
        await Promise.resolve(handler(
          { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame },
          report,
        ))

        const expectedEvent: MetadataEvent = {
          module: report.kind === 'avatar' ? 'avatar' : 'openai',
          event,
          status: report.status,
          reason: report.reason,
          source: 'runtime',
          ...(report.durationMs === undefined ? {} : { duration_ms: report.durationMs }),
          ...(report.sessionId === undefined ? {} : { session_id: report.sessionId }),
        }
        expect(events).toEqual([expectedEvent])
        expect(calls).toEqual([])
        expect(serialize(runtime.snapshot())).toBe(snapshotBefore)
        expectNoPrivateSentinels({ events, report })
        expectNoRealtimeSessionSentinel({ events, report })
      },
    )

    it('rejects unauthorized senders and malformed payloads with only stable IPC metadata', async () => {
      const validReport: RendererMetadataReport = {
        kind: 'session',
        status: 'success',
        reason: 'session_started',
      }
      const cases: ReadonlyArray<{
        readonly label: string
        readonly sender: 'console' | 'unknown' | 'wrong-frame' | 'mirror'
        readonly args: unknown[]
        readonly expected: MetadataEvent
      }> = [
        {
          label: 'Console sender',
          sender: 'console',
          args: [validReport],
          expected: {
            module: 'app',
            event: 'ipc_sender_rejected',
            status: 'failed',
            reason: 'web_contents_mismatch',
            source: 'runtime',
          },
        },
        {
          label: 'unknown sender',
          sender: 'unknown',
          args: [validReport],
          expected: {
            module: 'app',
            event: 'ipc_sender_rejected',
            status: 'failed',
            reason: 'unknown_sender',
            source: 'runtime',
          },
        },
        {
          label: 'wrong-frame sender',
          sender: 'wrong-frame',
          args: [validReport],
          expected: {
            module: 'app',
            event: 'ipc_sender_rejected',
            status: 'failed',
            reason: 'sender_frame_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'extra payload argument',
          sender: 'mirror',
          args: [validReport, 'unexpected'],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'missing payload argument',
          sender: 'mirror',
          args: [],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'extra payload key',
          sender: 'mirror',
          args: [{ ...validReport, extra: 'discarded' }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'bad kind',
          sender: 'mirror',
          args: [{ ...validReport, kind: 'unknown' }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'bad status',
          sender: 'mirror',
          args: [{ ...validReport, status: 'ignored' }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'unsafe reason',
          sender: 'mirror',
          args: [{ ...validReport, reason: 'unsafe reason' }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'too-long reason',
          sender: 'mirror',
          args: [{ ...validReport, reason: 'r'.repeat(1025) }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'unsafe session ID',
          sender: 'mirror',
          args: [{ ...validReport, sessionId: 'session id' }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'too-long session ID',
          sender: 'mirror',
          args: [{ ...validReport, sessionId: 's'.repeat(65) }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'noninteger duration',
          sender: 'mirror',
          args: [{ ...validReport, durationMs: 1.5 }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'nonfinite duration',
          sender: 'mirror',
          args: [{ ...validReport, durationMs: Number.POSITIVE_INFINITY }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'negative duration',
          sender: 'mirror',
          args: [{ ...validReport, durationMs: -1 }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
        {
          label: 'overbound duration',
          sender: 'mirror',
          args: [{ ...validReport, durationMs: 86_400_001 }],
          expected: {
            module: 'app',
            event: 'ipc_payload_invalid',
            status: 'failed',
            error_code: 'ipc_payload_invalid',
            reason: 'payload_schema_invalid',
            source: 'runtime',
          },
        },
      ]

      for (const testCase of cases) {
        const events: MetadataEvent[] = []
        const calls: string[] = []
        const snapshot = startingSnapshot()
        const snapshotBefore = serialize(snapshot)
        const fixtures = makeTrackedRendererWindows()
        const unknownFrame = {}
        const unknownSender = {
          id: 803,
          mainFrame: unknownFrame,
          isDestroyed: () => false,
          send: () => {},
        }
        const runtime = makeLifecycleNeutralMetadataRuntime(calls, snapshot)
        const registered = registerTestIpcHandlers(runtime, fixtures.windows, events)
        const handler = registered.handlers.get(REPORT_REALTIME_METADATA_CHANNEL) as IpcHandler
        const event = testCase.sender === 'console'
          ? { sender: fixtures.consoleSender, senderFrame: fixtures.consoleFrame }
          : testCase.sender === 'unknown'
            ? { sender: unknownSender, senderFrame: unknownFrame }
            : testCase.sender === 'wrong-frame'
              ? { sender: fixtures.mirrorSender, senderFrame: {} }
              : { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame }

        expect(handler, testCase.label).toBeTypeOf('function')
        await Promise.resolve(handler(event, ...testCase.args))

        expect(events, testCase.label).toEqual([testCase.expected])
        expect(events.some((entry) => entry.module === 'openai'), testCase.label).toBe(false)
        expect(calls, testCase.label).toEqual([])
        expect(serialize(runtime.snapshot()), testCase.label).toBe(snapshotBefore)
        expectNoPrivateSentinels({ events, report: testCase.args })
        expectNoRealtimeSessionSentinel({ events, report: testCase.args })
      }
    })

    it('does not gate the renderer when the telemetry sink throws', async () => {
      const calls: string[] = []
      const snapshot = startingSnapshot()
      const snapshotBefore = serialize(snapshot)
      const fixtures = makeTrackedRendererWindows()
      const runtime = makeLifecycleNeutralMetadataRuntime(calls, snapshot)
      const registered = registerTestIpcHandlers(
        runtime,
        fixtures.windows,
        [],
        () => {
          throw new Error()
        },
      )
      const handler = registered.handlers.get(REPORT_REALTIME_METADATA_CHANNEL) as IpcHandler

      expect(handler).toBeTypeOf('function')
      await expect(Promise.resolve(handler(
        { sender: fixtures.mirrorSender, senderFrame: fixtures.mirrorFrame },
        {
          kind: 'session',
          status: 'success',
          reason: 'session_started',
        },
      ))).resolves.toBeUndefined()
      expect(calls).toEqual([])
      expect(serialize(runtime.snapshot())).toBe(snapshotBefore)
    })
  })

  it('authorizes only tracked main-frame senders with the expected webContents id', () => {
    const mainFrame = {}
    const consoleFrame = {}
    let destroyed = false
    const mirrorSender = {
      id: 101,
      mainFrame,
      isDestroyed: () => destroyed,
      send: () => {},
    }
    const consoleSender = {
      id: 202,
      mainFrame: consoleFrame,
      isDestroyed: () => false,
      send: () => {},
    }
    const windows = {
      mirror: { webContents: mirrorSender, webContentsId: 101 },
      console: { webContents: consoleSender, webContentsId: 202 },
    }
    const authorize = authorizeSender as unknown as (
      event: unknown,
      expectedKind: 'mirror' | 'console',
      trackedWindows: unknown,
    ) => { ok: boolean; reason?: string }

    expect(authorize({ sender: mirrorSender, senderFrame: mainFrame }, 'mirror', windows)).toEqual({ ok: true })
    expect(authorize({ sender: mirrorSender, senderFrame: consoleFrame }, 'mirror', windows)).toEqual({
      ok: false,
      reason: 'sender_frame_invalid',
    })

    destroyed = true
    expect(authorize({ sender: mirrorSender, senderFrame: mainFrame }, 'mirror', windows)).toEqual({
      ok: false,
      reason: 'window_destroyed',
    })
    destroyed = false

    expect(authorize({ sender: { ...mirrorSender, id: 999 }, senderFrame: mainFrame }, 'mirror', windows)).toEqual({
      ok: false,
      reason: 'web_contents_mismatch',
    })
    expect(authorize({ sender: { id: 303, mainFrame }, senderFrame: mainFrame }, 'mirror', windows)).toEqual({
      ok: false,
      reason: 'unknown_sender',
    })
    expect(authorize({ sender: consoleSender, senderFrame: consoleFrame }, 'mirror', windows).ok).toBe(false)
  })

  it('rejects wrong-kind senders and invalid Console simulator payloads at the registered handler boundary', async () => {
    const events: MetadataEvent[] = []
    const dispatched: unknown[] = []
    const mirrorFrame = {}
    const consoleFrame = {}
    const mirrorSender = {
      id: 501,
      mainFrame: mirrorFrame,
      isDestroyed: () => false,
      send: () => {},
    }
    const consoleSender = {
      id: 502,
      mainFrame: consoleFrame,
      isDestroyed: () => false,
      send: () => {},
    }
    const windows = {
      mirror: { webContents: mirrorSender, webContentsId: 501 },
      console: { webContents: consoleSender, webContentsId: 502 },
    }
    const runtime: BootRuntimeLike = {
      ready: Promise.resolve(),
      snapshot: startingSnapshot,
      handleSimulator(command) {
        dispatched.push(command)
        return { op: 'success' }
      },
    }
    const registered = registerTestIpcHandlers(runtime, windows, events)
    const simulate = registered.handlers.get(CONSOLE_IPC_CHANNELS.simulate) as IpcHandler

    const wrongKindResult = await simulate(
      { sender: mirrorSender, senderFrame: mirrorFrame },
      { type: 'wake' },
    )
    expectSimulatorResultShape(wrongKindResult)
    expectNoPrivateSentinels(wrongKindResult)
    expect(events).toContainEqual(expect.objectContaining({
      module: 'app',
      event: 'ipc_sender_rejected',
      reason: 'web_contents_mismatch',
      source: 'runtime',
    }))
    expect(dispatched).toHaveLength(0)

    const invalidPayloadResult = await simulate(
      { sender: consoleSender, senderFrame: consoleFrame },
      { type: 'wake', profileId: PROFILE_ID_SENTINEL },
    )
    expectSimulatorResultShape(invalidPayloadResult)
    expectNoPrivateSentinels(invalidPayloadResult)
    expect(events).toContainEqual(expect.objectContaining({
      module: 'app',
      event: 'ipc_payload_invalid',
      reason: 'payload_schema_invalid',
      source: 'runtime',
    }))
    expect(dispatched).toHaveLength(0)
    expectReasonedMetadataEvents(events)
  })

  it('accepts only exact simulator payloads and rejects identifier-shaped keys', () => {
    const validate = validateSimulatorPayload as unknown as (value: unknown) => unknown
    const validCommands = [
      { type: 'wake' },
      { type: 'cloud_failure' },
      { type: 'cloud_recovery' },
      { type: 'camera_result', faces: 0 },
      { type: 'camera_result', faces: 1 },
      { type: 'camera_result', faces: 'multiple' },
      { type: 'avatar_state', state: 'idle' },
      { type: 'scene_result', sceneId: 'scene-1', status: 'success' },
      { type: 'sqlite_failure' },
      { type: 'sleep' },
    ]
    for (const command of validCommands) {
      expect(validate(command)).toEqual({ ok: true, value: command })
    }

    const invalidCommands = [
      { type: 'wake', guestId: GUEST_ID_SENTINEL },
      { type: 'cloud_failure', profileId: PROFILE_ID_SENTINEL },
      { type: 'cloud_recovery', candidateProfileId: CANDIDATE_ID_SENTINEL },
      { type: 'sleep', modelId: MODEL_ID_SENTINEL },
      { type: 'camera_result', faces: 'two' },
      { type: 'avatar_state', state: 'unsafe state with spaces' },
      { type: 'scene_result', sceneId: 'scene-1', status: 'unknown' },
      { type: 'scene_result', sceneId: 'scene-1', status: 'success', profileId: PROFILE_ID_SENTINEL },
      { type: 'realtime_ready' },
    ]
    for (const command of invalidCommands) {
      const result = validate(command)
      expect(result).toEqual({ ok: false, reason: 'ipc_payload_invalid' })
      expectNoPrivateSentinels(result)
    }
  })

  it('keeps snapshot delivery failure non-gating and emits a stable metadata event', async () => {
    const events: MetadataEvent[] = []
    const delivered: Array<{ channel: string; payload: unknown }> = []
    const mirrorFrame = {}
    const consoleFrame = {}
    const mirrorSender = {
      id: 401,
      mainFrame: mirrorFrame,
      isDestroyed: () => false,
      send() {
        throw new Error(RAW_DELIVERY_ERROR)
      },
    }
    const consoleSender = {
      id: 402,
      mainFrame: consoleFrame,
      isDestroyed: () => false,
      send(channel: string, payload: unknown) {
        delivered.push({ channel, payload })
      },
    }
    const windows = {
      mirror: { webContents: mirrorSender, webContentsId: 401 },
      console: { webContents: consoleSender, webContentsId: 402 },
    }
    const snapshot = startingSnapshot()
    const publish = publishSnapshot as unknown as (
      kind: 'mirror' | 'console',
      value: unknown,
      trackedWindows: unknown,
      eventSink: { emit(event: MetadataEvent): void },
    ) => Promise<void> | void

    await publish('mirror', snapshot, windows, { emit: (event) => events.push({ ...event }) })
    await publish('console', snapshot, windows, { emit: (event) => events.push({ ...event }) })

    expect(delivered).toEqual([{ channel: 'console:snapshot', payload: snapshot }])
    expect(events).toContainEqual(expect.objectContaining({
      module: 'app',
      event: 'ipc_snapshot_delivery_failed',
      status: 'failed',
      reason: expect.stringContaining('window=mirror'),
      source: 'runtime',
    }))
    expectReasonedMetadataEvents(events)
    expectNoPrivateSentinels({ delivered, events })
    expectNoRealtimeSessionSentinel({ delivered, events })
  })

  it('does not report a closed optional Console as a snapshot delivery failure', async () => {
    const emit = vi.fn()
    await publishSnapshot('console', startingSnapshot(), new Map(), { emit })
    expect(emit).not.toHaveBeenCalled()
    await publishSnapshot('mirror', startingSnapshot(), new Map(), { emit })
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ reason: 'window=mirror;cause=window_unknown' }))
  })

  it('does not put model or private identifiers in any public boot result or event serialization', async () => {
    const harness = makeBootHarness()
    const runtime = startBoot(harness.options)
    await runtime.ready
    const simulatorResult = await runtime.handleSimulator({ type: 'wake' })

    expectNoPrivateSentinels(runtime.snapshot())
    expectNoPrivateSentinels(simulatorResult)
    expectNoRealtimeSessionSentinel(simulatorResult)
    expectReasonedMetadataEvents(harness.events)
    expect(serialize(runtime.snapshot())).not.toContain('modelId')
    expect(serialize(runtime.snapshot())).not.toContain('profileId')
    expect(serialize(runtime.snapshot())).not.toContain('candidateProfileId')
    expect(serialize(runtime.snapshot())).not.toContain('guestId')
  })

  describe('P1-U7F1 Main-to-Mirror runtime command dispatch', () => {
    const RUNTIME_COMMAND_CHANNEL = 'mirror:realtime-runtime-command'

    type RealtimeRuntimeCommand =
      | Readonly<{ operation: 'start'; reason: 'manual_start' }>
      | Readonly<{ operation: 'stop'; reason: 'manual_stop' }>
      | Readonly<{ operation: 'rollover'; reason: 'session_limit' }>

    type RuntimeCommandDispatchResult =
      | Readonly<{ status: 'success'; reason: 'runtime_command_delivered' }>
      | Readonly<{ status: 'failed'; reason: 'mirror_window_missing' }>
      | Readonly<{ status: 'failed'; reason: 'mirror_window_destroyed' }>
      | Readonly<{ status: 'failed'; reason: 'runtime_command_send_failed' }>

    type SentMessage = { channel: string; payload: unknown[] }

    function dispatchRuntimeCommand(
      command: RealtimeRuntimeCommand,
      windows: unknown,
    ): RuntimeCommandDispatchResult {
      const dispatch = (mainIpc as unknown as {
        dispatchMirrorRealtimeRuntimeCommand?: (
          value: RealtimeRuntimeCommand,
          trackedWindows: unknown,
        ) => RuntimeCommandDispatchResult
      }).dispatchMirrorRealtimeRuntimeCommand

      expect(dispatch).toBeTypeOf('function')
      return (dispatch as (
        value: RealtimeRuntimeCommand,
        trackedWindows: unknown,
      ) => RuntimeCommandDispatchResult)(command, windows)
    }

    function makeWindows(mode: 'live' | 'missing' | 'destroyed' | 'throws'): {
      windows: Record<string, unknown>
      mirrorMessages: SentMessage[]
      consoleMessages: SentMessage[]
    } {
      const mirrorMessages: SentMessage[] = []
      const consoleMessages: SentMessage[] = []
      const mirrorFrame = {}
      const consoleFrame = {}
      const consoleSender = {
        id: 702,
        mainFrame: consoleFrame,
        isDestroyed: () => false,
        send: (channel: string, ...payload: unknown[]) => {
          consoleMessages.push({ channel, payload })
        },
      }
      const windows: Record<string, unknown> = {
        console: { webContents: consoleSender, webContentsId: 702 },
      }

      if (mode !== 'missing') {
        const mirrorSender = {
          id: 701,
          mainFrame: mirrorFrame,
          isDestroyed: () => mode === 'destroyed',
          send: (channel: string, ...payload: unknown[]) => {
            if (mode === 'throws') throw new Error(RAW_DELIVERY_ERROR)
            mirrorMessages.push({ channel, payload })
          },
        }
        windows.mirror = { webContents: mirrorSender, webContentsId: 701 }
      }

      return { windows, mirrorMessages, consoleMessages }
    }

    it('delivers each exact frozen metadata-only command to live Mirror and never Console', () => {
      const validCommands: RealtimeRuntimeCommand[] = [
        { operation: 'start', reason: 'manual_start' },
        { operation: 'stop', reason: 'manual_stop' },
        { operation: 'rollover', reason: 'session_limit' },
      ]
      const { windows, mirrorMessages, consoleMessages } = makeWindows('live')

      for (const command of validCommands) {
        expect(dispatchRuntimeCommand(command, windows)).toEqual({
          status: 'success',
          reason: 'runtime_command_delivered',
        })
      }

      expect(mirrorMessages).toHaveLength(validCommands.length)
      for (const [index, command] of validCommands.entries()) {
        const sent = mirrorMessages[index]
        expect(sent?.channel).toBe(RUNTIME_COMMAND_CHANNEL)
        expect(sent?.payload).toHaveLength(1)
        expect(sent?.payload[0]).toEqual(command)
        expect(Object.keys(sent?.payload[0] as object).sort()).toEqual(['operation', 'reason'])
        expect(Object.isFrozen(sent?.payload[0])).toBe(true)
      }
      expect(consoleMessages).toHaveLength(0)
      expectNoIdentifierKeys(mirrorMessages)
      expectNoPrivateSentinels(mirrorMessages)
      expect(collectKeys(mirrorMessages).some((key) =>
        /secret|credential|profile|guest|candidate|transcript|audio|memory|private/i.test(key),
      )).toBe(false)
    })

    it.each([
      { mode: 'missing' as const, expected: { status: 'failed', reason: 'mirror_window_missing' } },
      { mode: 'destroyed' as const, expected: { status: 'failed', reason: 'mirror_window_destroyed' } },
      { mode: 'throws' as const, expected: { status: 'failed', reason: 'runtime_command_send_failed' } },
    ])('returns stable metadata-only result for $mode Mirror delivery', ({ mode, expected }) => {
      const { windows, mirrorMessages, consoleMessages } = makeWindows(mode)
      const result = dispatchRuntimeCommand(
        { operation: 'start', reason: 'manual_start' },
        windows,
      )

      expect(result).toEqual(expected)
      expect(Object.keys(result).sort()).toEqual(['reason', 'status'])
      expectNoIdentifierKeys(result)
      expectNoPrivateSentinels(result)
      expect(serialize(result)).not.toContain(RAW_DELIVERY_ERROR)
      expect(mirrorMessages).toHaveLength(0)
      expect(consoleMessages).toHaveLength(0)
    })
  })

  it('delivers the Main session-start bundle through the existing Mirror handler', async () => {
    const events: MetadataEvent[] = []
    const mirrorFrame = {}
    const consoleFrame = {}
    const mirrorSender = {
      id: 601,
      mainFrame: mirrorFrame,
      isDestroyed: () => false,
      send: () => {},
    }
    const consoleSender = {
      id: 602,
      mainFrame: consoleFrame,
      isDestroyed: () => false,
      send: () => {},
    }
    const windows = {
      mirror: { webContents: mirrorSender, webContentsId: 601 },
      console: { webContents: consoleSender, webContentsId: 602 },
    }
    const runtime = {
      ready: Promise.resolve(),
      snapshot: startingSnapshot,
      handleSimulator: async () => ({ op: 'success' as const }),
      requestRealtimeClientSecret: async () => ({
        snapshot: {
          configVersion: 7,
          fingerprint: 'synthetic-config-fingerprint',
          sdkVersion: '0.20.0',
          realtimeDialogue: 'synthetic-realtime-model',
          inputTranscription: 'synthetic-transcription-model',
          memoryExtractor: 'synthetic-memory-model',
          voice: 'synthetic-voice',
          reasoningEffort: 'low',
          turnDetectionProfile: 'semantic-vad',
          takenAt: FIXED_TIME,
        },
        identity: {
          realtimeSessionId: 'synthetic-realtime-session',
          sessionGeneration: 1,
        },
        clientSecret: {
          value: 'ek_synthetic-client-secret',
          expiresAt: 1_800_000_000,
        },
      }),
    }
    const registered = registerTestIpcHandlers(runtime, windows, events)
    const handler = registered.handlers.get(MIRROR_IPC_CHANNELS.requestRealtimeClientSecret) as IpcHandler

    await expect(handler({ sender: mirrorSender, senderFrame: mirrorFrame })).resolves.toEqual({
      status: 'accepted',
      reason: 'mirror_authorized',
      value: {
        snapshot: {
          configVersion: 7,
          fingerprint: 'synthetic-config-fingerprint',
          sdkVersion: '0.20.0',
          realtimeDialogue: 'synthetic-realtime-model',
          inputTranscription: 'synthetic-transcription-model',
          memoryExtractor: 'synthetic-memory-model',
          voice: 'synthetic-voice',
          reasoningEffort: 'low',
          turnDetectionProfile: 'semantic-vad',
          takenAt: FIXED_TIME,
        },
        identity: {
          realtimeSessionId: 'synthetic-realtime-session',
          sessionGeneration: 1,
        },
        clientSecret: 'ek_synthetic-client-secret',
        expiresAt: 1_800_000_000,
      },
    })
  })

  it.each([
    { sessionGeneration: 0, expectedStatus: 'rejected', expectedReason: 'invalid_payload' },
    { sessionGeneration: 1, expectedStatus: 'accepted', expectedReason: 'mirror_authorized' },
    {
      sessionGeneration: Number.MAX_SAFE_INTEGER,
      expectedStatus: 'accepted',
      expectedReason: 'mirror_authorized',
    },
  ])(
    'validates Main start-bundle sessionGeneration=$sessionGeneration',
    async ({ sessionGeneration, expectedStatus, expectedReason }) => {
      const events: MetadataEvent[] = []
      const mirrorFrame = {}
      const consoleFrame = {}
      const mirrorSender = {
        id: 611,
        mainFrame: mirrorFrame,
        isDestroyed: () => false,
        send: () => {},
      }
      const consoleSender = {
        id: 612,
        mainFrame: consoleFrame,
        isDestroyed: () => false,
        send: () => {},
      }
      const windows = {
        mirror: { webContents: mirrorSender, webContentsId: 611 },
        console: { webContents: consoleSender, webContentsId: 612 },
      }
      const runtime = {
        ready: Promise.resolve(),
        snapshot: startingSnapshot,
        handleSimulator: async () => ({ op: 'success' as const }),
        requestRealtimeClientSecret: async () => ({
          snapshot: {
            configVersion: 7,
            fingerprint: 'synthetic-config-fingerprint',
            sdkVersion: '0.20.0',
            realtimeDialogue: 'synthetic-realtime-model',
            inputTranscription: 'synthetic-transcription-model',
            memoryExtractor: 'synthetic-memory-model',
            voice: 'synthetic-voice',
            reasoningEffort: 'low',
            turnDetectionProfile: 'semantic-vad',
            takenAt: FIXED_TIME,
          },
          identity: {
            realtimeSessionId: 'synthetic-realtime-session',
            sessionGeneration,
          },
          clientSecret: {
            value: 'ek_synthetic-client-secret',
            expiresAt: 1_800_000_000,
          },
        }),
      }
      const registered = registerTestIpcHandlers(runtime, windows, events)
      const handler = registered.handlers.get(MIRROR_IPC_CHANNELS.requestRealtimeClientSecret) as IpcHandler

      const result = await handler({ sender: mirrorSender, senderFrame: mirrorFrame })

      expect(result).toEqual(expect.objectContaining({
        status: expectedStatus,
        reason: expectedReason,
      }))
      if (expectedStatus === 'accepted') {
        expect(result).toEqual(expect.objectContaining({
          value: expect.objectContaining({
            identity: expect.objectContaining({ sessionGeneration }),
          }),
        }))
      }
      expectNoPrivateSentinels(result)
      expectReasonedMetadataEvents(events)
    },
  )
})
