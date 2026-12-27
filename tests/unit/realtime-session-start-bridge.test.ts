import type { LiveSessionOffer } from '../../src/shared/bridge'
import { describe, expect, it, vi } from 'vitest'

import { bootSequence } from '../../src/main/boot'
import { DEFAULT_VOICE_EFFECTS } from '../../src/shared/voice-effects'
import { CAMERA_SNAPSHOT_MAX_JPEG_BYTES } from '../../src/shared/camera-tracking'
import { newAvatar } from '../../src/renderer/console/profile-workspace'
import { readFileSync } from 'node:fs'
import {
  createRealtimeIpcContract,
} from '../../src/main/ipc'

const MODEL_ID = 'synthetic-realtime-model'
const SESSION_ID = 'synthetic-realtime-session'
const FIXED_TIME = '2026-08-22T00:00:00.000Z'
const CLIENT_SECRET = 'ek_synthetic-client-secret'
const EXPIRY = 1_800_000_000

type TestRuntime = {
  readonly ready: Promise<void>
  requestRealtimeClientSecret(): Promise<unknown>
  handleSimulator(command: unknown): Promise<unknown>
}

function makeSessionBundle(sdkVersion = '0.20.0'): Record<string, unknown> {
  return {
    snapshot: Object.freeze({
      configVersion: 7,
      fingerprint: 'synthetic-config-fingerprint',
      sdkVersion,
      realtimeDialogue: MODEL_ID,
      inputTranscription: 'synthetic-transcription-model',
      memoryExtractor: 'synthetic-memory-model',
      voice: 'synthetic-voice',
      reasoningEffort: 'low',
      turnDetectionProfile: 'semantic-vad',
      takenAt: FIXED_TIME,
    }),
    identity: Object.freeze({
      realtimeSessionId: SESSION_ID,
      sessionGeneration: 1,
    }),
    clientSecret: Object.freeze({
      value: CLIENT_SECRET,
      expiresAt: EXPIRY,
    }),
  }
}

function makeBootOptions(broker: unknown): unknown {
  const active = {
    slot: 'active' as const,
    configVersion: 7,
    fingerprint: 'synthetic-config-fingerprint',
    realtimeDialogue: MODEL_ID,
    inputTranscription: 'synthetic-transcription-model',
    memoryExtractor: 'synthetic-memory-model',
    voice: 'synthetic-voice',
    reasoningEffort: 'low',
    turnDetectionProfile: 'semantic-vad',
  }
  const modelResolution = {
    active,
    draft: { ...active, slot: 'draft' as const },
    previous: { ...active, slot: 'previous' as const, configVersion: 6 },
  }

  let state = 'starting'
  let context = {
    activationId: null as string | null,
    realtimeSessionId: null as string | null,
    sessionGeneration: 0,
    activeProfileId: null as string | null,
    lastInteractionAt: null as string | null,
    sceneInvocationId: null as string | null,
  }
  const listeners = new Set<(snapshot: { state: string; context: typeof context }) => void>()
  const actor = {
    send(event: { type: string; realtimeSessionId?: string }) {
      if (event.type === 'LOCAL_READY') state = 'dormant'
      if (event.type === 'WAKE_DETECTED') {
        state = 'activating'
        context = { ...context, realtimeSessionId: null }
      }
      if (event.type === 'REALTIME_READY') {
        state = 'active'
        context = { ...context, realtimeSessionId: event.realtimeSessionId ?? null }
      }
      if (event.type === 'CLOUD_FAILED') {
        state = 'offlineLoop'
        context = {
          ...context,
          realtimeSessionId: null,
          sessionGeneration: context.sessionGeneration + 1,
        }
      }
      const snapshot = { state, context: { ...context } }
      for (const listener of listeners) listener(snapshot)
    },
    getState: () => state,
    getContext: () => ({ ...context }),
    subscribe(listener: (snapshot: { state: string; context: typeof context }) => void) {
      listeners.add(listener)
      return { unsubscribe: () => listeners.delete(listener) }
    },
  }

  const telemetry = {
    emit: () => {},
    readPage: () => ({ events: [], nextBeforeSequence: null }),
    getStats: () => ({
      telemetryDroppedCount: 0,
      ramEvictedCount: 0,
      rejectedEventCount: 0,
      extraFieldStrippedCount: 0,
      writerFailureCount: 0,
      rotationFailureCount: 0,
      schedulerFailureCount: 0,
      ramEventCount: 0,
      queueDepth: 0,
      closed: false,
    }),
    flush: async () => {},
    close: async () => {},
  }
  const moduleRegistry = {
    getStatus: () => 'ready',
    snapshot: () => ({
      app: 'ready',
      openai: 'ready',
      wake: 'ready',
      audio: 'ready',
      camera: 'ready',
      avatar: 'ready',
      lighting: 'ready',
      fog: 'ready',
      music: 'ready',
      sqlite: 'ready',
      config: 'ready',
      telemetry: 'ready',
      identity: 'not_implemented',
      memory: 'not_implemented',
    }),
    probe: async (module: string) => ({
      module,
      eventDelivery: 'emitted',
      kind: 'success',
      status: 'ready',
      opStatus: 'success',
      reason: 'probe_success',
    }),
  }

  return {
    appVersion: 'synthetic-app-version',
    buildCommit: 'synthetic-build-commit',
    createTelemetry: () => telemetry,
    configService: {
      initialize: async () => ({
        active: { configVersion: 7 },
        draft: { configVersion: 7 },
        previous: { configVersion: 6 },
      }),
      read: async () => ({
        active: { configVersion: 7 },
        draft: { configVersion: 7 },
        previous: { configVersion: 6 },
      }),
    },
    resolveModelSettings: () => modelResolution,
    openSqlite: () => ({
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
        readPhaseTestRecords: () => ({ ok: true, value: [] }),
      },
    }),
    createMockModuleFactory: () => ({
      create: (id: string) => ({
        id,
        initialStatus: 'not_implemented',
        probe: () => 'success',
        setOutcome: () => {},
      }),
    }),
    createModuleRegistry: () => moduleRegistry,
    createLifecycleActor: () => actor,
    clientSecretBroker: broker,
    now: () => FIXED_TIME,
    createActivationId: () => 'synthetic-activation',
    createRealtimeSessionId: () => SESSION_ID,
  }
}

