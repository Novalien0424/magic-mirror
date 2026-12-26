import { describe, expect, it, vi } from 'vitest'

import { projectAppSnapshot } from '../../src/main/boot'
import {
  CONSOLE_IPC_CHANNELS,
  MIRROR_IPC_CHANNELS,
  registerIpcHandlers,
} from '../../src/main/ipc'
import { createWebConsoleRegistry } from '../../src/main/web-console'

const TEST_TRANSCRIPT_SENTINEL = '__TEST_TRANSCRIPT_SENTINEL__'
const TEST_AUDIO_SENTINEL = '__TEST_AUDIO_SENTINEL__'
const TEST_PRIVATE_MEMORY_SENTINEL = '__TEST_PRIVATE_MEMORY_SENTINEL__'
const TEST_CREDENTIAL_SENTINEL = '__TEST_CREDENTIAL_SENTINEL__'
const TEST_IMAGE_SENTINEL = '__TEST_IMAGE_SENTINEL__'
const TEST_EMBEDDING_SENTINEL = '__TEST_EMBEDDING_SENTINEL__'
const TEST_CONFIGURED_VALUE_SENTINEL = '__TEST_CONFIGURED_VALUE_SENTINEL__'
const TEST_SERVICE_SENTINEL = '__TEST_SERVICE_SENTINEL__'
const TEST_RUNTIME_ATTEMPTED_STEPS_SENTINEL = '__TEST_RUNTIME_ATTEMPTED_STEPS_SENTINEL__'
const TEST_RUNTIME_FAILED_STEPS_SENTINEL = '__TEST_RUNTIME_FAILED_STEPS_SENTINEL__'
const TEST_RUNTIME_ERROR_SENTINEL = '__TEST_RUNTIME_ERROR_SENTINEL__'
const TEST_RUNTIME_MESSAGE_SENTINEL = '__TEST_RUNTIME_MESSAGE_SENTINEL__'
const TEST_RUNTIME_STACK_SENTINEL = '__TEST_RUNTIME_STACK_SENTINEL__'

const MIRROR_RUNTIME_OUTCOME_CHANNEL = 'mirror:report-realtime-runtime-outcome' as const
const MIRROR_REALTIME_FAILURE_CHANNEL = 'mirror:report-realtime-failure' as const

const PRIVACY_SENTINELS = [
  TEST_TRANSCRIPT_SENTINEL,
  TEST_AUDIO_SENTINEL,
  TEST_PRIVATE_MEMORY_SENTINEL,
  TEST_CREDENTIAL_SENTINEL,
  TEST_IMAGE_SENTINEL,
  TEST_EMBEDDING_SENTINEL,
  TEST_CONFIGURED_VALUE_SENTINEL,
  TEST_SERVICE_SENTINEL,
  TEST_RUNTIME_ATTEMPTED_STEPS_SENTINEL,
  TEST_RUNTIME_FAILED_STEPS_SENTINEL,
  TEST_RUNTIME_ERROR_SENTINEL,
  TEST_RUNTIME_MESSAGE_SENTINEL,
  TEST_RUNTIME_STACK_SENTINEL,
] as const

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown

interface RegisteredIpc {
  readonly handlers: Map<string, IpcHandler>
  readonly events: Array<Record<string, unknown>>
  readonly facade: {
    readonly getOverview: ReturnType<typeof vi.fn>
    readonly getEvents: ReturnType<typeof vi.fn>
    readonly getPhaseTests: ReturnType<typeof vi.fn>
  }
  readonly handleSimulator: ReturnType<typeof vi.fn>
  readonly handleRealtimeFailure: ReturnType<typeof vi.fn>
  readonly manualStart: ReturnType<typeof vi.fn>
  readonly manualStop: ReturnType<typeof vi.fn>
  readonly consoleSender: Record<string, unknown>
  readonly consoleFrame: Record<string, unknown>
  readonly mirrorSender: Record<string, unknown>
  readonly mirrorFrame: Record<string, unknown>
  readonly snapshot: Record<string, unknown>
  readonly importVisualAsset: ReturnType<typeof vi.fn>
  readonly finalizeVisualAsset: ReturnType<typeof vi.fn>
  readonly cancelVisualAsset: ReturnType<typeof vi.fn>
}

interface HarnessOptions {
  readonly wakeCalibration?: import('../../src/main/ipc').RegisterIpcHandlersOptions['wakeCalibration']
  readonly noteSceneActivity?: (kind: 'started' | 'finished', runId: string) => void
  readonly cancelPendingVoicePreview?: () => boolean
  readonly saveAvatarModelLabel?: (request: import('../../src/shared/avatar-library').AvatarLibraryLabelRequest) => Promise<import('../../src/shared/avatar-profiles').AvatarModel>
  readonly listAvatarModels?: () => Promise<{ models: import('../../src/shared/avatar-profiles').AvatarModel[]; rejectedCount: number }>
  readonly draftSceneConfig?: Record<string, unknown>
  readonly getWakeInput?: () => import('../../src/shared/wake-input').WakeInputSnapshot
  readonly destroyed?: boolean
  readonly mismatchedTrackedId?: boolean
  readonly sceneConfig?: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function serialize(value: unknown): string {
  return JSON.stringify(value) ?? ''
}

function expectNoSensitiveOutput(value: unknown): void {
  const encoded = serialize(value)
  for (const sentinel of PRIVACY_SENTINELS) {
    expect(encoded).not.toContain(sentinel)
  }
}

function makeHarness(options: HarnessOptions = {}): RegisteredIpc {
  const handlers = new Map<string, IpcHandler>()
  const events: Array<Record<string, unknown>> = []
  const mirrorFrame: Record<string, unknown> = {}
  const consoleFrame: Record<string, unknown> = {}
  const mirrorSender: Record<string, unknown> = {
    id: 101,
    mainFrame: mirrorFrame,
    isDestroyed: () => false,
    send: vi.fn(),
  }
  const consoleSender: Record<string, unknown> = {
    id: 202,
    mainFrame: consoleFrame,
    isDestroyed: () => false,
    send: vi.fn(),
  }

  const snapshot: Record<string, unknown> = {
    lifecycle: 'dormant',
    appVersion: 'synthetic-app-version',
    buildCommit: 'synthetic-build-commit',
    configVersion: null,
    modules: {},
    identityStatus: 'unassigned',
    realtimeSessionId: null,
    sessionGeneration: 0,
    lastError: null,
    maintenance: null,
  }
  const overviewResponse = {
    ok: true,
    value: {
      lifecycle: 'dormant',
      appVersion: 'synthetic-app-version',
      buildCommit: 'synthetic-build-commit',
      configVersion: null,
      identityStatus: 'unassigned',
      realtimeSessionId: null,
      sessionGeneration: 0,
      uptimeSeconds: 0,
      developerMode: true,
      developerModeSource: 'packaging_default',
      modules: {},
      audioTcc: 'not_checked',
      cameraTcc: 'not_checked',
    },
  }
  const eventsResponse = {
    ok: true,
    value: {
      events: [{
        time: '2026-08-19T00:00:00.000Z',
        module: 'app',
        event: 'console_ready',
        status: 'success',
        source: 'runtime',
      }],
      nextBeforeSequence: null,
    },
  }
  const phase0Record = {
    phase: '0',
    demoId: 'P0-D1',
    build: 'synthetic-p0-build',
    time: '2026-08-23T00:00:00.000Z',
    result: 'passed',
    note: 'synthetic P0-D1 fixture',
  }
  const phase1Record = {
    phase: '1',
    demoId: 'P1-D1',
    build: 'synthetic-p1-build',
    time: '2026-08-23T00:00:00.000Z',
    result: 'not_executed',
    note: 'synthetic P1-D1 fixture',
  }
  const phase2Record = {
    phase: '2', demoId: 'P2-D1', build: 'synthetic-p2-build',
    time: '2026-08-27T00:00:00.000Z', result: 'not_executed', note: 'synthetic P2-D1 fixture',
  }
  const phase3Record = {
    phase: '3', demoId: 'P3-D1', build: 'synthetic-p3-build',
    time: '2026-08-28T00:00:00.000Z', result: 'not_executed', note: 'synthetic P3-D1 fixture',
  }
  const phase0Response = {
    ok: true,
    value: {
      phase: '0',
      source: 'reader',
      latest: phase0Record,
      records: [phase0Record],
    },
  }
  const phase1Response = {
    ok: true,
    value: {
      phase: '1',
      source: 'reader',
      latest: phase1Record,
      records: [phase1Record],
    },
  }
  const phase2Response = {
    ok: true,
    value: { phase: '2', source: 'reader', latest: phase2Record, records: [phase2Record] },
  }
  const phase3Response = {
    ok: true,
    value: { phase: '3', source: 'reader', latest: phase3Record, records: [phase3Record] },
  }
  const serviceObjects = {
    configService: { marker: TEST_SERVICE_SENTINEL },
    telemetry: { marker: TEST_SERVICE_SENTINEL },
    filesystem: { marker: TEST_SERVICE_SENTINEL },
    sqlite: { marker: TEST_SERVICE_SENTINEL },
    credential: { marker: TEST_SERVICE_SENTINEL },
    lifecycle: { marker: TEST_SERVICE_SENTINEL },
  }
  const getOverview = vi.fn(() => overviewResponse)
  const getEvents = vi.fn((request: unknown) => {
    if (isRecord(request) && Object.keys(request).some((key) => (
      !['limit', 'beforeSequence', 'module', 'status', 'source'].includes(key)
    ))) {
      return {
        ok: false,
        error: 'console_events_query_invalid',
        reason: 'cause=payload_schema_invalid',
      }
    }
    return eventsResponse
  })
  const getPhaseTests = vi.fn((phase?: unknown) => phase === '3'
    ? phase3Response
    : phase === '2'
      ? phase2Response
      : phase === '1'
        ? phase1Response
        : phase0Response)
  const facade = {
    ...serviceObjects,
    getOverview,
    getEvents,
    getPhaseTests,
    getConfig: async () => ({ ok: true, value: { active: options.sceneConfig, draft: options.draftSceneConfig } }),
  }
  const handleSimulator = vi.fn(async () => ({ op: 'success' as const }))
  const handleRealtimeFailure = vi.fn(() => undefined)
  const manualStart = vi.fn(async () => ({
    status: 'success' as const,
    reason: 'cause=manual_start_requested',
  }))
  const manualStop = vi.fn(async () => ({
    status: 'degraded' as const,
    reason: 'cause=manual_stop_requested',
  }))
  const importVisualAsset = vi.fn(async () => ({
    token: '0123456789abcdef01234567',
    assetId: 'visual-0123456789abcdef01234567',
    name: 'Synthetic visual',
    kind: 'video',
    mimeType: 'video/webm',
    byteLength: 4096,
    sha256: 'a'.repeat(64),
  }))
  const finalizeVisualAsset = vi.fn(async () => ({
    id: 'visual-0123456789abcdef01234567',
    name: 'Synthetic visual',
    kind: 'video',
    fileName: 'visual-0123456789abcdef01234567.webm',
    mimeType: 'video/webm',
    byteLength: 4096,
    sha256: 'a'.repeat(64),
    width: 1920,
    height: 1080,
    orientation: 'landscape',
    durationMs: 5000,
    audioTrack: 'unknown',
    windowsDecode: 'passed',
  }))
  const cancelVisualAsset = vi.fn(async () => undefined)
  const runtime = {
    noteSceneActivity: options.noteSceneActivity,
    snapshot: () => snapshot,
    handleSimulator,
    handleRealtimeFailure,
    manualStart,
    manualStop,
    ...(options.sceneConfig === undefined
      ? {}
      : { getPublishedSceneConfigForRuntime: async () => options.sceneConfig }),
    console: facade,
    ...serviceObjects,
  }
  const windows = {
    mirror: { webContents: mirrorSender, webContentsId: 101 },
    console: {
      webContents: consoleSender,
      webContentsId: options.mismatchedTrackedId ? 999 : 202,
      isDestroyed: () => options.destroyed === true,
    },
  }

  registerIpcHandlers({
    wakeCalibration: options.wakeCalibration,
    voicePreview: options.cancelPendingVoicePreview ? { cancelPending: options.cancelPendingVoicePreview } : undefined,
    saveAvatarModelLabel: options.saveAvatarModelLabel,
    listAvatarModels: options.listAvatarModels,
    getWakeInput: options.getWakeInput,
    ipcMain: {
      handle(channel: string, handler: IpcHandler): void {
        handlers.set(channel, handler)
      },
      on(channel: string, handler: IpcHandler): void {
        handlers.set(channel, handler)
      },
    },
    runtime,
    console: facade,
    windows,
    telemetry: {
      emit(event: unknown): void {
        if (isRecord(event)) events.push({ ...event })
      },
    },
    importVisualAsset,
    finalizeVisualAsset,
    cancelVisualAsset,
  } as never)

  return {
    handlers,
    events,
    facade,
    handleSimulator,
    handleRealtimeFailure,
    manualStart,
    manualStop,
    consoleSender,
    consoleFrame,
    mirrorSender,
    mirrorFrame,
    snapshot,
    importVisualAsset,
    finalizeVisualAsset,
    cancelVisualAsset,
  }
}

function getHandler(registered: RegisteredIpc, channel: string): IpcHandler {
  const handler = registered.handlers.get(channel)
  expect(handler).toBeDefined()
  return handler as IpcHandler
}

function authorizedEvent(registered: RegisteredIpc): Record<string, unknown> {
  return {
    sender: registered.consoleSender,
    senderFrame: registered.consoleFrame,
  }
}

function authorizedMirrorEvent(registered: RegisteredIpc): Record<string, unknown> {
  return {
    sender: registered.mirrorSender,
    senderFrame: registered.mirrorFrame,
  }
}

describe('Phase 0 Task 9 Gate 9A.1 Console IPC RED contract', () => {
  it('authorizes and validates live wake calibration without accepting arbitrary payload data', async () => {
    const wakeCalibration = vi.fn(async () => ({ status: 'stopped' as const, sessionId: null, settings: null,
      input: null, detections: 0, lastDetectionAgeMs: null, reason: null }))
    const h = makeHarness({ wakeCalibration })
    const handler = h.handlers.get('console:wake-calibration')!
    const request = { type: 'start', settings: { avatarId: 'ren', phrase: '魔鏡阿魔鏡', threshold: 0.3, score: 1, numTrailingBlanks: 1 } }
    expect(await handler(authorizedEvent(h), request)).toMatchObject({ ok: true })
    expect(wakeCalibration).toHaveBeenCalledOnce()
    expect(await handler({}, request)).toMatchObject({ ok: false, reason: 'cause=sender_rejected' })
    expect(await handler(authorizedEvent(h), { ...request, audio: TEST_AUDIO_SENTINEL })).toMatchObject({ ok: false, reason: 'cause=payload_schema_invalid' })
    expect(await handler(authorizedEvent(h), { ...request, settings: { ...request.settings, threshold: -1 } })).toMatchObject({ ok: false })
    expect(wakeCalibration).toHaveBeenCalledOnce()
  })
  it('cancels pending voice acquisition only for an empty request from Console', async () => {
    const cancel = vi.fn(() => true)
    const h = makeHarness({ cancelPendingVoicePreview: cancel })
    const handler = getHandler(h, 'console:voice-preview-cancel-pending')
    expect(await handler(authorizedMirrorEvent(h))).toBe(false)
    expect(await handler(authorizedEvent(h), 'extra')).toBe(false)
    expect(cancel).not.toHaveBeenCalled()
    expect(await handler(authorizedEvent(h))).toBe(true)
    expect(cancel).toHaveBeenCalledOnce()
  })
  it('saves bounded library labels only from Console and redacts failures', async () => {
    const save = vi.fn(async () => ({ id: 'model-test', name: 'Raven · v10', manifestFileName: 'raven.model3.json', files: [] }))
    const h = makeHarness({ saveAvatarModelLabel: save })
    const handler = h.handlers.get('console:save-avatar-model-label')!
    const request = { id: 'model-test', name: 'Raven', version: 'v10' }
    expect(await handler(authorizedMirrorEvent(h), request)).toMatchObject({ ok: false, reason: 'cause=sender_rejected' })
    expect(await handler(authorizedEvent(h), { ...request, path: 'outside' })).toMatchObject({ ok: false, reason: 'cause=payload_schema_invalid' })
    expect(await handler(authorizedEvent(h), request, 'extra')).toMatchObject({ ok: false })
    expect(save).not.toHaveBeenCalled()
    expect(await handler(authorizedEvent(h), request)).toMatchObject({ ok: true, value: { name: 'Raven · v10' } })
    const broken = makeHarness({ saveAvatarModelLabel: async () => { throw new Error(TEST_PRIVATE_MEMORY_SENTINEL) } })
    const failed = await broken.handlers.get('console:save-avatar-model-label')!(authorizedEvent(broken), request)
    expect(failed).toMatchObject({ ok: false, reason: 'cause=runtime_action_failed' })
    expect(JSON.stringify(failed)).not.toContain(TEST_PRIVATE_MEMORY_SENTINEL)
  })
  it('lists rig metadata only for the Console with no caller-supplied path', async () => {
    const list = vi.fn(async () => ({ models: [], rejectedCount: 1 }))
    const registered = makeHarness({ listAvatarModels: list })
    const handler = registered.handlers.get('console:list-avatar-models')!
    expect(await handler(authorizedEvent(registered))).toEqual({ ok: true, value: { models: [], rejectedCount: 1 } })
    expect(await handler(authorizedMirrorEvent(registered))).toMatchObject({ ok: false, reason: 'cause=sender_rejected' })
    expect(await handler(authorizedEvent(registered), { path: '../' })).toMatchObject({ ok: false, reason: 'cause=payload_schema_invalid' })
    expect(list).toHaveBeenCalledTimes(1)
  })
  it('reports a library failure without returning raw filesystem errors', async () => {
    const registered = makeHarness({ listAvatarModels: async () => { throw new Error(TEST_PRIVATE_MEMORY_SENTINEL) } })
    const response = await registered.handlers.get('console:list-avatar-models')!(authorizedEvent(registered))
    expect(response).toMatchObject({ ok: false, reason: 'cause=runtime_action_failed' })
    expectNoSensitiveOutput(response)
    expectNoSensitiveOutput(registered.events)
  })
  it('registers the 9A Console channels while preserving Task 8 snapshot, simulate, ready, and Mirror contracts', async () => {
    const registered = makeHarness()

    expect(CONSOLE_IPC_CHANNELS).toEqual(expect.objectContaining({
      getSnapshot: 'console:get-snapshot',
      snapshot: 'console:snapshot',
      simulate: 'console:simulate',
      interrupt: 'console:interrupt',
      overview: 'console:get-overview',
      events: 'console:get-events',
      ready: 'boot:renderer-ready',
    }))
    expect(MIRROR_IPC_CHANNELS).toEqual({
      openLiveSession: 'mirror:open-live-session',
      mediaSkill: 'mirror:media-skill',
      findMedia: 'mirror:find-media',
      searchYoutube: 'mirror:search-youtube',
      setDeveloperMode: 'mirror:set-developer-mode',
      readDeveloperFrame: 'mirror:read-developer-frame',
      getSnapshot: 'mirror:get-snapshot',
      snapshot: 'mirror:snapshot',
      requestRealtimeClientSecret: 'mirror:request-realtime-client-secret',
      interrupt: 'mirror:interrupt',
      realtimeRuntimeCommand: 'mirror:realtime-runtime-command',
      reportRealtimeRuntimeOutcome: MIRROR_RUNTIME_OUTCOME_CHANNEL,
      reportRealtimeFailure: MIRROR_REALTIME_FAILURE_CHANNEL,
      reportRealtimeMetadata: 'mirror:report-realtime-metadata',
      sleepRequest: 'mirror:sleep-request',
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
    expect(registered.handlers.has('console:get-overview')).toBe(true)
    expect(registered.handlers.has('console:get-events')).toBe(true)
    expect(registered.handlers.has('mirror:report-scene-action')).toBe(true)

    const event = authorizedEvent(registered)
    const overview = await getHandler(registered, 'console:get-overview')(event)
    const events = await getHandler(registered, 'console:get-events')(event, { limit: 2 })
    const snapshot = await getHandler(registered, CONSOLE_IPC_CHANNELS.getSnapshot)(event)
    const simulation = await getHandler(registered, CONSOLE_IPC_CHANNELS.simulate)(event, { type: 'wake' })

    expect(overview).toEqual(registered.facade.getOverview.mock.results[0]?.value)
    expect(events).toEqual(registered.facade.getEvents.mock.results[0]?.value)
    expect(snapshot).toEqual(projectAppSnapshot(registered.snapshot))
    expect(simulation).toEqual({ op: 'success' })
    expect(registered.handleSimulator).toHaveBeenCalledWith({ type: 'wake' })
    expectNoSensitiveOutput({ overview, events, snapshot, simulation })
    expect(serialize({ overview, events, snapshot, simulation })).not.toContain('ConfigService')
    expect(serialize({ overview, events, snapshot, simulation })).not.toContain(TEST_SERVICE_SENTINEL)
  })

  it('routes typed lifecycle controls through Main manual paths and returns metadata-only action outcomes', async () => {
    const registered = makeHarness()
    const event = authorizedEvent(registered)

    expect(CONSOLE_IPC_CHANNELS).toEqual(expect.objectContaining({
      startConversation: 'console:start-conversation',
      disconnect: 'console:disconnect',
    }))

    const start = await getHandler(registered, 'console:start-conversation')(event)
    const disconnect = await getHandler(registered, 'console:disconnect')(event)
    const invalidStart = await getHandler(registered, 'console:start-conversation')(event, {
      unexpected: TEST_PRIVATE_MEMORY_SENTINEL,
    })

    expect(start).toEqual({
      ok: true,
      value: {
        action: 'start_conversation',
        status: 'success',
        reason: 'cause=manual_start_requested',
      },
    })
    expect(disconnect).toEqual({
      ok: true,
      value: {
        action: 'disconnect',
        status: 'degraded',
        reason: 'cause=manual_stop_requested',
      },
    })
    expect(invalidStart).toEqual({
      ok: false,
      error: 'console_request_invalid',
      reason: 'cause=payload_schema_invalid',
    })
    expect(registered.manualStart).toHaveBeenCalledTimes(1)
    expect(registered.manualStop).toHaveBeenCalledTimes(1)
    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'console_lifecycle_action',
        status: 'success',
        reason: expect.stringContaining('start_conversation'),
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'console_lifecycle_action',
        status: 'degraded',
        reason: expect.stringContaining('disconnect'),
        source: 'runtime',
      }),
    ]))
    expectNoSensitiveOutput({ start, disconnect, invalidStart, events: registered.events })
  })

  it('stores bounded avatar metrics and dispatches typed Console controls only to Mirror', async () => {
    const registered = makeHarness()
    const avatar = {
      status: 'ready',
      reason: 'cubism_avatar_ready',
      state: 'Dormant',
      fps: 60,
      waveform: 0.25,
      mouthOpen: 0.4,
      audioUnderruns: 0,
      voiceGain: 1,
      musicGain: 0.22,
    } as const

    getHandler(registered, MIRROR_IPC_CHANNELS.reportAvatarRuntime)(
      authorizedMirrorEvent(registered),
      avatar,
    )
    const read = await getHandler(registered, CONSOLE_IPC_CHANNELS.avatarRuntime)(
      authorizedEvent(registered),
    )
    const controlled = await getHandler(registered, CONSOLE_IPC_CHANNELS.avatarControl)(
      authorizedEvent(registered),
      { type: 'state', state: 'Speaking' },
    )

    expect(read).toEqual({ ok: true, value: avatar })
    expect(controlled).toEqual({ ok: true, value: avatar })
    expect(registered.mirrorSender.send).toHaveBeenCalledWith(
      MIRROR_IPC_CHANNELS.avatarControl,
      { type: 'state', state: 'Speaking' },
    )

    const injectedFailure = await getHandler(registered, CONSOLE_IPC_CHANNELS.avatarControl)(
      authorizedEvent(registered),
      { type: 'asset_failure', action: 'inject' },
    )
    expect(injectedFailure).toEqual({ ok: true, value: avatar })
    expect(registered.mirrorSender.send).toHaveBeenCalledWith(
      MIRROR_IPC_CHANNELS.avatarControl,
      { type: 'asset_failure', action: 'inject' },
    )

    const invalid = await getHandler(registered, CONSOLE_IPC_CHANNELS.avatarControl)(
      authorizedEvent(registered),
      { type: 'voice_gain', value: 2 },
    )
    expect(invalid).toEqual({
      ok: false,
      error: 'console_request_invalid',
      reason: 'cause=payload_schema_invalid',
    })
  })

  it('keeps developer and simulation avatar controls Mac-local for the tailnet Console', async () => {
    const registered = makeHarness()
    const handler = getHandler(registered, CONSOLE_IPC_CHANNELS.avatarControl)
    const web = createWebConsoleRegistry({ handle: () => undefined, on: () => undefined })
    web.registrar.handle(CONSOLE_IPC_CHANNELS.avatarControl, handler)
    const developerOnly = [
      { type: 'asset_failure', action: 'inject' },
      { type: 'state', state: 'Speaking' },
      { type: 'scene_dialogue', text: TEST_TRANSCRIPT_SENTINEL },
      { type: 'recorded_audio', action: 'play' },
      { type: 'voice_gain', value: 0.5 },
    ]

    for (const command of developerOnly) {
      expect(await web.invoke('controlAvatar', [command]), command.type)
        .toEqual({ ok: false, error: 'console_request_rejected', reason: 'cause=mac_local_only' })
    }
    expect(registered.mirrorSender.send).not.toHaveBeenCalled()
    expect(registered.events).toEqual(expect.arrayContaining([expect.objectContaining({
      event: 'console_remote_action_rejected', status: 'failed', reason: 'mac_local_only;command=scene_dialogue' })]))

    expect(await web.invoke('controlAvatar', [{ type: 'stop_avatar_test' }])).toMatchObject({ ok: true })
    expect(registered.mirrorSender.send).toHaveBeenCalledWith(MIRROR_IPC_CHANNELS.avatarControl, { type: 'stop_avatar_test' })
    expect(await handler(authorizedEvent(registered), { type: 'asset_failure', action: 'inject' })).toMatchObject({ ok: true })
    expect(registered.mirrorSender.send).toHaveBeenCalledWith(MIRROR_IPC_CHANNELS.avatarControl, { type: 'asset_failure', action: 'inject' })
    expectNoSensitiveOutput(registered.events)
  })

  it('exposes wake input to Console only without accepting renderer-forged health', async () => {
    const input = { state: 'stalled', blocks: 0, peak: 0, rms: 0, lastBlockAgeMs: null, detections: 0 } as const
    const registered = makeHarness({ getWakeInput: () => input })
    const read = getHandler(registered, CONSOLE_IPC_CHANNELS.avatarRuntime)
    expect(await read(authorizedEvent(registered))).toMatchObject({ ok: true, value: { wakeInput: input } })
    expect(await read(authorizedMirrorEvent(registered))).toMatchObject({ ok: false })
    getHandler(registered, MIRROR_IPC_CHANNELS.reportAvatarRuntime)(authorizedMirrorEvent(registered), { wakeInput: { ...input, state: 'signal' } })
    expect(await read(authorizedEvent(registered))).toMatchObject({ ok: true, value: { wakeInput: input } })
    expect(JSON.stringify(registered.events)).not.toContain('lastBlockAgeMs')
    expectNoSensitiveOutput(registered.events)
  })

  it('bounds invalid avatar-report floods while valid reports continue to arrive', async () => {
    vi.useFakeTimers()
    try {
      const registered = makeHarness(), report = getHandler(registered, MIRROR_IPC_CHANNELS.reportAvatarRuntime)
      for (let i = 0; i < 60; i++) report(authorizedMirrorEvent(registered), { reason: 'Bad:Reason' })
      expect(registered.events.filter(event => event.event === 'ipc_payload_invalid')).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1000)
      expect(registered.events.filter(event => event.event === 'ipc_payload_invalid')).toHaveLength(2)
      expect(registered.events.at(-1)?.reason).toBe('payload_schema_invalid;repeated_count=59')
      report(authorizedMirrorEvent(registered), { status: 'ready', reason: 'cubism_avatar_ready', state: 'Dormant',
        fps: 0, waveform: 0, mouthOpen: 0, audioUnderruns: 0, voiceGain: 1, musicGain: 1 })
      expect(await getHandler(registered, CONSOLE_IPC_CHANNELS.avatarRuntime)(authorizedEvent(registered)))
        .toMatchObject({ ok: true, value: { status: 'ready' } })
    } finally { vi.useRealTimers() }
  })
  it('retains unchanged device inventory when a metric-only snapshot omits it', async () => {
    const registered = makeHarness(), report = getHandler(registered, MIRROR_IPC_CHANNELS.reportAvatarRuntime)
    const audioDevices = { preferences: { inputId: '', inputLabel: '', outputId: '' }, reason: 'audio_devices_ready',
      devices: [{ deviceId: 'synthetic-output', kind: 'audiooutput', label: 'Synthetic output' }] }
    const metrics = { status: 'ready', reason: 'cubism_avatar_ready', state: 'Dormant', fps: 0,
      waveform: 0, mouthOpen: 0, audioUnderruns: 0, voiceGain: 1, musicGain: 1 }
    report(authorizedMirrorEvent(registered), { ...metrics, audioDevices })
    report(authorizedMirrorEvent(registered), { ...metrics, fps: 30 })
    expect(await getHandler(registered, CONSOLE_IPC_CHANNELS.avatarRuntime)(authorizedEvent(registered)))
      .toMatchObject({ ok: true, value: { fps: 30, audioDevices: { devices: audioDevices.devices } } })
  })

  it('tests an unpublished draft step and keeps its feedback on the preview runtime', async () => {
    const active = { configVersion: 1, wake: {}, visualAssets: [], musicAssets: [], scenes: [], spells: [], sceneActions: [], adapters: { lighting: 'mock', fog: 'mock', music: 'mock' } }
    const draft = { ...active, sceneActions: [{ id: 'v', name: 'Draft video', enabled: true, kind: 'visual', assetId: 'asset', fit: 'cover', playback: 'once', audio: 'muted', gain: 0 }],
      scenes: [{ id: 'draft-scene', name: 'Draft', enabled: true, stages: [{ id: 'step', name: 'Step', actionIds: ['v'], endCondition: { kind: 'video_complete', visualActionId: 'v' } }] }] }
    const sceneActivity = vi.fn()
    const registered = makeHarness({ sceneConfig: active, draftSceneConfig: draft, noteSceneActivity: sceneActivity })
    const result = await getHandler(registered, CONSOLE_IPC_CHANNELS.runScene)(authorizedEvent(registered), 'draft-scene', { stageId: 'step' }, 'draft')
    expect(result).toMatchObject({ ok: true, value: { status: 'accepted' } })
    await vi.waitFor(() => expect(registered.mirrorSender.send).toHaveBeenCalledWith(MIRROR_IPC_CHANNELS.avatarControl,
      expect.objectContaining({ type: 'scene_visual', assetId: 'asset', preview: true })))
    const runId = (result as { value: { runId: string } }).value.runId
    expect(sceneActivity).toHaveBeenCalledWith('started', runId)
    // Catalog reads and renderer feedback must not replace the draft runtime.
    await getHandler(registered, MIRROR_IPC_CHANNELS.getSceneCatalog)(authorizedMirrorEvent(registered))
    getHandler(registered, MIRROR_IPC_CHANNELS.reportSceneVisual)(authorizedMirrorEvent(registered), {
      runId, sceneId: 'draft-scene', stageId: 'step', actionId: 'v', type: 'playing', durationMs: 3000,
    })
    getHandler(registered, MIRROR_IPC_CHANNELS.reportSceneVisual)(authorizedMirrorEvent(registered), {
      runId, sceneId: 'draft-scene', stageId: 'step', actionId: 'v', type: 'ended',
    })
    await vi.waitFor(() => expect(registered.mirrorSender.send).toHaveBeenCalledWith(MIRROR_IPC_CHANNELS.sceneStatus,
      expect.objectContaining({ type: 'finished', result: expect.objectContaining({ runId, status: 'completed' }) })))
    draft.sceneActions[0]!.assetId = 'edited-asset'
    expect(sceneActivity).toHaveBeenCalledWith('finished', runId)
    const next = await getHandler(registered, CONSOLE_IPC_CHANNELS.runScene)(authorizedEvent(registered), 'draft-scene', null, 'draft')
    expect((next as { value: { runId: string } }).value.runId).not.toBe(runId)
    await vi.waitFor(() => expect(registered.mirrorSender.send).toHaveBeenCalledWith(MIRROR_IPC_CHANNELS.avatarControl,
      expect.objectContaining({ assetId: 'edited-asset', preview: true })))
    await getHandler(registered, CONSOLE_IPC_CHANNELS.stopScenes)(authorizedEvent(registered))
    expect(active.scenes).toEqual([])
    expect(registered.events.some(e => e.event === 'config_published')).toBe(false)
  })

  it('rejects draft tests for a different loaded avatar and unauthorized senders', async () => {
    const active = { configVersion: 1, avatarCatalog: { activeAvatarId: 'a', locks: [] }, sceneActions: [] }
    const registered = makeHarness({ sceneConfig: active, draftSceneConfig: { ...active, avatarCatalog: { activeAvatarId: 'b', locks: [] } } })
    const run = getHandler(registered, CONSOLE_IPC_CHANNELS.runScene)
    expect(await run(authorizedEvent(registered), 'scene', null, 'draft')).toMatchObject({ ok: false })
    expect(await run(authorizedMirrorEvent(registered), 'scene', null, 'draft')).toMatchObject({ ok: false })
    expect(await run(authorizedEvent(registered), 'scene', null, 'untrusted')).toMatchObject({ ok: false })
    expect(registered.mirrorSender.send).not.toHaveBeenCalled()
  })

  it('stops a scene even when Stop All arrives while its configuration is loading', async () => {
    const config = { configVersion: 1, wake: {}, visualAssets: [], musicAssets: [], spells: [],
      adapters: { lighting: 'mock', fog: 'mock', music: 'mock' },
      sceneActions: [{ id: 'v', name: 'Visual', enabled: true, kind: 'visual', assetId: 'asset', fit: 'cover', playback: 'loop', audio: 'muted', gain: 0 }],
      scenes: [{ id: 's', name: 'Scene', enabled: true, stages: [{ id: 'step', name: 'Step', actionIds: ['v'], endCondition: { kind: 'duration', durationMs: 10000 } }] }],
    }
    const h = makeHarness({ sceneConfig: config, draftSceneConfig: config })
    const start = getHandler(h, CONSOLE_IPC_CHANNELS.runScene)(authorizedEvent(h), 's', null, 'draft')
    const stop = getHandler(h, CONSOLE_IPC_CHANNELS.stopScenes)(authorizedEvent(h))
    expect(await start).toMatchObject({ ok: false, reason: 'cause=scene_test_aborted' })
    expect(await stop).toMatchObject({ ok: true, value: { status: 'stopped' } })
    expect(h.mirrorSender.send).not.toHaveBeenCalledWith(MIRROR_IPC_CHANNELS.avatarControl,
      expect.objectContaining({ type: 'scene_visual', action: 'start' }))
    expect(await getHandler(h, CONSOLE_IPC_CHANNELS.runScene)(authorizedEvent(h), 's', null, 'draft'))
      .toMatchObject({ ok: true, value: { status: 'accepted' } })
    await getHandler(h, CONSOLE_IPC_CHANNELS.stopScenes)(authorizedEvent(h))
  })

  it('returns an immediate Scene start and publishes correlated completion as an event', async () => {
    const registered = makeHarness({
      sceneConfig: {
        configVersion: 7,
        visualAssets: [],
        musicAssets: [],
        sceneActions: [
          { id: 'dialogue-opening', name: 'Opening', enabled: true, kind: 'avatar_dialogue', text: 'The mirror awakens now.' },
          { id: 'light-on', name: 'Light on', enabled: true, kind: 'lighting', command: 'on', presetId: 'qa-blue' },
        ],
        spells: [{
          id: 'spell-opening', name: 'Opening spell', phrase: 'Mirror begin',
          sceneId: 'scene-opening', enabled: true, cooldownMs: 0,
        }],
        scenes: [{
          id: 'scene-opening', name: 'Opening scene', enabled: true,
          stages: [{
            id: 'stage-opening', name: 'Opening stage', endCondition: { kind: 'duration', durationMs: 50 },
            actionIds: ['dialogue-opening', 'light-on'],
          }],
        }],
        adapters: { lighting: 'mock', fog: 'mock', music: 'mock' },
      },
    })

    const result = await getHandler(registered, MIRROR_IPC_CHANNELS.triggerScene)(
      authorizedMirrorEvent(registered),
      { spellId: 'spell-opening', turnId: 'turn-opening' },
    ) as Record<string, unknown>

    expect(result).toEqual({
      runId: 'scene-run-1',
      sceneId: 'scene-opening',
      status: 'accepted',
    })

    await vi.waitFor(() => {
      expect(registered.mirrorSender.send).toHaveBeenCalledWith(
        MIRROR_IPC_CHANNELS.avatarControl,
        expect.objectContaining({
          type: 'scene_dialogue',
          text: 'The mirror awakens now.',
          context: {
            runId: 'scene-run-1',
            sceneId: 'scene-opening',
            stageId: 'stage-opening',
            actionId: 'dialogue-opening',
          },
        }),
      )
    })

    getHandler(registered, MIRROR_IPC_CHANNELS.reportSceneAction)(
      authorizedMirrorEvent(registered),
      {
        runId: 'scene-run-1',
        sceneId: 'scene-opening',
        stageId: 'stage-opening',
        actionId: 'dialogue-opening',
        status: 'failed',
        errorCode: 'no_active_realtime_session',
      },
    )

    await vi.waitFor(() => {
      expect(registered.consoleSender.send).toHaveBeenCalledWith(
        CONSOLE_IPC_CHANNELS.sceneStatus,
        expect.objectContaining({
          type: 'finished',
          result: expect.objectContaining({
            sceneId: 'scene-opening',
            status: 'partial_failure',
            actions: expect.arrayContaining([
              expect.objectContaining({
                actionId: 'dialogue-opening',
                status: 'failed',
                errorCode: 'no_active_realtime_session',
              }),
              expect.objectContaining({ actionId: 'light-on', status: 'acknowledged' }),
            ]),
          }),
        }),
      )
    })
    expectNoSensitiveOutput({ result, events: registered.events })
  })

  it('routes exact visual observations and a lease-targeted stop through Main', async () => {
    const registered = makeHarness({
      sceneConfig: {
        configVersion: 7,
        visualAssets: [{
          id: 'visual-opening', name: 'Opening', kind: 'video', fileName: 'visual-opening.webm',
          mimeType: 'video/webm', byteLength: 1000, sha256: 'a'.repeat(64),
          width: 1920, height: 1080, orientation: 'landscape', durationMs: 5000,
          audioTrack: 'unknown', windowsDecode: 'passed',
        }],
        musicAssets: [],
        sceneActions: [{
          id: 'visual-action', name: 'Opening visual', enabled: true, kind: 'visual',
          assetId: 'visual-opening', fit: 'cover', playback: 'once', audio: 'muted', gain: 0,
        }],
        spells: [{
          id: 'spell-visual', name: 'Visual spell', phrase: 'Show opening',
          sceneId: 'scene-visual', enabled: true, cooldownMs: 0,
        }],
        scenes: [{
          id: 'scene-visual', name: 'Visual scene', enabled: true,
          stages: [{
            id: 'stage-visual', name: 'Visual stage',
            endCondition: { kind: 'duration', durationMs: 1000 },
            actionIds: ['visual-action'],
          }],
        }],
        adapters: { lighting: 'mock', fog: 'mock', music: 'mock' },
      },
    })
    const mirrorEvent = authorizedMirrorEvent(registered)
    const start = await getHandler(registered, MIRROR_IPC_CHANNELS.triggerScene)(
      mirrorEvent,
      { spellId: 'spell-visual', turnId: 'turn-visual' },
    ) as { runId: string; status: string }
    expect(start).toMatchObject({ runId: 'scene-run-1', status: 'accepted' })
    expect(registered.mirrorSender.send).toHaveBeenCalledWith(
      MIRROR_IPC_CHANNELS.avatarControl,
      expect.objectContaining({ type: 'scene_visual', action: 'start', assetId: 'visual-opening' }),
    )

    getHandler(registered, MIRROR_IPC_CHANNELS.reportSceneVisual)(mirrorEvent, {
      runId: start.runId,
      sceneId: 'scene-visual',
      stageId: 'stage-visual',
      actionId: 'visual-action',
      type: 'playing',
      durationMs: 5000,
    })
    getHandler(registered, MIRROR_IPC_CHANNELS.reportSceneVisual)(mirrorEvent, {
      runId: start.runId,
      sceneId: 'scene-visual',
      stageId: 'stage-visual',
      actionId: 'visual-action',
      type: 'progress',
      currentTimeMs: 100,
      url: 'file:///private/path',
    })
    expect(registered.events).toContainEqual(expect.objectContaining({
      event: 'ipc_payload_invalid', reason: 'payload_schema_invalid',
    }))

    const stopped = await getHandler(registered, MIRROR_IPC_CHANNELS.stopScene)(
      mirrorEvent,
      { runId: start.runId, turnId: 'turn-stop' },
    )
    expect(stopped).toBe('stopped')
    expect(await getHandler(registered, MIRROR_IPC_CHANNELS.stopScene)(
      mirrorEvent,
      { runId: start.runId, turnId: 'turn-stale' },
    )).toBe('stale')
    expect(registered.mirrorSender.send).toHaveBeenCalledWith(
      MIRROR_IPC_CHANNELS.avatarControl,
      { type: 'scene_visual', action: 'stop', runId: start.runId, sceneId: 'scene-visual' },
    )
    expect(registered.consoleSender.send).toHaveBeenCalledWith(
      CONSOLE_IPC_CHANNELS.sceneStatus,
      expect.objectContaining({ type: 'finished', result: expect.objectContaining({ status: 'stopped' }) }),
    )
  })

  it('keeps visual import/finalize/cancel Console-only and path-free', async () => {
    const registered = makeHarness()
    const candidate = await getHandler(registered, CONSOLE_IPC_CHANNELS.uploadVisual)(
      authorizedEvent(registered),
    )
    expect(candidate).toMatchObject({ ok: true, value: { token: '0123456789abcdef01234567' } })
    expect(JSON.stringify(candidate)).not.toMatch(/[A-Z]:\\/i)

    const finalized = await getHandler(registered, CONSOLE_IPC_CHANNELS.finalizeVisual)(
      authorizedEvent(registered),
      {
        token: '0123456789abcdef01234567',
        probe: { width: 1920, height: 1080, durationMs: 5000, audioTrack: 'unknown' },
      },
    )
    expect(finalized).toMatchObject({ ok: true, value: { windowsDecode: 'passed' } })

    const cancelled = await getHandler(registered, CONSOLE_IPC_CHANNELS.cancelVisual)(
      authorizedEvent(registered),
      { token: '0123456789abcdef01234567' },
    )
    expect(cancelled).toEqual({ ok: true, value: { status: 'cancelled' } })

    const rejectedExtraPath = await getHandler(registered, CONSOLE_IPC_CHANNELS.finalizeVisual)(
      authorizedEvent(registered),
      {
        token: '0123456789abcdef01234567',
        probe: { width: 1920, height: 1080, durationMs: 5000, audioTrack: 'unknown' },
        sourcePath: 'C:\\private\\operator-video.webm',
      },
    )
    expect(rejectedExtraPath).toEqual({
      ok: false,
      error: 'console_request_invalid',
      reason: 'cause=payload_schema_invalid',
    })
    expect(registered.finalizeVisualAsset).toHaveBeenCalledTimes(1)

    const rejectedMirror = await getHandler(registered, CONSOLE_IPC_CHANNELS.uploadVisual)(
      authorizedMirrorEvent(registered),
    )
    expect(rejectedMirror).toMatchObject({ ok: false, error: 'console_request_rejected' })
    expect(registered.importVisualAsset).toHaveBeenCalledTimes(1)
  })

  it('preserves the real reason when disconnect is ignored outside an active session', async () => {
    const registered = makeHarness()
    registered.manualStop.mockResolvedValueOnce({
      status: 'ignored',
      reason: 'manual_stop_requires_active',
    })

    const disconnect = await getHandler(registered, 'console:disconnect')(authorizedEvent(registered))

    expect(disconnect).toEqual({
      ok: true,
      value: {
        action: 'disconnect',
        status: 'degraded',
        reason: 'manual_stop_requires_active',
      },
    })
  })

  it('dispatches an authorized zero-argument interrupt to the tracked Mirror without a payload', async () => {
    const registered = makeHarness()
    const interrupt = getHandler(registered, 'console:interrupt')

    const dispatched = await interrupt(authorizedEvent(registered))
    const unauthorized = await interrupt({
      sender: registered.mirrorSender,
      senderFrame: registered.mirrorFrame,
    })
    const invalid = await interrupt(authorizedEvent(registered), { unexpected: TEST_PRIVATE_MEMORY_SENTINEL })

    expect(dispatched).toEqual({
      ok: true,
      value: {
        action: 'interrupt',
        status: 'success',
        reason: 'cause=interrupt_dispatched',
      },
    })
    expect(unauthorized).toEqual({
      ok: false,
      error: 'console_request_rejected',
      reason: 'cause=sender_rejected',
    })
    expect(invalid).toEqual({
      ok: false,
      error: 'console_request_invalid',
      reason: 'cause=payload_schema_invalid',
    })
    expect(registered.mirrorSender.send).toHaveBeenCalledTimes(1)
    expect(registered.mirrorSender.send).toHaveBeenCalledWith('mirror:interrupt')
    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'console_lifecycle_action',
        status: 'success',
        reason: 'action=interrupt;cause=interrupt_dispatched',
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'ipc_sender_rejected',
        reason: 'web_contents_mismatch',
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'ipc_payload_invalid',
        reason: 'payload_schema_invalid',
        source: 'runtime',
      }),
    ]))
    expectNoSensitiveOutput({ dispatched, unauthorized, invalid, events: registered.events })
  })

  it('requires the Console main frame and exact tracked webContents id for every 9A handler', async () => {
    const cases: readonly {
      name: string
      options?: HarnessOptions
      event: (registered: RegisteredIpc) => Record<string, unknown>
      metadataReason: string
    }[] = [
      {
        name: 'Mirror sender',
        event: (registered) => ({ sender: registered.mirrorSender, senderFrame: registered.mirrorFrame }),
        metadataReason: 'web_contents_mismatch',
      },
      {
        name: 'unknown sender',
        event: () => ({
          sender: { id: 303, mainFrame: {}, send: vi.fn() },
          senderFrame: {},
        }),
        metadataReason: 'unknown_sender',
      },
      {
        name: 'non-main frame',
        event: (registered) => ({ sender: registered.consoleSender, senderFrame: {} }),
        metadataReason: 'sender_frame_invalid',
      },
      {
        name: 'mismatched tracked id',
        options: { mismatchedTrackedId: true },
        event: authorizedEvent,
        metadataReason: 'web_contents_mismatch',
      },
      {
        name: 'destroyed Console window',
        options: { destroyed: true },
        event: authorizedEvent,
        metadataReason: 'window_destroyed',
      },
    ]

    for (const testCase of cases) {
      const registered = makeHarness(testCase.options)
      const event = testCase.event(registered)
      const overviewResult = await getHandler(registered, 'console:get-overview')(event)
      const eventsResult = await getHandler(registered, 'console:get-events')(event, { limit: 1 })
      const startResult = await getHandler(registered, 'console:start-conversation')(event)
      const disconnectResult = await getHandler(registered, 'console:disconnect')(event)

      expect(overviewResult, testCase.name).toEqual({
        ok: false,
        error: 'console_request_rejected',
        reason: 'cause=sender_rejected',
      })
      expect(eventsResult, testCase.name).toEqual({
        ok: false,
        error: 'console_request_rejected',
        reason: 'cause=sender_rejected',
      })
      expect(startResult, testCase.name).toEqual({
        ok: false,
        error: 'console_request_rejected',
        reason: 'cause=sender_rejected',
      })
      expect(disconnectResult, testCase.name).toEqual({
        ok: false,
        error: 'console_request_rejected',
        reason: 'cause=sender_rejected',
      })
      expect(registered.facade.getOverview, testCase.name).not.toHaveBeenCalled()
      expect(registered.facade.getEvents, testCase.name).not.toHaveBeenCalled()
      expect(registered.handleSimulator, testCase.name).not.toHaveBeenCalled()
      expect(registered.manualStart, testCase.name).not.toHaveBeenCalled()
      expect(registered.manualStop, testCase.name).not.toHaveBeenCalled()
      expect(registered.events, testCase.name).toEqual(expect.arrayContaining([
        expect.objectContaining({
          event: 'ipc_sender_rejected',
          reason: testCase.metadataReason,
          source: 'runtime',
        }),
      ]))
      expectNoSensitiveOutput({ overviewResult, eventsResult, startResult, disconnectResult, events: registered.events })
    }
  })

  it('rejects extra arguments and unknown query keys with stable metadata-only failures', async () => {
    const registered = makeHarness()
    const event = authorizedEvent(registered)
    const overview = getHandler(registered, 'console:get-overview')
    const events = getHandler(registered, 'console:get-events')

    const extraOverviewArgument = await overview(event, { unexpected: TEST_CONFIGURED_VALUE_SENTINEL })
    const extraEventsArguments = await events(
      event,
      { limit: 1 },
      TEST_PRIVATE_MEMORY_SENTINEL,
    )
    const unknownQueryKey = await events(event, {
      limit: 1,
      unexpected: TEST_CONFIGURED_VALUE_SENTINEL,
    })

    expect(extraOverviewArgument).toEqual({
      ok: false,
      error: 'console_request_invalid',
      reason: 'cause=payload_schema_invalid',
    })
    expect(extraEventsArguments).toEqual({
      ok: false,
      error: 'console_request_invalid',
      reason: 'cause=payload_schema_invalid',
    })
    expect(unknownQueryKey).toEqual({
      ok: false,
      error: 'console_events_query_invalid',
      reason: 'cause=payload_schema_invalid',
    })
    expect(registered.facade.getOverview).not.toHaveBeenCalled()
    expect(registered.facade.getEvents).toHaveBeenCalledTimes(1)
    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'ipc_payload_invalid',
        reason: 'payload_schema_invalid',
        source: 'runtime',
      }),
    ]))
    expectNoSensitiveOutput({ extraOverviewArgument, extraEventsArguments, unknownQueryKey, events: registered.events })
  })
})