function makeContract(issue: () => Promise<unknown>): ReturnType<typeof createRealtimeIpcContract> {
  return (createRealtimeIpcContract as unknown as (options: unknown) => ReturnType<typeof createRealtimeIpcContract>)({
    issueRealtimeSessionStartBundle: issue,
  })
}

const electronHarness = vi.hoisted(() => ({
  invoke: vi.fn(),
  send: vi.fn(),
  bridge: undefined as unknown,
}))

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_name: string, bridge: unknown) => {
      electronHarness.bridge = bridge
    },
  },
  ipcRenderer: {
    invoke: (...args: unknown[]) => electronHarness.invoke(...args),
    send: (...args: unknown[]) => electronHarness.send(...args),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
}))

type MirrorBridgeLike = {
  openLiveSession(offer: LiveSessionOffer): Promise<unknown>
  requestRealtimeClientSecret(): Promise<unknown>
  reportRealtimeMetadata(report: unknown): void
  captureCamera(identity: { realtimeSessionId: string; sessionGeneration: number }, runId: string): Promise<unknown>
}

let mirrorBridgePromise: Promise<MirrorBridgeLike> | null = null

function mirrorBridge(): Promise<MirrorBridgeLike> {
  mirrorBridgePromise ??= import('../../src/preload/mirror').then(() => (
    electronHarness.bridge as MirrorBridgeLike
  ))
  return mirrorBridgePromise
}