describe('P1-U8-A2 read-only Console phase-selector transport RED contract', () => {
  it('preserves the no-argument Phase 0 call and forwards exact 0/1/2/3 selectors', async () => {
    const registered = makeHarness()
    const event = authorizedEvent(registered)
    const phaseTests = getHandler(registered, CONSOLE_IPC_CHANNELS.phaseTests)

    expect(CONSOLE_IPC_CHANNELS.phaseTests).toBe('console:get-phase-tests')
    const defaultPhase = await phaseTests(event)
    const selectedPhase0 = await phaseTests(event, '0')
    const selectedPhase1 = await phaseTests(event, '1')
    const selectedPhase2 = await phaseTests(event, '2')
    const selectedPhase3 = await phaseTests(event, '3')

    expect(defaultPhase).toEqual({
      ok: true,
      value: {
        phase: '0',
        source: 'reader',
        latest: {
          phase: '0',
          demoId: 'P0-D1',
          build: 'synthetic-p0-build',
          time: '2026-08-23T00:00:00.000Z',
          result: 'passed',
          note: 'synthetic P0-D1 fixture',
        },
        records: [{
          phase: '0',
          demoId: 'P0-D1',
          build: 'synthetic-p0-build',
          time: '2026-08-23T00:00:00.000Z',
          result: 'passed',
          note: 'synthetic P0-D1 fixture',
        }],
      },
    })
    expect(selectedPhase0).toEqual(defaultPhase)
    expect(selectedPhase1).toEqual({
      ok: true,
      value: {
        phase: '1',
        source: 'reader',
        latest: {
          phase: '1',
          demoId: 'P1-D1',
          build: 'synthetic-p1-build',
          time: '2026-08-23T00:00:00.000Z',
          result: 'not_executed',
          note: 'synthetic P1-D1 fixture',
        },
        records: [{
          phase: '1',
          demoId: 'P1-D1',
          build: 'synthetic-p1-build',
          time: '2026-08-23T00:00:00.000Z',
          result: 'not_executed',
          note: 'synthetic P1-D1 fixture',
        }],
      },
    })
    expect(selectedPhase2).toMatchObject({ ok: true, value: { phase: '2', latest: { demoId: 'P2-D1' } } })
    expect(selectedPhase3).toMatchObject({ ok: true, value: { phase: '3', latest: { demoId: 'P3-D1' } } })
    expect(registered.facade.getPhaseTests).toHaveBeenCalledTimes(5)
    expect(registered.facade.getPhaseTests.mock.calls).toEqual([[], ['0'], ['1'], ['2'], ['3']])
    expectNoSensitiveOutput({ defaultPhase, selectedPhase0, selectedPhase1, selectedPhase2, selectedPhase3 })
  })

  it('rejects invalid selectors and extra arguments with no phase facade invocation', async () => {
    const registered = makeHarness()
    const event = authorizedEvent(registered)
    const phaseTests = getHandler(registered, CONSOLE_IPC_CHANNELS.phaseTests)

    const invalidString = await phaseTests(event, '5')
    const invalidNumber = await phaseTests(event, 0)
    const extraArgument = await phaseTests(event, '0', TEST_CONFIGURED_VALUE_SENTINEL)

    for (const result of [invalidString, invalidNumber, extraArgument]) {
      expect(result).toEqual({
        ok: false,
        error: 'console_request_invalid',
        reason: 'cause=payload_schema_invalid',
      })
    }
    expect(registered.facade.getPhaseTests).not.toHaveBeenCalled()
    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'ipc_payload_invalid',
        reason: 'payload_schema_invalid',
        source: 'runtime',
      }),
    ]))
    expectNoSensitiveOutput({ invalidString, invalidNumber, extraArgument, events: registered.events })
  })

  it('rejects a non-Console sender through the stable sender path without invoking the phase facade', async () => {
    const registered = makeHarness()
    const phaseTests = getHandler(registered, CONSOLE_IPC_CHANNELS.phaseTests)

    const result = await phaseTests({
      sender: registered.mirrorSender,
      senderFrame: registered.mirrorFrame,
    })

    expect(result).toEqual({
      ok: false,
      error: 'console_request_rejected',
      reason: 'cause=sender_rejected',
    })
    expect(registered.facade.getPhaseTests).not.toHaveBeenCalled()
    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'ipc_sender_rejected',
        reason: 'web_contents_mismatch',
        source: 'runtime',
      }),
    ]))
    expectNoSensitiveOutput({ result, events: registered.events })
  })
})

describe('Mirror runtime outcome reporting', () => {
  type MirrorRuntimeOutcomeReport = Readonly<{
    status: 'success' | 'failed' | 'ignored' | 'degraded'
    operation: 'start' | 'stop' | 'dispose' | 'interrupt' | 'rollover'
    reason: string
  }>

  const validReports: readonly {
    readonly report: MirrorRuntimeOutcomeReport
    readonly expectedStatus: 'success' | 'failed' | 'info'
  }[] = [
    {
      report: { status: 'success', operation: 'start', reason: 'started' },
      expectedStatus: 'success',
    },
    {
      report: { status: 'failed', operation: 'start', reason: 'start_failed' },
      expectedStatus: 'failed',
    },
    {
      report: { status: 'ignored', operation: 'start', reason: 'already_active' },
      expectedStatus: 'info',
    },
    {
      report: { status: 'success', operation: 'stop', reason: 'stopped' },
      expectedStatus: 'success',
    },
    {
      report: { status: 'failed', operation: 'stop', reason: 'stop_failed' },
      expectedStatus: 'failed',
    },
    {
      report: { status: 'ignored', operation: 'stop', reason: 'not_active' },
      expectedStatus: 'info',
    },
    {
      report: { status: 'success', operation: 'dispose', reason: 'disposed' },
      expectedStatus: 'success',
    },
    {
      report: { status: 'failed', operation: 'dispose', reason: 'dispose_failed' },
      expectedStatus: 'failed',
    },
    {
      report: { status: 'ignored', operation: 'dispose', reason: 'already_disposed' },
      expectedStatus: 'info',
    },
    {
      report: { status: 'success', operation: 'interrupt', reason: 'interrupted' },
      expectedStatus: 'success',
    },
    {
      report: { status: 'failed', operation: 'interrupt', reason: 'interrupt_failed' },
      expectedStatus: 'failed',
    },
    {
      report: { status: 'ignored', operation: 'interrupt', reason: 'not_active' },
      expectedStatus: 'info',
    },
    {
      report: { status: 'success', operation: 'rollover', reason: 'rolled_over' },
      expectedStatus: 'success',
    },
    {
      report: {
        status: 'degraded',
        operation: 'rollover',
        reason: 'rolled_over_with_fallback',
      },
      expectedStatus: 'info',
    },
    {
      report: { status: 'ignored', operation: 'rollover', reason: 'stale_generation' },
      expectedStatus: 'info',
    },
  ]

  it('registers a dedicated Mirror-to-Main channel and maps the closed DTO to metadata-only telemetry', async () => {
    const registered = makeHarness()
    const report = getHandler(registered, MIRROR_RUNTIME_OUTCOME_CHANNEL)

    expect(MIRROR_IPC_CHANNELS).toEqual(expect.objectContaining({
      reportRealtimeRuntimeOutcome: MIRROR_RUNTIME_OUTCOME_CHANNEL,
    }))

    for (const { report: payload } of validReports) {
      await report(authorizedMirrorEvent(registered), payload)
    }

    expect(registered.events).toEqual(validReports.map(({ report: payload, expectedStatus }) => ({
      module: 'openai',
      event: `realtime_runtime_${payload.operation}`,
      status: expectedStatus,
      reason: payload.reason,
      source: 'runtime',
    })))
    for (const event of registered.events) {
      expect(Object.keys(event).sort()).toEqual([
        'event',
        'module',
        'reason',
        'source',
        'status',
      ])
    }
    expectNoSensitiveOutput(registered.events)
  })

  it('accepts a 96-character lowercase reason and rejects a 97-character reason', async () => {
    const registered = makeHarness()
    const report = getHandler(registered, MIRROR_RUNTIME_OUTCOME_CHANNEL)
    const validReason = 'a'.repeat(96)
    const invalidReason = 'a'.repeat(97)

    await report(authorizedMirrorEvent(registered), {
      status: 'success',
      operation: 'start',
      reason: validReason,
    })
    await report(authorizedMirrorEvent(registered), {
      status: 'success',
      operation: 'start',
      reason: invalidReason,
    })

    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'realtime_runtime_start',
        status: 'success',
        reason: validReason,
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'ipc_payload_invalid',
        status: 'failed',
        reason: 'payload_schema_invalid',
        source: 'runtime',
      }),
    ]))
    expect(registered.events.filter((event) => event.event === 'realtime_runtime_start')).toHaveLength(1)
    expectNoSensitiveOutput(registered.events)
  })

  it('rejects malformed, extra-argument, and unauthorized reports without entering telemetry or gating unrelated IPC', async () => {
    const registered = makeHarness()
    const report = getHandler(registered, MIRROR_RUNTIME_OUTCOME_CHANNEL)
    const validReport: MirrorRuntimeOutcomeReport = {
      status: 'success',
      operation: 'interrupt',
      reason: 'interrupted',
    }
    const rawReport = {
      ...validReport,
      attemptedSteps: [TEST_RUNTIME_ATTEMPTED_STEPS_SENTINEL],
      failedSteps: [TEST_RUNTIME_FAILED_STEPS_SENTINEL],
      error: TEST_RUNTIME_ERROR_SENTINEL,
      message: TEST_RUNTIME_MESSAGE_SENTINEL,
      stack: TEST_RUNTIME_STACK_SENTINEL,
      profileId: TEST_PRIVATE_MEMORY_SENTINEL,
      guestId: TEST_PRIVATE_MEMORY_SENTINEL,
      candidateProfileId: TEST_PRIVATE_MEMORY_SENTINEL,
      transcript: TEST_TRANSCRIPT_SENTINEL,
      audio: TEST_AUDIO_SENTINEL,
      memory: TEST_PRIVATE_MEMORY_SENTINEL,
      credentials: TEST_CREDENTIAL_SENTINEL,
      model: TEST_CONFIGURED_VALUE_SENTINEL,
    }

    await report(authorizedMirrorEvent(registered), rawReport)
    await report(
      authorizedMirrorEvent(registered),
      validReport,
      TEST_RUNTIME_ATTEMPTED_STEPS_SENTINEL,
    )
    await report(authorizedMirrorEvent(registered), {
      ...validReport,
      operation: 'not-authorized',
    })
    await report(authorizedMirrorEvent(registered), {
      ...validReport,
      status: 'degraded',
    })
    await report(authorizedMirrorEvent(registered), {
      ...validReport,
      reason: TEST_RUNTIME_ERROR_SENTINEL,
    })
    await report({
      sender: registered.consoleSender,
      senderFrame: registered.consoleFrame,
    }, validReport)
    await report({
      sender: registered.mirrorSender,
      senderFrame: {},
    }, validReport)

    const unrelated = await getHandler(registered, CONSOLE_IPC_CHANNELS.overview)(authorizedEvent(registered))

    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'ipc_payload_invalid',
        status: 'failed',
        reason: 'payload_schema_invalid',
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'ipc_sender_rejected',
        status: 'failed',
        reason: 'web_contents_mismatch',
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'ipc_sender_rejected',
        status: 'failed',
        reason: 'sender_frame_invalid',
        source: 'runtime',
      }),
    ]))
    expect(registered.events.filter((event) => event.event === 'realtime_runtime_interrupt')).toHaveLength(0)
    expect(serialize(registered.events)).not.toContain(TEST_RUNTIME_ATTEMPTED_STEPS_SENTINEL)
    expect(serialize(registered.events)).not.toContain(TEST_RUNTIME_FAILED_STEPS_SENTINEL)
    expectNoSensitiveOutput(registered.events)
    expect(unrelated).toEqual(registered.facade.getOverview.mock.results[0]?.value)
    expect(registered.facade.getOverview).toHaveBeenCalledTimes(1)
  })
})