describe('P1-U7 C2 atomic session-start bridge', () => {
  it('forwards only the Live offer and returns bounded answers or metadata', async () => {
    const bridge = await mirrorBridge()
    const offer = { identity: { realtimeSessionId: SESSION_ID, sessionGeneration: 1 },
      voice: 'cedar', sdp: 'v=0', instructions: 'Synthetic instructions', backendInstructions: 'Synthetic backend', tools: [] }
    electronHarness.invoke.mockResolvedValueOnce({ ok: true, sdp: 'v=0', providerId: 'internal' })
    expect(await bridge.openLiveSession(offer)).toEqual({ ok: true, sdp: 'v=0' })
    expect(electronHarness.invoke).toHaveBeenLastCalledWith('mirror:open-live-session', offer)
    electronHarness.invoke.mockResolvedValueOnce({ ok: false, reason: 'private provider output' })
    expect(await bridge.openLiveSession(offer)).toEqual({ ok: false, reason: 'live_session_invalid_answer' })
  })

  it('passes full-HD snapshots through the preload unchanged and rejects malformed or oversized frames', async () => {
    const bridge = await mirrorBridge(), identity = { realtimeSessionId: SESSION_ID, sessionGeneration: 1 }
    function frame(byteLength = CAMERA_SNAPSHOT_MAX_JPEG_BYTES) {
      const bytes = Buffer.alloc(byteLength, 0xff)
      bytes.set([0xff, 0xd8, 0xff]); bytes.set([0xff, 0xd9], bytes.length - 2)
      return { dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}`, width: 1920, height: 1080 }
    }
    const fullHD = frame()
    electronHarness.invoke.mockClear()
    for (const invalid of ['', 'bad/id', 'x'.repeat(129)]) expect(await bridge.captureCamera(identity, invalid)).toBeNull()
    expect(electronHarness.invoke).not.toHaveBeenCalled()
    electronHarness.invoke.mockResolvedValueOnce(fullHD)
    expect(await bridge.captureCamera(identity, 'fresh-1') === fullHD).toBe(true)
    expect(electronHarness.invoke).toHaveBeenCalledExactlyOnceWith('mirror:capture-camera', identity, 'fresh-1')
    for (const invalid of [frame(CAMERA_SNAPSHOT_MAX_JPEG_BYTES + 1), { ...fullHD, height: 1081 },
      { ...fullHD, dataUrl: 'data:image/jpeg;base64,/9j/AAAA' }, { ...fullHD, unexpected: true }]) {
      electronHarness.invoke.mockResolvedValueOnce(invalid)
      expect(await bridge.captureCamera(identity, 'fresh-1')).toBeNull()
    }
  })

  it('captures only the active avatar folder catalog for the next session without filesystem paths', async () => {
    const avatar = newAvatar('raven')
    const config = { ...JSON.parse(readFileSync('resources/config/default.json', 'utf8')),
      avatarCatalog: { activeAvatarId: 'raven', avatars: [avatar], locks: [], models: [] } }
    const folders = vi.fn(() => [{ kind: 'video' as const, assetId: 'folder-mist', name: 'Mist', aliases: [], origin: 'own' as const }])
    const options = { ...makeBootOptions({ issue: async () => ({ value: CLIENT_SECRET, expiresAt: EXPIRY }) }) as object,
      configService: { initialize: async () => ({ active: config, draft: config }), read: async () => ({ active: config, draft: config }) },
      getFolderMedia: folders }
    const runtime = bootSequence(options as never)
    await runtime.ready; await runtime.handleSimulator({ type: 'wake' })
    const bundle = await runtime.requestRealtimeClientSecret()
    expect(folders).toHaveBeenCalledWith('raven')
    expect(bundle.avatar?.mediaSkill?.resources).toEqual([{ kind: 'video', assetId: 'folder-mist', name: 'Mist', aliases: [] }])
    expect(JSON.stringify(bundle.avatar)).not.toMatch(/origin|path|avatarId/)
  })
  it('greets a woken session from the Mirror switch captured for it, not the saved per-avatar default', async () => {
    const config = { ...JSON.parse(readFileSync('resources/config/default.json', 'utf8')), avatarCatalog: undefined }
    const sessions: unknown[] = []
    const options = { ...makeBootOptions({ issue: async () => ({ value: CLIENT_SECRET, expiresAt: EXPIRY }) }) as object,
      configService: { initialize: async () => ({ active: config, draft: config }), read: async () => ({ active: config, draft: config }) },
      mirrorModeForSession: (identity: unknown) => { sessions.push(identity); return 'studio' as const } }
    const runtime = bootSequence(options as never)
    await runtime.ready; await runtime.handleSimulator({ type: 'wake' })
    const bundle = await runtime.requestRealtimeClientSecret()
    expect(bundle.avatar?.experience?.defaultMode).toBe('portrait_studio')
    expect(sessions).toEqual([bundle.identity])
  })
  it('captures the published model before broker await and rejects a result for a retired session', async () => {
    let brokerCalls = 0
    let requestedModel: string | null = null
    let resolveBroker!: (value: { value: string; expiresAt: number }) => void
    const broker = {
      issue: ({ modelId }: { modelId: string }) => {
        brokerCalls += 1
        requestedModel = modelId
        return new Promise<{ value: string; expiresAt: number }>((resolve) => {
          resolveBroker = resolve
        })
      },
    }
    const runtime = bootSequence(makeBootOptions(broker) as never) as unknown as TestRuntime

    await runtime.ready
    await runtime.handleSimulator({ type: 'wake' })
    const pending = runtime.requestRealtimeClientSecret()
    await Promise.resolve()

    expect(brokerCalls).toBe(1)
    expect(requestedModel).toBe(MODEL_ID)
    await runtime.handleSimulator({ type: 'cloud_failure' })
    resolveBroker({ value: CLIENT_SECRET, expiresAt: EXPIRY })

    await expect(pending).rejects.toMatchObject({ code: 'realtime_session_unavailable' })
  })

  it('does not call the broker when the current lifecycle has no realtime identity', async () => {
    let brokerCalls = 0
    const runtime = bootSequence(makeBootOptions({
      issue: async () => {
        brokerCalls += 1
        return { value: CLIENT_SECRET }
      },
    }) as never) as unknown as TestRuntime

    await runtime.ready

    await expect(runtime.requestRealtimeClientSecret()).rejects.toMatchObject({
      code: 'realtime_session_unavailable',
    })
    expect(brokerCalls).toBe(0)
  })

  it('maps the atomic Main bundle through the pure Mirror contract', async () => {
    const contract = makeContract(async () => makeSessionBundle())

    await expect(contract.handleTransientSecretRequest({ sender: { identity: 'mirror' } })).resolves.toEqual({
      status: 'accepted',
      reason: 'mirror_authorized',
      value: {
        snapshot: {
          configVersion: 7,
          fingerprint: 'synthetic-config-fingerprint',
          sdkVersion: '0.20.0',
          realtimeDialogue: MODEL_ID,
          inputTranscription: 'synthetic-transcription-model',
          memoryExtractor: 'synthetic-memory-model',
          voice: 'synthetic-voice',
          reasoningEffort: 'low',
          turnDetectionProfile: 'semantic-vad',
          takenAt: FIXED_TIME,
        },
        identity: {
          realtimeSessionId: SESSION_ID,
          sessionGeneration: 1,
        },
        clientSecret: CLIENT_SECRET,
        expiresAt: EXPIRY,
      },
    })
  })

  it('accepts a non-pinned nonempty SDK version through Main and preload validation', async () => {
    const contract = makeContract(async () => makeSessionBundle('synthetic-sdk-version'))

    const mainResult = await contract.handleTransientSecretRequest({ sender: { identity: 'mirror' } })
    expect(mainResult).toMatchObject({
      status: 'accepted',
      reason: 'mirror_authorized',
      value: { snapshot: { sdkVersion: 'synthetic-sdk-version' } },
    })

    const bridge = await mirrorBridge()
    electronHarness.invoke.mockResolvedValueOnce(mainResult)
    await expect(bridge.requestRealtimeClientSecret()).resolves.toMatchObject({
      status: 'accepted',
      value: { snapshot: { sdkVersion: 'synthetic-sdk-version' } },
    })
  })

  it('preserves published Voice Studio settings through Main and preload', async () => {
    const bundle = makeSessionBundle()
    const effects = { ...DEFAULT_VOICE_EFFECTS, enabled: true, pitchSemitones: -3 }
    bundle.snapshot = { ...(bundle.snapshot as object), voiceSpeed: 0.9, voiceEffects: effects }
    const contract = makeContract(async () => bundle)
    const result = await contract.handleTransientSecretRequest({ sender: { identity: 'mirror' } })
    expect(result).toMatchObject({ status: 'accepted' })
    const bridge = await mirrorBridge()
    electronHarness.invoke.mockResolvedValueOnce(result)
    const returned = await bridge.requestRealtimeClientSecret() as { status: string; value: { snapshot: { voiceSpeed: number; voiceEffects: typeof effects } } }
    expect(returned).toMatchObject({ status: 'accepted', value: { snapshot: { voiceSpeed: 0.9, voiceEffects: effects } } })
    expect(returned.value.snapshot.voiceEffects).not.toBe(effects)
    expect(Object.isFrozen(returned.value.snapshot.voiceEffects)).toBe(true)
  })

  it.each([
    { voiceSpeed: 0.49 },
    { voiceSpeed: Number.NaN },
    { voiceEffects: undefined },
    { voiceEffects: { ...DEFAULT_VOICE_EFFECTS, roomMix: 1 } },
    { voiceEffects: { ...DEFAULT_VOICE_EFFECTS, privateContext: 'synthetic' } },
  ])('rejects malformed Voice Studio settings at the preload boundary', async fields => {
    const contract = makeContract(async () => makeSessionBundle())
    const result = await contract.handleTransientSecretRequest({ sender: { identity: 'mirror' } }) as { value: { snapshot: object } }
    const malformed = { ...result, value: { ...result.value, snapshot: { ...result.value.snapshot, ...fields } } }
    const bridge = await mirrorBridge()
    electronHarness.invoke.mockResolvedValueOnce(malformed)
    await expect(bridge.requestRealtimeClientSecret()).resolves.toEqual({ status: 'rejected', reason: 'invalid_payload' })
  })

  it('returns frozen sanitized copies instead of mutable IPC references', async () => {
    const bridge = await mirrorBridge()
    const source = {
      status: 'accepted',
      reason: 'mirror_authorized',
      value: {
        snapshot: {
          configVersion: 7,
          fingerprint: 'synthetic-config-fingerprint',
          sdkVersion: '0.20.0',
          realtimeDialogue: MODEL_ID,
          inputTranscription: 'synthetic-transcription-model',
          memoryExtractor: 'synthetic-memory-model',
          voice: 'synthetic-voice',
          reasoningEffort: 'low',
          turnDetectionProfile: 'semantic-vad',
          takenAt: FIXED_TIME,
        },
        identity: {
          realtimeSessionId: SESSION_ID,
          sessionGeneration: 1,
        },
        clientSecret: CLIENT_SECRET,
        expiresAt: EXPIRY,
      },
    }
    electronHarness.invoke.mockResolvedValueOnce(source)

    const returned = await bridge.requestRealtimeClientSecret() as typeof source

    expect(returned).not.toBe(source)
    expect(returned.value).not.toBe(source.value)
    expect(returned.value.snapshot).not.toBe(source.value.snapshot)
    expect(returned.value.identity).not.toBe(source.value.identity)
    expect(Object.isFrozen(returned)).toBe(true)
    expect(Object.isFrozen(returned.value)).toBe(true)
    expect(Object.isFrozen(returned.value.snapshot)).toBe(true)
    expect(Object.isFrozen(returned.value.identity)).toBe(true)

    source.value.snapshot.voice = 'mutated-voice'
    source.value.identity.sessionGeneration = 9
    source.value.expiresAt = 0

    expect(returned.value.snapshot.voice).toBe('synthetic-voice')
    expect(returned.value.identity.sessionGeneration).toBe(1)
    expect(returned.value.expiresAt).toBe(EXPIRY)
  })

  it('maps a malformed Main bundle to an explicit invalid payload rejection', async () => {
    const malformed = {
      ...makeSessionBundle(),
      identity: {},
    }
    const contract = makeContract(async () => malformed)

    await expect(contract.handleTransientSecretRequest({ sender: { identity: 'mirror' } })).resolves.toEqual({
      status: 'rejected',
      reason: 'invalid_payload',
    })
  })

  it('keeps sender, session-unavailable, and broker-failed outcomes explicit', async () => {
    const contract = makeContract(async () => {
      throw { code: 'realtime_session_unavailable' }
    })

    await expect(contract.handleTransientSecretRequest({ sender: { identity: 'console' } })).resolves.toEqual({
      status: 'rejected',
      reason: 'unauthorized_sender',
    })
    await expect(contract.handleTransientSecretRequest({ sender: { identity: 'mirror' } })).resolves.toEqual({
      status: 'rejected',
      reason: 'session_unavailable',
    })

    const failedContract = makeContract(async () => {
      throw new Error('synthetic broker failure')
    })
    await expect(failedContract.handleTransientSecretRequest({ sender: { identity: 'mirror' } })).resolves.toEqual({
      status: 'rejected',
      reason: 'broker_failed',
    })
  })

  it('structurally validates preload results and invokes the existing channel once', async () => {
    const bridge = await mirrorBridge()
    const valid = {
      status: 'accepted',
      reason: 'mirror_authorized',
      value: {
        snapshot: {
          configVersion: 7,
          fingerprint: 'synthetic-config-fingerprint',
          sdkVersion: '0.20.0',
          realtimeDialogue: MODEL_ID,
          inputTranscription: 'synthetic-transcription-model',
          memoryExtractor: 'synthetic-memory-model',
          voice: 'synthetic-voice',
          reasoningEffort: 'low',
          turnDetectionProfile: 'semantic-vad',
          takenAt: FIXED_TIME,
        },
        identity: {
          realtimeSessionId: SESSION_ID,
          sessionGeneration: 1,
        },
        clientSecret: CLIENT_SECRET,
        expiresAt: EXPIRY,
      },
    }
    electronHarness.invoke.mockClear()
    electronHarness.invoke.mockResolvedValueOnce(valid)

    await expect(bridge.requestRealtimeClientSecret()).resolves.toEqual(valid)
    expect(electronHarness.invoke).toHaveBeenCalledTimes(1)
    expect(electronHarness.invoke).toHaveBeenCalledWith('mirror:request-realtime-client-secret')
  })

  it.each([
    {
      label: 'required-only',
      report: {
        kind: 'session',
        status: 'success',
        reason: 'session_started',
        extra: 'discarded',
      },
      expected: {
        kind: 'session',
        status: 'success',
        reason: 'session_started',
      },
    },
    {
      label: 'with optional fields',
      report: {
        kind: 'mic',
        status: 'degraded',
        reason: 'handoff_degraded',
        durationMs: 42,
        sessionId: 'session-7',
        extra: 'discarded',
      },
      expected: {
        kind: 'mic',
        status: 'degraded',
        reason: 'handoff_degraded',
        durationMs: 42,
        sessionId: 'session-7',
      },
    },
  ])(
    'exposes Mirror realtime metadata reporting for $label with an exact frozen DTO',
    async ({ report, expected }) => {
      const bridge = await mirrorBridge()
      expect(typeof bridge.reportRealtimeMetadata).toBe('function')

      electronHarness.send.mockClear()
      bridge.reportRealtimeMetadata(report)

      expect(electronHarness.send).toHaveBeenCalledTimes(1)
      expect(electronHarness.send).toHaveBeenCalledWith(
        'mirror:report-realtime-metadata',
        expect.any(Object),
      )
      const sent = electronHarness.send.mock.calls[0]?.[1] as Record<string, unknown>
      expect(sent).not.toBe(report)
      expect(sent).toEqual(expected)
      expect(Object.keys(sent).sort()).toEqual(Object.keys(expected).sort())
      expect(Object.isFrozen(sent)).toBe(true)
      expect(Object.prototype.hasOwnProperty.call(sent, 'extra')).toBe(false)
      expect(electronHarness.send.mock.calls[0]?.[1]).not.toBe(report)
    },
  )

  it.each([
    { status: 'accepted', reason: 'mirror_authorized', value: CLIENT_SECRET },
    { status: 'accepted', reason: 'mirror_authorized', value: { snapshot: {} } },
    { status: 'accepted', reason: 'unknown_reason', value: makeSessionBundle() },
    { status: 'rejected', reason: 'unknown_reason' },
    { status: 'rejected', reason: 'broker_failed', extra: true },
  ])('maps malformed, legacy, or unknown preload payloads to invalid_payload', async (payload) => {
    const bridge = await mirrorBridge()
    electronHarness.invoke.mockResolvedValueOnce(payload)

    await expect(bridge.requestRealtimeClientSecret()).resolves.toEqual({
      status: 'rejected',
      reason: 'invalid_payload',
    })
  })
})