describe('Mirror realtime failure report transport', () => {
  type MirrorRealtimeFailureReport = Readonly<{
    kind: 'connect' | 'ice' | 'active_disconnect'
    realtimeSessionId: string
    reason: string
  }>

  const validReport: MirrorRealtimeFailureReport = {
    kind: 'ice',
    realtimeSessionId: 'opaque-realtime-session-42',
    reason: 'ice_failed',
  }

  it('registers the exact Mirror channel, delivers the closed DTO, and emits metadata only', () => {
    const registered = makeHarness()
    const report = getHandler(registered, MIRROR_REALTIME_FAILURE_CHANNEL)

    expect(MIRROR_IPC_CHANNELS).toEqual(expect.objectContaining({
      reportRealtimeFailure: MIRROR_REALTIME_FAILURE_CHANNEL,
    }))

    const result = report(authorizedMirrorEvent(registered), validReport)

    expect(result).toBeUndefined()
    expect(registered.handleRealtimeFailure).toHaveBeenCalledTimes(1)
    expect(registered.handleRealtimeFailure).toHaveBeenCalledWith(validReport)

    const delivered = registered.handleRealtimeFailure.mock.calls[0]?.[0] as Record<string, unknown>
    expect(delivered).toEqual(validReport)
    expect(Object.keys(delivered).sort()).toEqual([
      'kind',
      'realtimeSessionId',
      'reason',
    ])
    expect(registered.events).toEqual([{
      module: 'openai',
      event: 'realtime_failure_reported',
      status: 'failed',
      reason: 'failure_kind=ice;cause=ice_failed',
      source: 'runtime',
      session_id: validReport.realtimeSessionId,
    }])
    expectNoSensitiveOutput({ delivered, events: registered.events })
  })

  it('swallows sync throws and async rejections from the runtime handler with stable metadata', async () => {
    const registered = makeHarness()
    const report = getHandler(registered, MIRROR_REALTIME_FAILURE_CHANNEL)
    registered.handleRealtimeFailure
      .mockImplementationOnce(() => {
        throw new Error(TEST_RUNTIME_ERROR_SENTINEL)
      })
      .mockRejectedValueOnce(new Error(TEST_RUNTIME_ERROR_SENTINEL))

    expect(report(authorizedMirrorEvent(registered), validReport)).toBeUndefined()
    expect(report(authorizedMirrorEvent(registered), {
      ...validReport,
      kind: 'connect',
      reason: 'connect_failed',
    })).toBeUndefined()
    await Promise.resolve()
    await Promise.resolve()

    const unrelated = await getHandler(registered, CONSOLE_IPC_CHANNELS.overview)(
      authorizedEvent(registered),
    )

    expect(registered.handleRealtimeFailure).toHaveBeenCalledTimes(2)
    const handlerFailures = registered.events.filter((event) => (
      event.event === 'realtime_failure_handler_failed'
    ))
    expect(handlerFailures).toHaveLength(2)
    for (const event of handlerFailures) {
      expect(event).toEqual({
        module: 'openai',
        event: 'realtime_failure_handler_failed',
        status: 'failed',
        error_code: 'realtime_failure_handler_failed',
        reason: 'cause=handler_failed',
        source: 'runtime',
      })
      expect(Object.keys(event).sort()).toEqual([
        'error_code',
        'event',
        'module',
        'reason',
        'source',
        'status',
      ])
    }
    expectNoSensitiveOutput(registered.events)
    expect(unrelated).toEqual(registered.facade.getOverview.mock.results[0]?.value)
    expect(registered.facade.getOverview).toHaveBeenCalledTimes(1)
  })

  it('rejects malformed, extra, invalid, and non-Mirror reports without calling runtime or gating Console IPC', async () => {
    const registered = makeHarness()
    const report = getHandler(registered, MIRROR_REALTIME_FAILURE_CHANNEL)
    const invalidReports: readonly unknown[] = [
      null,
      [],
      { kind: 'ice', realtimeSessionId: validReport.realtimeSessionId },
      { ...validReport, privateContext: TEST_PRIVATE_MEMORY_SENTINEL },
      { ...validReport, kind: 'other' },
      { ...validReport, realtimeSessionId: 'opaque realtime session' },
      { ...validReport, reason: 'ICE_FAILED' },
      { ...validReport, reason: 'a'.repeat(97) },
    ]

    for (const invalidReport of invalidReports) {
      await report(authorizedMirrorEvent(registered), invalidReport)
    }
    await report(
      authorizedMirrorEvent(registered),
      validReport,
      TEST_PRIVATE_MEMORY_SENTINEL,
    )
    await report({
      sender: registered.consoleSender,
      senderFrame: registered.consoleFrame,
    }, validReport)
    await report({
      sender: { id: 303, mainFrame: {}, send: vi.fn() },
      senderFrame: {},
    }, validReport)

    const unrelated = await getHandler(registered, CONSOLE_IPC_CHANNELS.overview)(
      authorizedEvent(registered),
    )

    expect(registered.handleRealtimeFailure).not.toHaveBeenCalled()
    expect(registered.events.filter((event) => event.event === 'ipc_payload_invalid'))
      .toHaveLength(invalidReports.length + 1)
    expect(registered.events).toEqual(expect.arrayContaining([
      expect.objectContaining({
        event: 'ipc_sender_rejected',
        status: 'failed',
        reason: 'web_contents_mismatch',
        source: 'runtime',
      }),
      expect.objectContaining({
        event: 'ipc_sender_rejected',
        status: 'failed',
        reason: 'unknown_sender',
        source: 'runtime',
      }),
    ]))
    expect(registered.events.filter((event) => event.event === 'realtime_failure_reported'))
      .toHaveLength(0)
    expectNoSensitiveOutput(registered.events)
    expect(unrelated).toEqual(registered.facade.getOverview.mock.results[0]?.value)
    expect(registered.facade.getOverview).toHaveBeenCalledTimes(1)
  })
})
