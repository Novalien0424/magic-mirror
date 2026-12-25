import { LIVE_CONFIG } from '../shared/live-config'
import { createHash } from 'node:crypto'
import { avatarSessionSettings, type AvatarSessionSettings } from '../shared/avatar-prompt'
import { DEFAULT_AVATAR_SKILLS, imageGenerationEnabled, type AvatarSkills } from '../shared/avatar-skills'
import { defaultExperience, sessionExperience, type MirrorMode, type StudioSettings } from '../shared/portrait-studio'
import { studioWakePhrase } from '../shared/portrait-studio-config'
import { DEFAULT_WAKE_PHRASE, LEGACY_SLEEP_PHRASE } from '../shared/avatar-commands'
import { folderMediaSkill, type FolderMediaEntry } from '../shared/media-folders'
import { canUseAvatarAction, canUseAvatarResource, type AvatarModel, type WakeRuntimeConfig } from '../shared/avatar-profiles'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type {
  AppSnapshot,
  IdentityStatus,
  LifecycleState,
  ModuleId,
  ModuleStatus,
  MirrorEvent,
  MirrorConfig,
  OpStatus,
  Result,
  SessionModelSnapshot,
  SimulatorCommand,
  SimulatorResult,
} from '../shared/types'
import type {
  RealtimeRuntimeCommand,
  RealtimeRuntimeOutcomeReport,
} from '../shared/bridge'
import type {
  ConsoleRuntimeSnapshot,
  DeveloperModeDecision,
  PhaseTestRecordReader,
} from '../shared/console-types'
import {
  DEFAULT_MODULE_STATUSES,
  MODULE_IDS,
  type ModuleRegistry,
  type ModuleRegistryOptions,
  type ModuleProbeResult,
} from './module-registry'
import {
  createMockModuleFactory as defaultCreateMockModuleFactory,
  type MockModuleOptions,
  type ModuleMockFactory,
} from './module-mocks'
import {
  createLifecycleActor as defaultCreateLifecycleActor,
  LEGAL_TARGETS,
  type LifecycleActor,
  type LifecycleContext,
  type LifecycleEvent,
  type LifecycleSnapshot,
} from './lifecycle'
import {
  createModuleRegistry as defaultCreateModuleRegistry,
  type ModuleEventSink,
} from './module-registry'
import {
  createTelemetry as defaultCreateTelemetry,
  type Telemetry,
} from './telemetry'
import {
  createConfigService as defaultCreateConfigService,
  type ConfigService,
  type ConfigSlots,
} from './config-service'
import {
  createSessionModelSnapshot,
  resolveModelSettings as defaultResolveModelSettings,
  type ModelSettingsResolution,
} from './model-settings'
import {
  openSqlite as defaultOpenSqlite,
  type SqliteFailure,
  type SqlitePhaseTestService,
  type SqliteService,
} from './sqlite-service'
import {
  createConsoleDataPlane,
  resolveDeveloperMode,
  type ConsoleDataPlane,
} from './console-data'
import type {
  ClientSecretBroker,
} from './realtime/client-secret-broker'
import {
  createRealtimeSessionStartBundleIssuer,
  type RealtimeSessionIdentity,
  type RealtimeSessionStartBundle,
} from './realtime/session-start-bundle'
import {
  RECOVERY_PROBE_DELAYS_MS,
  REALTIME_ROLLOVER_AFTER_MS,
  type RealtimeFailureInput,
} from '../shared/realtime-recovery'
import type { RealtimeRuntimeCommandDispatchResult } from './ipc'
import { createConsoleConfigController } from './console-config'
import type {
  ConsoleConfigControllerOptions,
  ConsoleConfigRefreshResult,
} from './console-config'

export function initializeRealtimePrivacyFlags(
  environment: Record<string, string | undefined> = process.env,
): void {
  environment.OPENAI_AGENTS_DISABLE_TRACING = '1'
  environment.OPENAI_AGENTS_DONT_LOG_MODEL_DATA = '1'
  environment.OPENAI_AGENTS_DONT_LOG_TOOL_DATA = '1'
}

// Main establishes the privacy posture while this module is loaded, before
// any future Realtime SDK/session composition or renderer creation.
initializeRealtimePrivacyFlags()

const SAFE_CODE_PATTERN = /^[a-z][a-z0-9_]{0,63}$/
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/
const SAFE_REASON_PATTERN = /^[A-Za-z0-9_=;.%:+,/?-]{1,1024}$/
const ISO_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

const LIFECYCLE_STATES: ReadonlySet<LifecycleState> = new Set([
  'starting',
  'dormant',
  'activating',
  'active',
  'suspending',
  'offlineLoop',
  'maintenance',
])

const IDENTITY_STATUSES: ReadonlySet<IdentityStatus> = new Set([
  'unassigned',
  'confirming',
  'active',
  'anonymous',
  'group',
])

const MODULE_STATUSES: ReadonlySet<ModuleStatus> = new Set([
  'not_implemented',
  'ready',
  'degraded',
  'failed',
])

const PROBED_MODULES: readonly ModuleId[] = [
  'openai',
  'wake',
  'audio',
  'camera',
  'avatar',
  'lighting',
  'fog',
  'music',
]

type MetadataEvent = Omit<MirrorEvent, 'time'>

interface BootFailure {
  readonly module: ModuleId
  readonly errorCode: string
  readonly reason: string
}

interface MaintenanceInfo {
  readonly code: string
  readonly detail: string
}

interface BootContextView {
  readonly state: LifecycleState
  readonly context: LifecycleContext
}

interface RecoveryProbeTimer {
  readonly delayMs: number
  handle: unknown
  fired: boolean
}

interface RecoveryProbeCycle {
  readonly abort: AbortController
  readonly token: number
  readonly timers: RecoveryProbeTimer[]
  terminalTimer: RecoveryProbeTimer | null
}

const OFFLINE_LOOP_ASSET_SHA256 = 'e9e4383572854438f47591b67153d5b25dfc20f577019d649f2149e4cbb34cd6'
const OFFLINE_LOOP_ASSET_BYTE_LENGTH = 1687

export interface AssetPreflightResult {
  readonly status: 'ready' | 'unavailable'
  readonly reason: 'asset_verified' | 'offline_loop_asset_missing' | 'offline_loop_asset_corrupt'
  readonly fallback?: {
    readonly state: 'maintenance'
    readonly visible: true
    readonly nonblack: true
  }
}

interface AssetPreflightEvent {
  readonly time: string
  readonly module: 'app'
  readonly event: 'asset_ready' | 'asset_unavailable'
  readonly status: 'success' | 'degraded'
  readonly reason: AssetPreflightResult['reason']
  readonly source: 'runtime'
}

export interface AssetPreflightOptions {
  readonly assetPath: string
  readonly emit: (event: AssetPreflightEvent) => void
  readonly onUnrelatedModuleGate?: () => void
  readonly acquireMicrophone?: () => void
}

export interface WakeMicrophoneHandoff {
  release(): PromiseLike<{ readonly status: 'success' | 'failed'; readonly reason: string }>
  acquire(): PromiseLike<{ readonly status: 'success' | 'failed' | 'degraded'; readonly reason: string }>
}

export interface BootOptions {
  readonly operatorLoopActive?: () => boolean
  readonly qaPromptVariant?: 'baseline' | 'trimmed' | 'merged' | 'focused'
  readonly rebuildWakeOwner?: () => PromiseLike<{ readonly status: 'success' | 'failed'; readonly reason: string }>
  readonly onFatalFailure?: (reason: string) => void
  readonly getFolderMedia?: (avatarId: string) => FolderMediaEntry[]
  /** The Mirror switch as captured for a session; it decides whether the woken session greets with the studio. */
  readonly mirrorModeForSession?: (identity: Readonly<RealtimeSessionIdentity>) => MirrorMode
  /** The Mirror switch now: Interactive Studio listens for the studio wake phrase instead. */
  readonly currentMirrorMode?: () => MirrorMode
  readonly appVersion?: string
  readonly buildCommit?: string
  readonly isPackaged?: boolean
  readonly developerModeOverride?: unknown
  readonly telemetryDirectory?: string
  readonly configDir?: string
  readonly defaultConfigPath?: string
  readonly sqlitePath?: string
  readonly offlineLoopAssetPath?: string
  readonly createTelemetry?: () => Telemetry | PromiseLike<Telemetry>
  readonly configService?: ConfigService
  readonly clientSecretBroker?: ClientSecretBroker
  readonly resolveModelSettings?: (slots: ConfigSlots) => ModelSettingsResolution | PromiseLike<ModelSettingsResolution>
  readonly openSqlite?: () =>
    | SqliteService
    | { readonly ok: true; readonly value: SqliteService }
    | { readonly ok: false; readonly error: SqliteFailure }
    | PromiseLike<
      | SqliteService
      | { readonly ok: true; readonly value: SqliteService }
      | { readonly ok: false; readonly error: SqliteFailure }
    >
  readonly createMockModuleFactory?: () => ModuleMockFactory
  readonly createModuleRegistry?: (options: ModuleRegistryOptions) => ModuleRegistry
  readonly createLifecycleActor?: (deps: { telemetry: { emit(event: MetadataEvent): void } }) => LifecycleActor
  readonly dispatchRealtimeRuntimeCommand?: (
    command: RealtimeRuntimeCommand,
  ) => RealtimeRuntimeCommandDispatchResult
  readonly wakeMicrophoneHandoff?: WakeMicrophoneHandoff
  readonly onWakeConfigChanged?: (wake: Readonly<MirrorConfig['wake']>) => Promise<void>
  readonly scheduleRealtimeTimer?: (callback: () => void, delayMs: number) => unknown
  readonly cancelRealtimeTimer?: (handle: unknown) => void
  /** Main-only deterministic seams consumed by the Phase 0 demo runner. */
  readonly activationFailureAfterWake?: boolean
  readonly completeSleepForDemo?: boolean
  readonly validateWakeConfig?: ConsoleConfigControllerOptions['validateWakeConfig']
  readonly getWakeTuningDefaults?: ConsoleConfigControllerOptions['getWakeTuningDefaults']
  readonly validateSceneAssets?: ConsoleConfigControllerOptions['validateSceneAssets']
  readonly mockDraftProbe?: ConsoleConfigControllerOptions['mockDraftProbe']
  readonly now?: () => string
  readonly createActivationId?: () => string
  readonly createRealtimeSessionId?: () => string
}

export class RealtimeSessionUnavailableError extends Error {
  readonly code = 'realtime_session_unavailable' as const

  constructor() {
    super('Realtime session identity is unavailable')
    this.name = 'RealtimeSessionUnavailableError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

export interface BootSubscription {
  unsubscribe(): void
}

export interface BootRuntime {
  handleMirrorRendererGone(): void
  handleMirrorRendererReady(): Promise<void>
  getAvatarModelForRuntime(id: string): Readonly<AvatarModel> | undefined
  getPublishedControlPhrasesForRuntime(): readonly string[]
  getPublishedAvatarId(): string
  setMemoryRuntimeStatus(status: 'ready' | 'degraded'): Promise<void>
  readonly ready: Promise<void>
  readonly telemetry: Pick<Telemetry, 'emit'>
  readonly console: ConsoleDataPlane
  requestRealtimeClientSecret(): Promise<Readonly<RealtimeSessionStartBundle>>
  isRealtimeSessionCurrent(identity: RealtimeSessionIdentity): boolean
  /** Main authorization uses the same immutable assignment issued to this session. */
  getAvatarSkillsForRuntime(identity?: RealtimeSessionIdentity): Readonly<AvatarSkills>
  /** Main-only live-smoke provenance seam; never exposed through renderer IPC. */
  getPublishedSessionModelSnapshotForDiagnostics(): Promise<Readonly<SessionModelSnapshot>>
  /** Main-only active wake pin; never exposed through renderer IPC. */
  getMagicWakePhrase(): string
  getPublishedWakeConfigForRuntime(): Promise<Readonly<WakeRuntimeConfig>>
  /** Main-owned published Phase 4 catalog; transcript text never enters this boundary. */
  getPublishedSceneConfigForRuntime(): Promise<Readonly<Pick<
    MirrorConfig,
    'configVersion' | 'wake' | 'visualAssets' | 'musicAssets' | 'sceneActions' | 'spells' | 'scenes' | 'adapters' | 'avatarCatalog'
  >>>
  /** Projects wake availability without gating unrelated conversation paths. */
  setWakeRuntimeStatus(status: 'ready' | 'degraded' | 'failed', reason: string): Promise<void>
  setCameraRuntimeStatus?(status: 'ready' | 'degraded', reason: string): Promise<void>
  /** Projects renderer-asset availability without gating voice or wake paths. */
  setAvatarRuntimeStatus(status: 'ready' | 'degraded' | 'failed', reason: string): Promise<void>
  probeConfiguredModelAvailability(): Promise<'available' | 'unavailable' | 'probe_failed'>
  shutdown(): Promise<void>
  snapshot(): AppSnapshot
  subscribe(listener: (snapshot: AppSnapshot) => void): BootSubscription
  handleRealtimeFailure(input: RealtimeFailureInput): Promise<Record<string, unknown>>
  handleRealtimeRuntimeOutcome(
    report: RealtimeRuntimeOutcomeReport,
  ): Record<string, unknown> | Promise<Record<string, unknown>>
  getLastRealtimeRuntimeOutcomeReason(): string | null
  scheduleRecoveryProbes(): void
  manualStart(): Promise<Record<string, unknown>>
  manualStop(): Promise<Record<string, unknown>>
  suspendForOperatorLoop?(): Promise<void>
  requestSleep(): Promise<Record<string, unknown>>
  noteSceneActivity(kind: 'started' | 'finished', runId: string): void
  noteRealtimeActivity(kind: 'user_turn' | 'assistant_playback' | 'assistant_playback_started', sessionId?: string): void
  rolloverAtSafeBoundary(): Promise<Record<string, unknown>>
  handleSimulator(command: unknown): Promise<SimulatorResult>
  /** Main-owned phase-record writer; never exposed through renderer IPC. */
  appendPhaseTestRecord(record: unknown): Result<void, SqliteFailure>
  /** Main-only fixture seam; never exposed through renderer IPC. */
  createInitialRuntimeSnapshotsForTest(): Promise<ConsoleRuntimeSnapshot>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readProperty(value: unknown, key: string): unknown {
  if (!isRecord(value)) return undefined
  try {
    return Reflect.get(value, key)
  } catch {
    return undefined
  }
}

function safeCode(value: unknown, fallback: string): string {
  return typeof value === 'string' && SAFE_CODE_PATTERN.test(value) ? value : fallback
}

function safeIdentifier(value: unknown): string | null {
  return typeof value === 'string' && SAFE_IDENTIFIER_PATTERN.test(value) ? value : null
}

function safeReason(value: unknown, fallback: string): string {
  return typeof value === 'string' && SAFE_REASON_PATTERN.test(value) ? value : fallback
}

function recoveryMetadataStatus(value: unknown): MetadataEvent['status'] {
  if (value === 'success' || value === 'degraded' || value === 'failed' || value === 'info') {
    return value
  }
  return 'failed'
}

function sanitizeRealtimeRecoveryMetadata(event: Record<string, unknown>): MetadataEvent {
  const sanitized: MetadataEvent = {
    module: 'app',
    event: safeCode(readProperty(event, 'event'), 'realtime_recovery_event'),
    status: recoveryMetadataStatus(readProperty(event, 'status')),
    reason: safeReason(readProperty(event, 'reason'), 'realtime_recovery_event_invalid'),
    source: 'runtime',
  }

  const errorCode = readProperty(event, 'error_code')
  if (typeof errorCode === 'string' && SAFE_CODE_PATTERN.test(errorCode)) {
    sanitized.error_code = errorCode
  }
  const sessionId = safeIdentifier(readProperty(event, 'session_id'))
  if (sessionId !== null) {
    sanitized.session_id = sessionId
  }
  const sceneId = safeIdentifier(readProperty(event, 'scene_id'))
  if (sceneId !== null) {
    sanitized.scene_id = sceneId
  }
  const durationMs = readProperty(event, 'duration_ms')
  if (typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 0) {
    sanitized.duration_ms = durationMs
  }
  return sanitized
}

function safeTime(value: unknown): string | null {
  if (typeof value !== 'string' || !ISO_TIME_PATTERN.test(value)) return null
  try {
    return new Date(value).toISOString() === value ? value : null
  } catch {
    return null
  }
}

function nowValue(now: () => string): string {
  try {
    const candidate = now()
    return safeTime(candidate) ?? '1970-01-01T00:00:00.000Z'
  } catch {
    return '1970-01-01T00:00:00.000Z'
  }
}

function assetEventTime(): string {
  try {
    return new Date().toISOString()
  } catch {
    return '1970-01-01T00:00:00.000Z'
  }
}

function assetSha256(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function unavailableAssetResult(
  options: AssetPreflightOptions,
  reason: 'offline_loop_asset_missing' | 'offline_loop_asset_corrupt',
): AssetPreflightResult {
  options.emit({
    time: assetEventTime(),
    module: 'app',
    event: 'asset_unavailable',
    status: 'degraded',
    reason,
    source: 'runtime',
  })
  return {
    status: 'unavailable',
    reason,
    fallback: { state: 'maintenance', visible: true, nonblack: true },
  }
}

export function preflightOfflineLoopAsset(options: AssetPreflightOptions): AssetPreflightResult {
  let bytes: Uint8Array
  try {
    bytes = readFileSync(options.assetPath)
  } catch {
    return unavailableAssetResult(options, 'offline_loop_asset_missing')
  }

  if (
    bytes.byteLength !== OFFLINE_LOOP_ASSET_BYTE_LENGTH
    || assetSha256(bytes) !== OFFLINE_LOOP_ASSET_SHA256
  ) {
    return unavailableAssetResult(options, 'offline_loop_asset_corrupt')
  }

  options.emit({
    time: assetEventTime(),
    module: 'app',
    event: 'asset_ready',
    status: 'success',
    reason: 'asset_verified',
    source: 'runtime',
  })
  return { status: 'ready', reason: 'asset_verified' }
}

function noOpTelemetry(): Telemetry {
  return {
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
}

function emitMetadata(telemetry: Pick<Telemetry, 'emit'>, event: MetadataEvent): void {
  try {
    telemetry.emit(event)
  } catch {
    // Telemetry remains observational; a sink failure cannot gate the mirror.
  }
}

function failureFromCaught(
  module: ModuleId,
  caught: unknown,
  fallbackCode: string,
  fallbackReason: string,
): BootFailure {
  const code = safeCode(readProperty(caught, 'code'), fallbackCode)
  return { module, errorCode: code, reason: fallbackReason }
}

function failureFromSqlite(value: unknown): BootFailure {
  return failureFromCaught('sqlite', value, 'sqlite_open_failed', 'cause=driver_open_failed')
}

function cloneModules(value: unknown): Record<ModuleId, ModuleStatus> {
  const result = { ...DEFAULT_MODULE_STATUSES } as Record<ModuleId, ModuleStatus>
  if (!isRecord(value)) return result

  for (const module of MODULE_IDS) {
    const status = readProperty(value, module)
    if (typeof status === 'string' && MODULE_STATUSES.has(status as ModuleStatus)) {
      result[module] = status as ModuleStatus
    }
  }
  return result
}

function identityFromInput(
  input: Record<string, unknown>,
  context: Record<string, unknown>,
): IdentityStatus {
  const activeProfileId = readProperty(context, 'activeProfileId')
  if (activeProfileId === 'anonymous') return 'anonymous'
  if (typeof activeProfileId === 'string' && activeProfileId.length > 0) return 'active'

  const identityStatus = readProperty(input, 'identityStatus')
  if (typeof identityStatus === 'string' && IDENTITY_STATUSES.has(identityStatus as IdentityStatus)) {
    return identityStatus as IdentityStatus
  }
  return 'unassigned'
}

function configVersionFromInput(input: Record<string, unknown>): number | null {
  const value = readProperty(input, 'configVersion')
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 ? value : null
}

function projectLastError(value: unknown): AppSnapshot['lastError'] {
  if (!isRecord(value)) return null
  const module = readProperty(value, 'module')
  const errorCode = safeCode(readProperty(value, 'error_code'), 'local_core_failed')
  const time = safeTime(readProperty(value, 'time'))
  if (typeof module !== 'string' || !MODULE_IDS.includes(module as ModuleId) || time === null) return null
  return { module: module as ModuleId, error_code: errorCode, time }
}

function projectMaintenance(value: unknown): MaintenanceInfo | null {
  if (!isRecord(value)) return null
  const code = safeCode(readProperty(value, 'code'), 'local_service_unavailable')
  return { code, detail: code }
}

function contextFromInput(input: Record<string, unknown>): Record<string, unknown> {
  const context = readProperty(input, 'context')
  return isRecord(context) ? context : input
}

export function createStartingSnapshot(metadata: {
  readonly appVersion?: string
  readonly buildCommit?: string
} = {}): AppSnapshot {
  return {
    lifecycle: 'starting',
    appVersion: typeof metadata.appVersion === 'string' ? metadata.appVersion : 'unknown',
    buildCommit: typeof metadata.buildCommit === 'string' ? metadata.buildCommit : 'unknown',
    configVersion: null,
    modules: { ...DEFAULT_MODULE_STATUSES },
    identityStatus: 'unassigned',
    realtimeSessionId: null,
    sessionGeneration: 0,
    lastError: null,
    maintenance: null,
  }
}

export function projectAppSnapshot(input: unknown): AppSnapshot {
  const record = isRecord(input) ? input : {}
  const stateValue = readProperty(record, 'lifecycle') ?? readProperty(record, 'state')
  const lifecycle = typeof stateValue === 'string' && LIFECYCLE_STATES.has(stateValue as LifecycleState)
    ? stateValue as LifecycleState
    : 'starting'
  const context = contextFromInput(record)

  const realtimeSessionId = safeIdentifier(
    readProperty(context, 'realtimeSessionId') ?? readProperty(record, 'realtimeSessionId'),
  )
  const generationValue = readProperty(context, 'sessionGeneration') ?? readProperty(record, 'sessionGeneration')
  const sessionGeneration = typeof generationValue === 'number'
    && Number.isSafeInteger(generationValue)
    && generationValue >= 0
    ? generationValue
    : 0

  const inputModules = readProperty(record, 'modules')
  const modules = cloneModules(inputModules)
  const appVersion = readProperty(record, 'appVersion')
  const buildCommit = readProperty(record, 'buildCommit')

  return {
    lifecycle,
    appVersion: typeof appVersion === 'string' ? appVersion : 'unknown',
    buildCommit: typeof buildCommit === 'string' ? buildCommit : 'unknown',
    configVersion: configVersionFromInput(record),
    modules,
    identityStatus: identityFromInput(record, context),
    realtimeSessionId,
    sessionGeneration,
    lastError: projectLastError(readProperty(record, 'lastError')),
    maintenance: projectMaintenance(readProperty(record, 'maintenance')),
  }
}

function mockOptionsForModule(): MockModuleOptions {
  return { initialStatus: 'not_implemented', outcome: 'success' }
}

function createFallbackRegistry(telemetry: Pick<Telemetry, 'emit'>): ModuleRegistry {
  return {
    getStatus: (module) => DEFAULT_MODULE_STATUSES[module],
    snapshot: () => ({ ...DEFAULT_MODULE_STATUSES }),
    probe: async (module): Promise<ModuleProbeResult> => {
      emitMetadata(telemetry, {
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

function createFallbackActor(telemetry: Pick<Telemetry, 'emit'>): LifecycleActor {
  let state: LifecycleState = 'starting'
  let context: LifecycleContext = {
    activationId: null,
    realtimeSessionId: null,
    sessionGeneration: 0,
    activeProfileId: null,
    lastInteractionAt: null,
    sceneInvocationId: null,
  }
  const listeners = new Set<(snapshot: LifecycleSnapshot) => void>()
  const transitions = LEGAL_TARGETS

  function notify(): void {
    const snapshot = { state, context: { ...context } }
    for (const listener of listeners) {
      try {
        listener(snapshot)
      } catch {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'lifecycle_subscription_failed',
          status: 'failed',
          error_code: 'lifecycle_subscription_failed',
          reason: 'listener_failed',
          source: 'runtime',
        })
      }
    }
  }

  return {
    send(event) {
      const target = transitions[state]?.[event.type]
      if (target === undefined) return
      if (event.type === 'WAKE_DETECTED') {
        context = {
          ...context,
          activationId: event.activationId,
          lastInteractionAt: event.lastInteractionAt,
          sessionGeneration: context.sessionGeneration + 1,
          realtimeSessionId: null,
          activeProfileId: null,
          sceneInvocationId: null,
        }
      } else if (event.type === 'REALTIME_READY') {
        context = { ...context, realtimeSessionId: event.realtimeSessionId }
      } else if (event.type === 'REALTIME_SESSION_REPLACED') {
        context = {
          ...context,
          realtimeSessionId: event.realtimeSessionId,
          sessionGeneration: event.sessionGeneration,
        }
      } else if (event.type === 'CLOUD_FAILED') {
        context = {
          ...context,
          realtimeSessionId: null,
          activeProfileId: null,
          sceneInvocationId: null,
          sessionGeneration: context.sessionGeneration + 1,
        }
      } else if (
        event.type === 'LOCAL_CORE_FAILED'
        || event.type === 'LOCAL_AUDIO_FAILED'
        || event.type === 'MEDIA_CLOSED'
      ) {
        context = { ...context, realtimeSessionId: null, activeProfileId: null, sceneInvocationId: null }
      }
      state = target
      notify()
    },
    getState: () => state,
    getContext: () => ({ ...context }),
    subscribe(callback) {
      listeners.add(callback)
      return { unsubscribe: () => listeners.delete(callback) }
    },
  }
}

function simulatorResult(op: OpStatus, lifecycleEvent?: string): SimulatorResult {
  return lifecycleEvent === undefined ? { op } : { op, lifecycleEvent }
}

function eventStatusForSimulator(command: SimulatorCommand): OpStatus {
  if (command.type === 'camera_result' && command.faces === 'multiple') return 'degraded'
  return command.type === 'scene_result' ? command.status : 'success'
}

function commandType(value: unknown): SimulatorCommand['type'] | null {
  const type = readProperty(value, 'type')
  if (
    type === 'wake'
    || type === 'cloud_failure'
    || type === 'cloud_recovery'
    || type === 'camera_result'
    || type === 'avatar_state'
    || type === 'scene_result'
    || type === 'sqlite_failure'
    || type === 'sleep'
  ) return type
  return null
}

function exactCommandKeys(value: unknown, expected: readonly string[]): boolean {
  if (!isRecord(value)) return false
  try {
    const keys = Reflect.ownKeys(value)
    return keys.length === expected.length
      && keys.every((key) => typeof key === 'string' && expected.includes(key))
      && expected.every((key) => keys.includes(key))
  } catch {
    return false
  }
}

function simulatorCommandOf(value: unknown): SimulatorCommand | null {
  const type = commandType(value)
  if (type === null) return null

  if (
    type === 'wake'
    || type === 'cloud_failure'
    || type === 'cloud_recovery'
    || type === 'sqlite_failure'
    || type === 'sleep'
  ) {
    return exactCommandKeys(value, ['type']) ? value as SimulatorCommand : null
  }

  if (type === 'camera_result') {
    const faces = readProperty(value, 'faces')
    return exactCommandKeys(value, ['type', 'faces'])
      && (faces === 0 || faces === 1 || faces === 'multiple')
      ? value as SimulatorCommand
      : null
  }

  if (type === 'avatar_state') {
    const state = readProperty(value, 'state')
    return exactCommandKeys(value, ['type', 'state'])
      && typeof state === 'string'
      && /^[a-z][a-z0-9_-]{0,31}$/.test(state)
      ? value as SimulatorCommand
      : null
  }

  const sceneId = readProperty(value, 'sceneId')
  const status = readProperty(value, 'status')
  return exactCommandKeys(value, ['type', 'sceneId', 'status'])
    && typeof sceneId === 'string'
    && /^[A-Za-z0-9._:-]{1,64}$/.test(sceneId)
    && typeof status === 'string'
    && (status === 'success' || status === 'degraded' || status === 'failed')
    ? value as SimulatorCommand
    : null
}

function normalizeRealtimeRuntimeCommandDispatchResult(
  value: unknown,
): RealtimeRuntimeCommandDispatchResult {
  const status = readProperty(value, 'status')
  const reason = readProperty(value, 'reason')
  if (status === 'success' && reason === 'runtime_command_delivered') {
    return Object.freeze({ status: 'success', reason: 'runtime_command_delivered' })
  }
  if (
    status === 'failed'
    && (
      reason === 'mirror_window_missing'
      || reason === 'mirror_window_destroyed'
      || reason === 'runtime_command_send_failed'
    )
  ) {
    return Object.freeze({
      status: 'failed',
      reason,
    })
  }
  return Object.freeze({ status: 'failed', reason: 'runtime_command_send_failed' })
}

export function bootSequence(options: BootOptions = {}): BootRuntime {
  const appVersion = options.appVersion ?? 'unknown'
  const buildCommit = options.buildCommit ?? 'unknown'
  const isPackaged = options.isPackaged === true
  const startedAt = Date.now()
  const now = options.now ?? (() => new Date().toISOString())
  const createActivationId = options.createActivationId ?? (() => `activation-${nowValue(now)}`)
  const createRealtimeSessionId = options.createRealtimeSessionId ?? (() => `session-${nowValue(now)}`)
  let activationFailureAfterWake = options.activationFailureAfterWake === true

  let telemetry: Telemetry = noOpTelemetry()
  let actor: LifecycleActor | null = null
  let lifecycleView: BootContextView = {
    state: 'starting',
    context: {
      activationId: null,
      realtimeSessionId: null,
      sessionGeneration: 0,
      activeProfileId: null,
      lastInteractionAt: null,
      sceneInvocationId: null,
    },
  }
  let pendingRealtimeSessionIdentity: Readonly<RealtimeSessionIdentity> | null = null
  let pendingRealtimeRolloverSessionIdentity: Readonly<RealtimeSessionIdentity> | null = null
  let realtimeRolloverTimerHandle: unknown = null
  let realtimeRolloverTimerOwned = false
  let realtimeRolloverTimerToken = 0
  let realtimeIdleTimerHandle: unknown = null
  let realtimeIdleTimerOwned = false
  let realtimeIdleTimerToken = 0
  let realtimePlaybackSessionId: string | null = null
  const realtimeSceneRuns = new Set<string>()
  let activeIdleSeconds = 300
  let recoveryProbeCycle: RecoveryProbeCycle | null = null
  let recoveryProbeCycleToken = 0
  const scheduleRealtimeTimer = options.scheduleRealtimeTimer
    ?? ((callback: () => void, delayMs: number): unknown => setTimeout(callback, delayMs))
  const cancelRealtimeTimer = options.cancelRealtimeTimer
    ?? ((handle: unknown): void => {
      clearTimeout(handle as ReturnType<typeof setTimeout>)
    })
  let modules: Record<ModuleId, ModuleStatus> = { ...DEFAULT_MODULE_STATUSES }
  let configVersion: number | null = null
  let lastError: AppSnapshot['lastError'] = null
  let lastRealtimeRuntimeOutcomeReason: string | null = null
  let maintenance: MaintenanceInfo | null = null
  let resolvedModelSettings: ModelSettingsResolution | null = null
  let publishedAvatarSettings: Readonly<AvatarSessionSettings> | undefined
  const sessionSkills = new Map<string, Readonly<AvatarSkills>>()
  const skillKey = (identity: RealtimeSessionIdentity) => `${identity.realtimeSessionId}:${identity.sessionGeneration}`
  function getAvatarSkillsForRuntime(identity?: RealtimeSessionIdentity): Readonly<AvatarSkills> {
    return identity ? sessionSkills.get(skillKey(identity)) ?? Object.freeze({ imageGeneration: false })
      : Object.freeze(publishedAvatarSettings ? { ...(publishedAvatarSettings.skills ?? DEFAULT_AVATAR_SKILLS) } : { imageGeneration: false })
  }
  let publishedAvatarId = ''
  let publishedConfig: MirrorConfig | null = null
  let publishedControlPhrases: readonly string[] | null = null
  const avatarModels = new Map<string, AvatarModel>()
  function cacheAvatarModels(slots: ConfigSlots): void {
    avatarModels.clear()
    for (const model of [...(slots.draft?.avatarCatalog?.models ?? []), ...(slots.active.avatarCatalog?.models ?? [])]) {
      avatarModels.set(model.id, structuredClone(model))
    }
  }
  function cachePublishedConfig(slots: ConfigSlots): void {
    publishedConfig = structuredClone(slots.active)
    cacheAvatarModels(slots)
    const avatar = slots.active.avatarCatalog?.avatars.find(a => a.id === slots.active.avatarCatalog?.activeAvatarId)
    publishedControlPhrases = Array.isArray(slots.active.spells) && slots.active.wake
      ? Object.freeze([...new Set([...slots.active.spells.map(s => s.phrase), ...(avatar?.spells ?? []).map(s => s.phrase),
        avatar?.sleepPhrase ?? LEGACY_SLEEP_PHRASE, avatar?.wakePhrase ?? slots.active.wake.phrase,
        getMagicWakePhrase(), slots.active.wake.phrase].filter(Boolean))]) : null
  }
  let avatarSwitchInProgress = false
  let rolloverStopping = false
  let activationStopping = false
  let wakeReacquire: Promise<boolean> | null = null
  let maintenanceMode: 'audio' | 'renderer' | 'core' | null = null
  let maintenanceDeadline: unknown = null
  let maintenanceRetry: unknown = null
  let maintenanceRetryUsed = false
  let runtimeStopped = false
  let stopDeadline: unknown = null
  let startDeadline: unknown = null
  let stopReceiptProcessing = false
  const secretRequests = new Set<AbortController>()
  let configService: ConfigService | null = options.configService ?? null
  let sqliteService: SqlitePhaseTestService | null = null
  const realtimeRecoveryUnavailable: Record<string, unknown> = Object.freeze({
    event: 'realtime_recovery_unavailable',
    status: 'failed',
    reason: 'recovery_controller_unavailable',
    source: 'runtime',
  })
  const resolveModelSettings = options.resolveModelSettings ?? defaultResolveModelSettings
  let developerMode: DeveloperModeDecision = resolveDeveloperMode(
    isPackaged,
    options.developerModeOverride,
    () => {},
  )
  const listeners = new Set<(snapshot: AppSnapshot) => void>()
  let current = createStartingSnapshot({ appVersion, buildCommit })

  function notifyListeners(): void {
    for (const listener of listeners) {
      try {
        listener(current)
      } catch {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'snapshot_subscription_failed',
          status: 'failed',
          error_code: 'snapshot_subscription_failed',
          reason: 'listener_failed',
          source: 'runtime',
        })
      }
    }
  }

  function getLastRealtimeRuntimeOutcomeReason(): string | null {
    return lastRealtimeRuntimeOutcomeReason
  }

  function refreshSnapshot(): void {
    current = projectAppSnapshot({
      state: lifecycleView.state,
      context: lifecycleView.context,
      appVersion,
      buildCommit,
      configVersion,
      modules,
      lastError,
      maintenance,
    })
  }

  function attachActor(nextActor: LifecycleActor): void {
    actor = nextActor
    try {
      lifecycleView = { state: actor.getState(), context: actor.getContext() }
    } catch {
      lifecycleView = { state: 'starting', context: lifecycleView.context }
    }
    actor.subscribe((snapshot) => {
      lifecycleView = { state: snapshot.state, context: { ...snapshot.context } }
      refreshSnapshot()
      notifyListeners()
    })
    refreshSnapshot()
  }

  function rememberFailure(failure: BootFailure, failures: BootFailure[]): void {
    failures.push(failure)
    emitMetadata(telemetry, {
      module: failure.module,
      event: 'local_core_failed',
      status: 'failed',
      error_code: failure.errorCode,
      reason: failure.reason,
      source: 'runtime',
    })
    if (lastError === null) {
      lastError = {
        module: failure.module,
        error_code: failure.errorCode,
        time: nowValue(now),
      }
      maintenance = { code: failure.errorCode, detail: failure.reason }
    }
  }

  function emitRealtimeRolloverTimerMetadata(
    status: 'failed' | 'info',
    reason: string,
  ): void {
    emitMetadata(telemetry, {
      module: 'openai',
      event: 'realtime_rollover_timer',
      status,
      reason,
      source: 'runtime',
    })
  }

  function cancelRealtimeRolloverTimer(): void {
    const wasOwned = realtimeRolloverTimerOwned
    const handle = realtimeRolloverTimerHandle
    realtimeRolloverTimerOwned = false
    realtimeRolloverTimerHandle = null
    realtimeRolloverTimerToken += 1
    if (!wasOwned) return

    try {
      cancelRealtimeTimer(handle)
    } catch {
      emitRealtimeRolloverTimerMetadata('failed', 'timer_cancel_failed')
    }
  }

  function cancelRealtimeIdleTimer(): void {
    const owned = realtimeIdleTimerOwned
    const handle = realtimeIdleTimerHandle
    realtimeIdleTimerOwned = false
    realtimeIdleTimerHandle = null
    realtimeIdleTimerToken += 1
    if (!owned) return
    try {
      cancelRealtimeTimer(handle)
    } catch {
      emitMetadata(telemetry, {
        module: 'app', event: 'idle_timer', status: 'failed',
        reason: 'cause=timer_cancel_failed', source: 'runtime',
      })
    }
  }

  function configuredIdleSeconds(): number {
    return activeIdleSeconds
  }

  function armRealtimeIdleTimer(reason: string): void {
    cancelRealtimeIdleTimer()
    if (lifecycleState() !== 'active' || realtimePlaybackSessionId !== null || realtimeSceneRuns.size > 0) return
    const token = realtimeIdleTimerToken + 1
    realtimeIdleTimerToken = token
    realtimeIdleTimerOwned = true
    try {
      realtimeIdleTimerHandle = scheduleRealtimeTimer(() => {
        if (!realtimeIdleTimerOwned || realtimeIdleTimerToken !== token) return
        realtimeIdleTimerOwned = false
        realtimeIdleTimerHandle = null
        void stopRealtime('idle_timeout').catch(() => undefined)
      }, configuredIdleSeconds() * 1_000)
      emitMetadata(telemetry, {
        module: 'app', event: 'idle_timer', status: 'info',
        reason: `reset=${reason};duration_seconds=${configuredIdleSeconds()}`,
        source: 'runtime',
      })
    } catch {
      realtimeIdleTimerOwned = false
      realtimeIdleTimerHandle = null
      emitMetadata(telemetry, {
        module: 'app', event: 'idle_timer', status: 'failed',
        reason: 'cause=timer_schedule_failed', source: 'runtime',
      })
    }
  }

  function noteSceneActivity(kind: 'started' | 'finished', runId: string): void {
    if (kind === 'started') {
      if (lifecycleState() !== 'active' && lifecycleState() !== 'activating') return
      realtimeSceneRuns.add(runId)
      cancelRealtimeIdleTimer()
      emitMetadata(telemetry, { module: 'app', event: 'idle_timer', status: 'info', reason: 'paused=scene_playback', source: 'runtime' })
    } else if (realtimeSceneRuns.delete(runId)) {
      armRealtimeIdleTimer('scene_finished')
    }
  }

  function noteRealtimeActivity(
    kind: 'user_turn' | 'assistant_playback' | 'assistant_playback_started',
    sessionId?: string,
  ): void {
    const identity = lifecycleState() === 'activating'
      ? pendingRealtimeSessionIdentity
      : authoritativeRealtimeSessionIdentity()
    if (sessionId !== undefined && sessionId !== identity?.realtimeSessionId
      && sessionId !== pendingRealtimeRolloverSessionIdentity?.realtimeSessionId) {
      emitMetadata(telemetry, { module: 'app', event: 'idle_timer', status: 'info', reason: 'ignored=stale_session_activity', source: 'runtime' })
      return
    }
    if (kind === 'assistant_playback_started') {
      if (sessionId === undefined || (lifecycleState() !== 'active' && lifecycleState() !== 'activating')) return
      realtimePlaybackSessionId = sessionId
      cancelRealtimeIdleTimer()
      emitMetadata(telemetry, { module: 'app', event: 'idle_timer', status: 'info', reason: 'paused=assistant_playback', source: 'runtime' })
      return
    }
    if (kind === 'assistant_playback') {
      if (sessionId === undefined || (realtimePlaybackSessionId !== null && sessionId !== realtimePlaybackSessionId)) return
      realtimePlaybackSessionId = null
    }
    if (lifecycleState() === 'active') armRealtimeIdleTimer(kind)
  }

  function authoritativeRealtimeSessionIdentity(): Readonly<RealtimeSessionIdentity> | null {
    const { realtimeSessionId, sessionGeneration } = lifecycleView.context
    const safeRealtimeSessionId = safeIdentifier(realtimeSessionId)
    if (
      safeRealtimeSessionId === null
      || !Number.isSafeInteger(sessionGeneration)
      || sessionGeneration < 0
    ) {
      return null
    }
    return Object.freeze({
      realtimeSessionId: safeRealtimeSessionId,
      sessionGeneration,
    })
  }

  function armRealtimeRolloverTimer(): void {
    cancelRealtimeRolloverTimer()
    if (lifecycleState() !== 'active' || authoritativeRealtimeSessionIdentity() === null) {
      emitRealtimeRolloverTimerMetadata('info', 'timer_arm_requires_active')
      return
    }

    const token = realtimeRolloverTimerToken + 1
    realtimeRolloverTimerToken = token
    realtimeRolloverTimerOwned = true
    const callback = (): void => {
      if (!realtimeRolloverTimerOwned || realtimeRolloverTimerToken !== token) return
      void rolloverAtSafeBoundary().catch(() => {
        emitRealtimeRolloverTimerMetadata('failed', 'timer_callback_failed')
      })
    }

    let handle: unknown
    try {
      handle = scheduleRealtimeTimer(callback, REALTIME_ROLLOVER_AFTER_MS)
    } catch {
      if (realtimeRolloverTimerToken === token) {
        realtimeRolloverTimerOwned = false
        realtimeRolloverTimerHandle = null
        realtimeRolloverTimerToken += 1
      }
      emitRealtimeRolloverTimerMetadata('failed', 'timer_schedule_failed')
      return
    }

    if (realtimeRolloverTimerToken !== token || !realtimeRolloverTimerOwned) {
      try {
        cancelRealtimeTimer(handle)
      } catch {
        emitRealtimeRolloverTimerMetadata('failed', 'timer_cancel_failed')
      }
      return
    }
    realtimeRolloverTimerHandle = handle
  }

  function sendLifecycle(event: LifecycleEvent): boolean {
    if (runtimeStopped) return false
    if (event.type === 'WAKE_DETECTED' && options.operatorLoopActive?.()) {
      emitMetadata(telemetry, { module: 'app', event: 'wake_deferred', status: 'info', reason: 'operator_loop_active', source: 'runtime' })
      return false
    }
    if (event.type === 'WAKE_DETECTED' && avatarSwitchInProgress) {
      emitMetadata(telemetry, { module: 'avatar', event: 'wake_deferred', status: 'info', reason: 'avatar_switch_in_progress', source: 'runtime' })
      return false
    }
    const clearsPendingIdentity = event.type === 'REALTIME_READY'
      || event.type === 'CLOUD_FAILED'
      || event.type === 'LOCAL_AUDIO_FAILED'
      || event.type === 'LOCAL_CORE_FAILED'
      || event.type === 'MEDIA_CLOSED'
    const clearsRollover = event.type === 'CLOUD_FAILED'
      || event.type === 'LOCAL_AUDIO_FAILED'
      || event.type === 'LOCAL_CORE_FAILED'
      || event.type === 'MEDIA_CLOSED'
      || event.type === 'SLEEP_REQUESTED'
      || event.type === 'IDLE_TIMEOUT'
    if (clearsPendingIdentity) pendingRealtimeSessionIdentity = null
    if (clearsRollover) {
      realtimeSceneRuns.clear()
      realtimePlaybackSessionId = null
      pendingRealtimeRolloverSessionIdentity = null
      cancelRealtimeRolloverTimer()
      cancelRealtimeIdleTimer()
    }
    if (actor === null) return false
    try {
      actor.send(event)
      try {
        lifecycleView = { state: actor.getState(), context: actor.getContext() }
      } catch {
        // The actor already emitted its own stable transition; keep the last view.
      }
      if (recoveryProbeCycle !== null && lifecycleView.state !== 'offlineLoop') {
        cancelRecoveryProbeCycle()
      }
      if (lifecycleView.state === 'maintenance' && event.type === 'LOCAL_CORE_FAILED') {
        beginMaintenanceRecovery(event.errorCode === 'mirror_renderer_gone' ? 'renderer' : 'core')
      }
      refreshSnapshot()
      return true
    } catch {
      emitMetadata(telemetry, {
        module: 'app',
        event: 'lifecycle_send_failed',
        status: 'failed',
        error_code: 'lifecycle_send_failed',
        reason: `event=${event.type};cause=send_failed`,
        source: 'runtime',
      })
      return false
    }
  }

  function lifecycleState(): LifecycleState {
    try {
      return actor?.getState() ?? lifecycleView.state
    } catch {
      return lifecycleView.state
    }
  }

  function emitRecoveryProbeMetadata(
    status: 'success' | 'failed' | 'info',
    reason: string,
  ): void {
    emitMetadata(telemetry, {
      module: 'openai',
      event: 'recovery_probe',
      status,
      reason,
      source: 'runtime',
    })
  }

  function emitRecoveryDormantMetadata(
    status: 'success' | 'failed',
    reason: string,
  ): void {
    emitMetadata(telemetry, {
      module: 'openai',
      event: 'recovery_dormant',
      status,
      reason,
      source: 'runtime',
    })
  }

  function cancelRecoveryProbeCycle(): void {
    const cycle = recoveryProbeCycle
    if (cycle === null) return

    recoveryProbeCycle = null
    cycle.abort.abort()
    recoveryProbeCycleToken += 1
    for (const timer of cycle.timers) {
      try {
        cancelRealtimeTimer(timer.handle)
      } catch {
        emitRecoveryProbeMetadata(
          'failed',
          `probe_delay_ms=${timer.delayMs};cause=timer_cancel_failed`,
        )
      }
    }
  }

  function isCurrentRecoveryProbeCycle(cycle: RecoveryProbeCycle): boolean {
    return recoveryProbeCycle === cycle
      && recoveryProbeCycleToken === cycle.token
      && lifecycleState() === 'offlineLoop'
  }

  function finishRecoveryProbeCycle(
    cycle: RecoveryProbeCycle,
    reason: string,
  ): void {
    if (!isCurrentRecoveryProbeCycle(cycle)) return
    if (wakeReacquire !== null) {
      void wakeReacquire.then(acquired => {
        if (acquired && isCurrentRecoveryProbeCycle(cycle)) finishRecoveryProbeCycle(cycle, reason)
      })
      return
    }

    cancelRecoveryProbeCycle()
    if (!sendLifecycle({ type: 'RECOVERY_PASSED' })) {
      emitRecoveryDormantMetadata('failed', 'cause=recovery_transition_failed')
      refreshSnapshot()
      notifyListeners()
      return
    }

    lastError = null
    maintenance = null
    refreshSnapshot()
    notifyListeners()
    emitRecoveryDormantMetadata('success', reason)
  }

  function settleRecoveryProbe(
    cycle: RecoveryProbeCycle,
    timer: RecoveryProbeTimer,
    succeeded: boolean,
  ): void {
    if (!isCurrentRecoveryProbeCycle(cycle)) return

    emitRecoveryProbeMetadata(
      succeeded ? 'success' : 'failed',
      `probe_delay_ms=${timer.delayMs};cause=${succeeded ? 'probe_succeeded' : 'probe_failed'}`,
    )
    if (succeeded) {
      finishRecoveryProbeCycle(cycle, 'recovery_probe_succeeded')
      return
    }
    if (cycle.terminalTimer === timer) {
      finishRecoveryProbeCycle(cycle, 'recovery_probes_exhausted')
    }
  }

  function runRecoveryProbe(cycle: RecoveryProbeCycle, timer: RecoveryProbeTimer): void {
    if (!isCurrentRecoveryProbeCycle(cycle) || timer.fired) return
    timer.fired = true

    const activeModelSettings = resolvedModelSettings?.active
    if (
      options.clientSecretBroker === undefined
      || activeModelSettings === undefined
      || typeof activeModelSettings.realtimeDialogue !== 'string'
      || activeModelSettings.realtimeDialogue.length === 0
    ) {
      settleRecoveryProbe(cycle, timer, false)
      return
    }

    let issueResult: PromiseLike<unknown>
    try {
      const broker = options.clientSecretBroker
      const modelId = activeModelSettings.realtimeDialogue
      const signal = cycle.abort.signal
      issueResult = modelId === LIVE_CONFIG.model
        ? broker.probeModelAvailability({ modelId, signal }).then(result => {
          if (result.status !== 'available' || signal.aborted) throw Error('live_session_model_unavailable')
          return broker.issue({ modelId: LIVE_CONFIG.cueModel, signal })
        })
        : broker.issue({ modelId, signal })
    } catch {
      settleRecoveryProbe(cycle, timer, false)
      return
    }

    void Promise.resolve(issueResult).then(
      () => settleRecoveryProbe(cycle, timer, true),
      () => settleRecoveryProbe(cycle, timer, false),
    )
  }

  function startRecoveryProbeCycle(): void {
    if (options.operatorLoopActive?.()) { cancelRecoveryProbeCycle(); return }
    const state = lifecycleState()
    if (state !== 'offlineLoop') {
      emitRecoveryProbeMetadata('info', `state=${state};cause=not_offline_loop`)
      return
    }
    if (recoveryProbeCycle !== null) {
      emitRecoveryProbeMetadata('info', 'cause=duplicate_schedule')
      return
    }

    const cycle: RecoveryProbeCycle = {
      abort: new AbortController(),
      token: recoveryProbeCycleToken + 1,
      timers: [],
      terminalTimer: null,
    }
    recoveryProbeCycleToken = cycle.token
    recoveryProbeCycle = cycle

    for (const delayMs of RECOVERY_PROBE_DELAYS_MS) {
      if (!isCurrentRecoveryProbeCycle(cycle)) return

      const timer: RecoveryProbeTimer = {
        delayMs,
        handle: null,
        fired: false,
      }
      try {
        timer.handle = scheduleRealtimeTimer(
          () => runRecoveryProbe(cycle, timer),
          delayMs,
        )
      } catch {
        emitRecoveryProbeMetadata(
          'failed',
          `probe_delay_ms=${delayMs};cause=timer_schedule_failed`,
        )
        continue
      }

      if (!isCurrentRecoveryProbeCycle(cycle)) {
        try {
          cancelRealtimeTimer(timer.handle)
        } catch {
          emitRecoveryProbeMetadata(
            'failed',
            `probe_delay_ms=${delayMs};cause=timer_cancel_failed`,
          )
        }
        return
      }
      cycle.timers.push(timer)
      cycle.terminalTimer = timer
    }

    if (!isCurrentRecoveryProbeCycle(cycle)) return
    if (cycle.timers.length === 0) {
      finishRecoveryProbeCycle(cycle, 'recovery_probes_unavailable')
    }
  }

  function emitRealtimeRuntimeResult(
    operation: string,
    status: 'success' | 'failed' | 'ignored',
    reason: string,
  ): Record<string, unknown> {
    const result = Object.freeze({ status, reason })
    emitMetadata(telemetry, {
      module: 'openai',
      event: `realtime_runtime_${safeCode(operation, 'unknown')}`,
      status: status === 'success' ? 'success' : status === 'failed' ? 'failed' : 'info',
      reason,
      source: 'runtime',
    })
    return result
  }

  function recordRealtimeStartFailure(): void {
    cancelStartDeadline()
    pendingRealtimeSessionIdentity = null
    pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    sendLifecycle({ type: 'CLOUD_FAILED', errorCode: 'realtime_runtime_start_failed' })
    lastError = {
      module: 'openai',
      error_code: 'realtime_runtime_start_failed',
      time: nowValue(now),
    }
    maintenance = null
    refreshSnapshot()
    notifyListeners()
    if (lifecycleState() === 'offlineLoop') startRecoveryProbeCycle()
    reacquireWakeAfterCloudFailure()
  }

  function recordRealtimeStopFailure(): void {
    cancelStopDeadline()
    pendingRealtimeSessionIdentity = null
    pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    sendLifecycle({ type: 'LOCAL_AUDIO_FAILED', errorCode: 'realtime_runtime_stop_failed' })
    lastError = {
      module: 'audio',
      error_code: 'realtime_runtime_stop_failed',
      time: nowValue(now),
    }
    maintenance = {
      code: 'realtime_runtime_stop_failed',
      detail: 'cause=renderer_outcome_failed',
    }
    refreshSnapshot()
    notifyListeners()
    beginMaintenanceRecovery('audio')
  }

  function recordRealtimeRolloverFailure(): void {
    pendingRealtimeSessionIdentity = null
    pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    // The renderer may still own the old private session. Require its explicit
    // stop receipt before OfflineLoop or any wake acquisition.
    rolloverStopping = true
    sendLifecycle({ type: 'SLEEP_REQUESTED' })
    lastError = {
      module: 'openai',
      error_code: 'realtime_runtime_rollover_failed',
      time: nowValue(now),
    }
    maintenance = null
    refreshSnapshot()
    notifyListeners()
    dispatchStopForRecovery()
  }

  function recordRealtimeActivationTimeout(): void {
    cancelStartDeadline()
    pendingRealtimeSessionIdentity = pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    activationStopping = true
    lastRealtimeRuntimeOutcomeReason = 'realtime_activation_timeout'
    lastError = { module: 'openai', error_code: 'realtime_activation_timeout', time: nowValue(now) }
    maintenance = null
    emitMetadata(telemetry, { module: 'openai', event: 'realtime_activation_timeout', status: 'degraded',
      reason: 'cause=activation_deadline_expired;awaiting=renderer_stop_receipt', source: 'runtime' })
    refreshSnapshot()
    notifyListeners()
    // Activation may still own renderer tracks. Keep wake closed until its
    // stop receipt; only a failed stop is a microphone handoff failure.
    dispatchStopForRecovery()
  }

  function cancelStopDeadline(): void {
    if (stopDeadline !== null) cancelRealtimeTimer(stopDeadline)
    stopDeadline = null
  }
  function cancelStartDeadline(): void {
    if (startDeadline !== null) cancelRealtimeTimer(startDeadline)
    startDeadline = null
  }
  function dispatchStopForRecovery(): void {
    cancelStopDeadline()
    try {
      const result = options.dispatchRealtimeRuntimeCommand?.({ operation: 'stop', reason: 'manual_stop' })
      if (result?.status !== 'success') { recordRealtimeStopFailure(); return }
      stopDeadline = scheduleRealtimeTimer(() => {
        stopDeadline = null
        if (!runtimeStopped) recordRealtimeStopFailure()
      }, 15_000)
    } catch { recordRealtimeStopFailure() }
  }

  function cancelMaintenanceRecovery(): void {
    if (maintenanceDeadline !== null) cancelRealtimeTimer(maintenanceDeadline)
    if (maintenanceRetry !== null) cancelRealtimeTimer(maintenanceRetry)
    maintenanceDeadline = maintenanceRetry = null
    maintenanceMode = null
  }
  function beginMaintenanceRecovery(mode: 'audio' | 'renderer' | 'core'): void {
    if (runtimeStopped) return
    if (maintenanceMode !== null) {
      if (mode !== 'core' || maintenanceMode === 'core') return
      cancelMaintenanceRecovery()
    }
    maintenanceMode = mode
    emitMetadata(telemetry, { module: 'app', event: 'maintenance_recovery', status: 'degraded',
      reason: mode === 'core' ? 'cause=core_fault_requires_operator_repair' : `cause=${mode}_owner_failed`, source: 'runtime' })
    // Invalid config/storage cannot be repaired by repeatedly restarting. Keep
    // the Console available; renderer and audio ownership retain bounded recovery.
    if (mode === 'core' || options.onFatalFailure === undefined) return
    try {
      maintenanceDeadline = scheduleRealtimeTimer(() => {
        maintenanceDeadline = null
        if (!runtimeStopped && maintenanceMode !== null) options.onFatalFailure?.('maintenance_recovery_exhausted')
      }, 15_000)
      if (mode === 'audio' && !maintenanceRetryUsed && options.rebuildWakeOwner) {
        maintenanceRetryUsed = true
        maintenanceRetry = scheduleRealtimeTimer(() => {
          maintenanceRetry = null
          if (!runtimeStopped && maintenanceMode === 'audio') dispatchStopForRecovery()
        }, 1000)
      }
    } catch { options.onFatalFailure('maintenance_recovery_timer_failed') }
  }
  async function finishMaintenanceRecovery(rebuild: boolean): Promise<void> {
    const mode = maintenanceMode
    try {
      if (rebuild && (await options.rebuildWakeOwner?.())?.status !== 'success') return
      if (runtimeStopped || mode === null || maintenanceMode !== mode) return
      if (!await acquireWakeSafely()) return
      if (runtimeStopped || maintenanceMode !== mode) return
      cancelMaintenanceRecovery()
      rolloverStopping = false
      activationStopping = false
      sendLifecycle({ type: 'RETRY_STARTUP' })
      sendLifecycle({ type: 'LOCAL_READY' })
      lastError = null
      maintenance = null
      refreshSnapshot()
      notifyListeners()
      emitMetadata(telemetry, { module: 'app', event: 'maintenance_recovery', status: 'success',
        reason: 'owner_rebuild_succeeded', source: 'runtime' })
    } catch {
      emitMetadata(telemetry, { module: 'app', event: 'maintenance_recovery', status: 'failed',
        reason: 'owner_rebuild_failed', source: 'runtime' })
    }
  }
  function handleMirrorRendererGone(): void {
    if (runtimeStopped) return
    if (maintenanceMode === 'core') {
      emitMetadata(telemetry, { module: 'app', event: 'renderer_recovery_deferred', status: 'degraded',
        reason: 'cause=core_fault_requires_operator_repair', source: 'runtime' })
      return
    }
    cancelStopDeadline()
    cancelStartDeadline()
    for (const request of secretRequests) request.abort()
    pendingRealtimeSessionIdentity = pendingRealtimeRolloverSessionIdentity = null
    rolloverStopping = false
    activationStopping = false
    sendLifecycle({ type: 'LOCAL_CORE_FAILED', errorCode: 'mirror_renderer_gone' })
    lastError = { module: 'app', error_code: 'mirror_renderer_gone', time: nowValue(now) }
    maintenance = { code: 'mirror_renderer_gone', detail: 'cause=renderer_process_gone' }
    if (maintenanceMode !== null) cancelMaintenanceRecovery()
    beginMaintenanceRecovery('renderer')
    refreshSnapshot()
    notifyListeners()
  }
  async function handleMirrorRendererReady(): Promise<void> {
    await ready
    if (maintenanceMode === 'renderer' && !runtimeStopped) await finishMaintenanceRecovery(false)
  }

  let readySettled = false
  const ready = (async () => {
    const failures: BootFailure[] = []
    let configSlots: ConfigSlots | undefined

    try {
      const factory = options.createTelemetry ?? (() => defaultCreateTelemetry({
        directory: options.telemetryDirectory ?? join(process.cwd(), 'telemetry'),
      }))
      const createdTelemetry = factory()
      if (isRecord(createdTelemetry) && typeof readProperty(createdTelemetry, 'then') === 'function') {
        telemetry = await createdTelemetry
      } else {
        telemetry = createdTelemetry as Telemetry
      }
    } catch (caught) {
      telemetry = noOpTelemetry()
      rememberFailure(
        failureFromCaught('telemetry', caught, 'telemetry_create_failed', 'cause=create_failed'),
        failures,
      )
    }

    developerMode = resolveDeveloperMode(
      isPackaged,
      options.developerModeOverride,
      (event) => emitMetadata(telemetry, event),
    )

    const createdConfigService: ConfigService | null = options.configService ?? (() => {
      try {
        return defaultCreateConfigService({
          configDir: options.configDir ?? join(process.cwd(), 'config'),
          defaultConfigPath: options.defaultConfigPath ?? join(process.cwd(), 'config', 'default.json'),
          events: telemetry,
        })
      } catch {
        return null
      }
    })()
    configService = createdConfigService
    const configInitializer: Pick<ConfigService, 'initialize'> = createdConfigService ?? {
      initialize: async () => {
        throw new Error('config_service_create_failed')
      },
    }

    try {
      configSlots = await configInitializer.initialize()
      cachePublishedConfig(configSlots)
      const configuredIdle = readProperty(readProperty(configSlots, 'active'), 'idleSeconds')
      if (typeof configuredIdle === 'number' && Number.isSafeInteger(configuredIdle) && configuredIdle > 0) {
        activeIdleSeconds = configuredIdle
      }
      const activeVersion = readProperty(readProperty(configSlots, 'active'), 'configVersion')
      if (typeof activeVersion === 'number' && Number.isSafeInteger(activeVersion) && activeVersion >= 1) {
        configVersion = activeVersion
      }
    } catch (caught) {
      rememberFailure(
        failureFromCaught('config', caught, 'config_read_failed', 'operation=initialize;cause=read_failed'),
        failures,
      )
    }

    try {
      resolvedModelSettings = await Promise.resolve(resolveModelSettings(configSlots ?? ({} as ConfigSlots)))
      if (configSlots?.active?.persona) publishedAvatarSettings = avatarSessionSettings(configSlots.active)
      publishedAvatarId = configSlots?.active?.avatarCatalog?.activeAvatarId ?? ''
      const activeVersion = resolvedModelSettings.active.configVersion
      if (Number.isSafeInteger(activeVersion) && activeVersion >= 1) configVersion = activeVersion
    } catch (caught) {
      rememberFailure(
        failureFromCaught('config', caught, 'model_settings_invalid_config', 'operation=resolve;cause=invalid_config'),
        failures,
      )
    }

    const openSqlite = options.openSqlite ?? (() => defaultOpenSqlite({
      dbPath: options.sqlitePath ?? join(process.cwd(), 'mirror.sqlite'),
      telemetry,
    }))
    try {
      const opened = await Promise.resolve(openSqlite())
      if (isRecord(opened) && readProperty(opened, 'ok') === false) {
        const failure = failureFromSqlite(readProperty(opened, 'error'))
        rememberFailure(failure, failures)
      } else if (isRecord(opened) && readProperty(opened, 'ok') === true) {
        const value = readProperty(opened, 'value')
        if (isRecord(value)) sqliteService = value as unknown as SqlitePhaseTestService
        else rememberFailure(
          { module: 'sqlite', errorCode: 'sqlite_open_failed', reason: 'cause=invalid_result' },
          failures,
        )
      } else if (isRecord(opened)) {
        sqliteService = opened as unknown as SqlitePhaseTestService
      } else {
        rememberFailure(
          { module: 'sqlite', errorCode: 'sqlite_open_failed', reason: 'cause=invalid_result' },
          failures,
        )
      }
    } catch (caught) {
      rememberFailure(failureFromSqlite(caught), failures)
    }

    let mockFactory: ModuleMockFactory | null = null
    try {
      const createMockModuleFactory = options.createMockModuleFactory ?? defaultCreateMockModuleFactory
      mockFactory = createMockModuleFactory()
    } catch (caught) {
      rememberFailure(
        failureFromCaught('app', caught, 'module_mock_factory_failed', 'cause=create_failed'),
        failures,
      )
    }

    let registry: ModuleRegistry
    try {
      const adapters = [] as Array<ReturnType<ModuleMockFactory['create']>>
      if (mockFactory !== null) {
        for (const module of PROBED_MODULES) {
          try {
            adapters.push(mockFactory.create(module, mockOptionsForModule()))
          } catch (caught) {
            rememberFailure(
              failureFromCaught('app', caught, 'module_adapter_create_failed', 'cause=create_failed'),
              failures,
            )
          }
        }
      }
      const createModuleRegistry = options.createModuleRegistry ?? defaultCreateModuleRegistry
      registry = createModuleRegistry({
        events: telemetry as ModuleEventSink,
        source: 'runtime',
        adapters,
      })
    } catch (caught) {
      rememberFailure(
        failureFromCaught('app', caught, 'module_registry_create_failed', 'cause=create_failed'),
        failures,
      )
      registry = createFallbackRegistry(telemetry)
    }

    const probedStatuses: Partial<Record<ModuleId, ModuleStatus>> = {}
    for (const module of PROBED_MODULES) {
      try {
        const result = await registry.probe(module)
        const status = readProperty(result, 'status')
        if (typeof status === 'string' && MODULE_STATUSES.has(status as ModuleStatus)) {
          probedStatuses[module] = status as ModuleStatus
        }
      } catch (caught) {
        const failure = failureFromCaught('app', caught, 'module_probe_failed', `module=${module};cause=probe_failed`)
        emitMetadata(telemetry, {
          module,
          event: 'module_probe',
          status: 'failed',
          error_code: failure.errorCode,
          reason: failure.reason,
          source: 'runtime',
        })
      }
    }

    if (options.offlineLoopAssetPath !== undefined) {
      const assetResult = preflightOfflineLoopAsset({
        assetPath: options.offlineLoopAssetPath,
        emit: (event) => emitMetadata(telemetry, {
          module: event.module,
          event: event.event,
          status: event.status,
          reason: event.reason,
          source: event.source,
        }),
      })
      if (assetResult.status === 'unavailable') {
        failures.push({
          module: 'app',
          errorCode: assetResult.reason,
          reason: assetResult.reason,
        })
      }
    }

    try {
      modules = cloneModules(registry.snapshot())
    } catch {
      modules = { ...DEFAULT_MODULE_STATUSES }
    }
    for (const module of PROBED_MODULES) {
      const status = probedStatuses[module]
      if (status !== undefined) modules[module] = status
    }
    modules.telemetry = 'ready'
    modules.config = failures.some((failure) => failure.module === 'config') ? 'failed' : 'ready'
    modules.sqlite = sqliteService === null ? 'failed' : 'ready'
    refreshSnapshot()

    let createdActor: LifecycleActor | null = null
    try {
      const createLifecycleActor = options.createLifecycleActor ?? defaultCreateLifecycleActor
      createdActor = createLifecycleActor({ telemetry })
    } catch (caught) {
      rememberFailure(
        failureFromCaught('app', caught, 'lifecycle_create_failed', 'cause=create_failed'),
        failures,
      )
      try {
        createdActor = defaultCreateLifecycleActor({ telemetry })
      } catch {
        createdActor = createFallbackActor(telemetry)
      }
    }
    attachActor(createdActor)

    const firstFailure = failures[0]
    if (firstFailure === undefined) {
      // A crash may arrive before boot has attached its lifecycle actor.
      // Keep authority closed until the replacement renderer is ready.
      sendLifecycle(maintenanceMode === 'renderer'
        ? { type: 'LOCAL_CORE_FAILED', errorCode: 'mirror_renderer_gone' }
        : { type: 'LOCAL_READY' })
    } else {
      if (maintenanceMode === 'renderer') cancelMaintenanceRecovery()
      maintenance = { code: firstFailure.errorCode, detail: firstFailure.reason }
      lastError = {
        module: firstFailure.module,
        error_code: firstFailure.errorCode,
        time: nowValue(now),
      }
      sendLifecycle({ type: 'LOCAL_CORE_FAILED', errorCode: firstFailure.errorCode })
    }
    refreshSnapshot()
    notifyListeners()
  })().catch(() => {
    // The bounded boot promise never rejects into the renderer. The actor path above
    // maps expected failures; this final guard retains a visible local failure state.
    const failure: BootFailure = {
      module: 'app',
      errorCode: 'boot_sequence_failed',
      reason: 'cause=unexpected_boot_failure',
    }
    if (lastError === null) {
      lastError = { module: failure.module, error_code: failure.errorCode, time: nowValue(now) }
      maintenance = { code: failure.errorCode, detail: failure.reason }
    }
    if (actor !== null) sendLifecycle({ type: 'LOCAL_CORE_FAILED', errorCode: failure.errorCode })
    else {
      lifecycleView = { state: 'maintenance', context: lifecycleView.context }
      refreshSnapshot()
      notifyListeners()
    }
  })
  void ready.then(() => {
    readySettled = true
    if (lifecycleState() === 'maintenance' && maintenanceMode === null) beginMaintenanceRecovery('core')
  })

  const phaseTestsReader: PhaseTestRecordReader = {
    read() {
      const service = sqliteService
      if (service === null) return []
      try {
        const result = service.readPhaseTestRecords('0')
        if (result.ok) return result.value
      } catch {
        // The Console phase-test controller maps this stable reader failure to metadata.
      }
      throw new Error('sqlite_phase_record_read_failed')
    },
  }

  function appendPhaseTestRecord(record: unknown): Result<void, SqliteFailure> {
    const service = sqliteService
    if (service === null) {
      return {
        ok: false,
        error: {
          code: 'sqlite_phase_record_write_failed',
          reason: 'transaction_failed',
        },
      }
    }
    try {
      return service.appendPhaseTestRecord(record)
    } catch {
      return {
        ok: false,
        error: {
          code: 'sqlite_phase_record_write_failed',
          reason: 'transaction_failed',
        },
      }
    }
  }

  let shutdownPromise: Promise<void> | null = null
  async function shutdown(): Promise<void> {
    if (shutdownPromise !== null) return shutdownPromise

    runtimeStopped = true
    cancelStopDeadline()
    cancelStartDeadline()
    cancelMaintenanceRecovery()
    for (const request of secretRequests) request.abort()
    pendingRealtimeSessionIdentity = null
    activationStopping = false
    lastRealtimeRuntimeOutcomeReason = null
    pendingRealtimeRolloverSessionIdentity = null
    realtimePlaybackSessionId = null
    realtimeSceneRuns.clear()
    cancelRecoveryProbeCycle()
    cancelRealtimeRolloverTimer()
    cancelRealtimeIdleTimer()
    shutdownPromise = (async () => {
      try {
        await ready
      } catch {
        // The bounded boot promise already maps failures to a visible state.
      }

      try {
        await telemetry.flush()
      } catch {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'telemetry_flush_failed',
          status: 'failed',
          error_code: 'telemetry_flush_failed',
          reason: 'cause=flush_failed',
          source: 'runtime',
        })
      }

      try {
        await telemetry.close()
      } catch {
        // Telemetry is supplementary; close failure cannot gate SQLite cleanup.
      }

      try {
        sqliteService?.close()
      } catch {
        // SQLite close failures are represented by its stable service result/event.
      }
    })()
    return shutdownPromise
  }

  async function handleSimulator(command: unknown): Promise<SimulatorResult> {
    await ready
    const typedCommand = simulatorCommandOf(command)
    const type = typedCommand?.type ?? null
    if (typedCommand === null || type === null) {
      emitMetadata(telemetry, {
        module: 'app',
        event: 'simulator_command_ignored',
        status: 'info',
        reason: 'command=unknown;cause=invalid_command',
        source: 'simulator',
      })
      return simulatorResult('failed')
    }

    const currentState = actor?.getState() ?? lifecycleView.state
    if (type === 'wake') {
      if (currentState !== 'dormant') {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'simulator_command_ignored',
          status: 'info',
          reason: `state=${currentState};command=wake;cause=not_dormant`,
          source: 'simulator',
        })
        return simulatorResult('degraded')
      }
      const activationId = createActivationId()
      const lastInteractionAt = nowValue(now)
      if (!sendLifecycle({ type: 'WAKE_DETECTED', activationId, lastInteractionAt })) {
        return simulatorResult('failed')
      }
      if (activationFailureAfterWake) {
        activationFailureAfterWake = false
        lastRealtimeRuntimeOutcomeReason = null
        if (!sendLifecycle({ type: 'CLOUD_FAILED', errorCode: 'cloud_unavailable' })) {
          return simulatorResult('failed')
        }
        lastError = {
          module: 'openai',
          error_code: 'cloud_unavailable',
          time: nowValue(now),
        }
        refreshSnapshot()
        return simulatorResult('degraded', 'CLOUD_FAILED')
      }
      const realtimeSessionId = createRealtimeSessionId()
      if (!sendLifecycle({ type: 'REALTIME_READY', realtimeSessionId })) {
        return simulatorResult('failed')
      }
      lastError = null
      maintenance = null
      refreshSnapshot()
      return simulatorResult('success', 'REALTIME_READY')
    }

    if (type === 'cloud_failure') {
      const accepted = currentState === 'activating' || currentState === 'active'
      if (!accepted) {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'simulator_command_ignored',
          status: 'info',
          reason: `state=${currentState};command=cloud_failure;cause=not_active`,
          source: 'simulator',
        })
        return simulatorResult('degraded')
      }
      lastRealtimeRuntimeOutcomeReason = null
      if (!sendLifecycle({ type: 'CLOUD_FAILED', errorCode: 'cloud_unavailable' })) {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'simulator_command_ignored',
          status: 'info',
          reason: `state=${currentState};command=cloud_failure;cause=not_active`,
          source: 'simulator',
        })
        return simulatorResult('degraded')
      }
      lastError = {
        module: 'openai',
        error_code: 'cloud_unavailable',
        time: nowValue(now),
      }
      refreshSnapshot()
      return simulatorResult('success', 'CLOUD_FAILED')
    }

    if (type === 'cloud_recovery') {
      if (currentState !== 'offlineLoop' || !sendLifecycle({ type: 'RECOVERY_PASSED' })) {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'simulator_command_ignored',
          status: 'info',
          reason: `state=${currentState};command=cloud_recovery;cause=not_offline_loop`,
          source: 'simulator',
        })
        return simulatorResult('degraded')
      }
      lastError = null
      maintenance = null
      refreshSnapshot()
      return simulatorResult('success', 'RECOVERY_PASSED')
    }

    if (type === 'sqlite_failure') {
      lastError = { module: 'sqlite', error_code: 'sqlite_open_failed', time: nowValue(now) }
      maintenance = { code: 'sqlite_open_failed', detail: 'cause=simulator_failure' }
      if (!sendLifecycle({ type: 'LOCAL_CORE_FAILED', errorCode: 'sqlite_open_failed' })) {
        return simulatorResult('failed')
      }
      refreshSnapshot()
      return simulatorResult('failed', 'LOCAL_CORE_FAILED')
    }

    if (type === 'sleep') {
      if (currentState !== 'active' || !sendLifecycle({ type: 'SLEEP_REQUESTED' })) {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'simulator_command_ignored',
          status: 'info',
          reason: `state=${currentState};command=sleep;cause=not_active`,
          source: 'simulator',
        })
        return simulatorResult('degraded')
      }
      if (options.completeSleepForDemo === true) {
        sendLifecycle({ type: 'MEDIA_CLOSED' })
      }
      return simulatorResult('success', 'SLEEP_REQUESTED')
    }

    const typed = typedCommand
    const status = eventStatusForSimulator(typed)
    if (typed.type === 'camera_result') {
      emitMetadata(telemetry, {
        module: 'camera',
        event: 'simulator_result',
        status,
        reason: `faces=${typed.faces};cause=simulator_result`,
        source: 'simulator',
      })
    } else if (typed.type === 'avatar_state') {
      emitMetadata(telemetry, {
        module: 'avatar',
        event: 'simulator_result',
        status,
        reason: `state=${safeReason(typed.state, 'invalid_state')};cause=simulator_result`,
        source: 'simulator',
      })
    } else if (typed.type === 'scene_result') {
      const sceneId = safeIdentifier(typed.sceneId) ?? 'scene_invalid'
      emitMetadata(telemetry, {
        module: 'app',
        event: 'simulator_result',
        status,
        scene_id: sceneId,
        reason: `status=${typed.status};cause=simulator_result`,
        source: 'simulator',
      })
    }
    return simulatorResult(status)
  }

  function currentRealtimeSessionIdentity(): Readonly<RealtimeSessionIdentity> | null {
    if (lifecycleView.state === 'activating' && pendingRealtimeSessionIdentity !== null) {
      return pendingRealtimeSessionIdentity
    }
    if (lifecycleView.state === 'active' && pendingRealtimeRolloverSessionIdentity !== null) {
      return pendingRealtimeRolloverSessionIdentity
    }
    return lifecycleView.state === 'active' ? authoritativeRealtimeSessionIdentity() : null
  }

  async function requestRealtimeClientSecret(): Promise<Readonly<RealtimeSessionStartBundle>> {
    await ready
    if (options.operatorLoopActive?.()) throw new RealtimeSessionUnavailableError()
    if (runtimeStopped) throw new RealtimeSessionUnavailableError()

    const identity = currentRealtimeSessionIdentity()
    if (identity === null) throw new RealtimeSessionUnavailableError()

    const broker = options.clientSecretBroker
    // A transient failed refresh must not disable conversations until restart; the start deadline still bounds this wait.
    if (broker !== undefined && resolvedModelSettings === null && configRefreshFailed) {
      await retryFailedConfigRefreshForSession()
      const retriedIdentity = currentRealtimeSessionIdentity()
      if (runtimeStopped || retriedIdentity?.realtimeSessionId !== identity.realtimeSessionId
        || retriedIdentity.sessionGeneration !== identity.sessionGeneration) throw new RealtimeSessionUnavailableError()
    }
    const activeModelSettings = resolvedModelSettings?.active
    if (broker === undefined || activeModelSettings === undefined) {
      throw new Error('realtime_client_secret_unavailable')
    }

    const snapshot = createSessionModelSnapshot(activeModelSettings, nowValue(now))
    const media = options.getFolderMedia?.(publishedAvatarId) ?? []
    const withMedia = publishedAvatarSettings && media.length ? { ...publishedAvatarSettings,
      mediaSkill: folderMediaSkill(publishedAvatarSettings.mediaSkill, media) } : publishedAvatarSettings
    // The saved per-avatar default mode is superseded by the Mirror switch.
    const key = skillKey(identity)
    if (!sessionSkills.has(key)) {
      const previous = lifecycleView.state === 'active' ? authoritativeRealtimeSessionIdentity() : null
      const inherited = previous ? sessionSkills.get(skillKey(previous)) : undefined
      sessionSkills.set(key, inherited ?? getAvatarSkillsForRuntime())
      // Retain old and new identities during a rollover, never an unbounded session history.
      if (sessionSkills.size > 2) sessionSkills.delete(sessionSkills.keys().next().value!)
    }
    const skills = getAvatarSkillsForRuntime(identity)
    const requestedMode = options.mirrorModeForSession?.(identity)
    const mode = skills.imageGeneration ? requestedMode : 'conversation'
    const avatarSettings = withMedia && mode ? { ...withMedia,
      ...(mode === 'magic' ? { wakePhrase: getMagicWakePhrase() } : {}),
      experience: { ...(withMedia.experience ?? sessionExperience(defaultExperience())),
      defaultMode: mode === 'studio' ? 'portrait_studio' as const : mode } } : withMedia
    const issuer = createRealtimeSessionStartBundleIssuer({
      getPublishedSessionModelSnapshot: () => snapshot,
      getRealtimeSessionIdentity: () => identity,
      ...(avatarSettings ? { getAvatarSettings: () => ({ ...avatarSettings, skills,
        ...(options.qaPromptVariant ? { qaPromptVariant: options.qaPromptVariant } : {}) }) } : {}),
      broker,
    })
    const request = new AbortController()
    secretRequests.add(request)
    try {
      const result = await issuer.issue(request.signal)
      const currentIdentity = currentRealtimeSessionIdentity()
      if (runtimeStopped || currentIdentity?.realtimeSessionId !== identity.realtimeSessionId
        || currentIdentity.sessionGeneration !== identity.sessionGeneration) throw new RealtimeSessionUnavailableError()
      return result
    } finally { secretRequests.delete(request) }
  }

  async function getPublishedSessionModelSnapshotForDiagnostics(): Promise<Readonly<SessionModelSnapshot>> {
    await ready
    const activeModelSettings = resolvedModelSettings?.active
    if (activeModelSettings === undefined) throw new Error('model_settings_unavailable')
    return createSessionModelSnapshot(activeModelSettings, nowValue(now))
  }

  function getMagicWakePhrase(): string {
    const catalog = publishedConfig?.avatarCatalog
    return catalog?.avatars.find(avatar => avatar.id === catalog.activeAvatarId)?.magicWakePhrase ?? DEFAULT_WAKE_PHRASE
  }

  async function getPublishedWakeConfigForRuntime(): Promise<Readonly<WakeRuntimeConfig>> {
    await ready
    const activeConfig = publishedConfig
    const wake = readProperty(activeConfig, 'wake')
    const phrase = readProperty(wake, 'phrase')
    const modelVersion = readProperty(wake, 'modelVersion')
    const packageId = readProperty(wake, 'packageId')
    if (
      typeof phrase !== 'string'
      || typeof modelVersion !== 'string'
      || typeof packageId !== 'string'
    ) throw new Error('wake_config_unavailable')
    const activeAvatar = readProperty(activeConfig, 'avatarCatalog')
    const activeAvatarId = readProperty(activeAvatar, 'activeAvatarId')
    const avatars = readProperty(activeAvatar, 'avatars')
    const active = Array.isArray(avatars)
      ? avatars.find((avatar) => readProperty(avatar, 'id') === activeAvatarId)
      : undefined
    const tuning = readProperty(active, 'wakeTuning')
    // Avatar tuning belongs to Chat. The two dedicated modes use package defaults.
    const mode = options.currentMirrorMode?.()
    if (mode === 'magic' && imageGenerationEnabled(publishedAvatarSettings)) {
      return Object.freeze({ phrase: getMagicWakePhrase(), modelVersion, packageId })
    }
    if (mode === 'studio' && imageGenerationEnabled(publishedAvatarSettings)) {
      const studio = readProperty(readProperty(active, 'experience'), 'studio') as Pick<StudioSettings, 'wakePhrase'> | undefined
      return Object.freeze({ phrase: studioWakePhrase(studio), modelVersion, packageId })
    }
    return Object.freeze({
      phrase,
      modelVersion,
      packageId,
      ...(tuning && typeof tuning === 'object' ? { tuning: structuredClone(tuning) as WakeRuntimeConfig['tuning'] } : {}),
    })
  }

  async function getPublishedSceneConfigForRuntime(): Promise<Readonly<Pick<
    MirrorConfig,
    'configVersion' | 'wake' | 'visualAssets' | 'musicAssets' | 'sceneActions' | 'spells' | 'scenes' | 'adapters' | 'avatarCatalog'
  >>> {
    await ready
    const active = publishedConfig
    if (active === null) throw new Error('scene_config_unavailable')
    return Object.freeze({
      configVersion: active.configVersion,
      avatarCatalog: active.avatarCatalog ? structuredClone(active.avatarCatalog) : undefined,
      wake: structuredClone(active.wake),
      visualAssets: structuredClone(active.visualAssets.filter(a => !active.avatarCatalog || canUseAvatarResource(active.avatarCatalog, active.avatarCatalog.activeAvatarId, 'visual', a.id))),
      musicAssets: structuredClone(active.musicAssets.filter(a => !active.avatarCatalog || canUseAvatarResource(active.avatarCatalog, active.avatarCatalog.activeAvatarId, 'music', a.id))),
      sceneActions: structuredClone(active.sceneActions.filter(a => canUseAvatarAction(active.avatarCatalog, active.avatarCatalog?.activeAvatarId ?? '', a))),
      spells: structuredClone(active.spells),
      scenes: structuredClone(active.scenes),
      adapters: structuredClone(active.adapters),
    })
  }

  async function setMemoryRuntimeStatus(status: 'ready' | 'degraded'): Promise<void> {
    await ready
    modules.memory = status
    refreshSnapshot()
    notifyListeners()
  }

  async function setCameraRuntimeStatus(status: 'ready' | 'degraded', reason: string): Promise<void> {
    await ready
    modules.camera = status
    emitMetadata(telemetry, { module: 'camera', event: 'camera_tracking_status',
      status: status === 'ready' ? 'success' : status,
      reason: safeReason(reason, 'camera_status_invalid'), source: 'runtime' })
    refreshSnapshot()
    notifyListeners()
  }

  async function setWakeRuntimeStatus(
    status: 'ready' | 'degraded' | 'failed',
    reason: string,
  ): Promise<void> {
    await ready
    const safeWakeReason = safeReason(reason, 'wake_runtime_status_invalid')
    modules.wake = status
    const event: Omit<MirrorEvent, 'time'> = {
      module: 'wake',
      event: 'wake_runtime_status',
      status: status === 'ready' ? 'success' : status,
      reason: safeWakeReason,
      source: 'runtime',
    }
    if (status !== 'ready') event.error_code = safeWakeReason
    emitMetadata(telemetry, event)
    refreshSnapshot()
    notifyListeners()
  }

  async function setAvatarRuntimeStatus(
    status: 'ready' | 'degraded' | 'failed',
    reason: string,
  ): Promise<void> {
    await ready
    const safeAvatarReason = safeReason(reason, 'avatar_runtime_status_invalid')
    modules.avatar = status
    const event: Omit<MirrorEvent, 'time'> = {
      module: 'avatar',
      event: 'avatar_runtime_status',
      status: status === 'ready' ? 'success' : status,
      reason: safeAvatarReason,
      source: 'runtime',
    }
    if (status !== 'ready') event.error_code = safeAvatarReason
    emitMetadata(telemetry, event)
    refreshSnapshot()
    notifyListeners()
  }

  function recordWakeHandoffFailure(errorCode: string): void {
    cancelStartDeadline()
    pendingRealtimeSessionIdentity = null
    pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    sendLifecycle({ type: 'LOCAL_AUDIO_FAILED', errorCode })
    lastError = {
      module: 'audio',
      error_code: errorCode,
      time: nowValue(now),
    }
    maintenance = { code: errorCode, detail: 'cause=microphone_handoff_failed' }
    refreshSnapshot()
    notifyListeners()
    emitMetadata(telemetry, {
      module: 'audio',
      event: 'wake_microphone_handoff_failed',
      status: 'failed',
      error_code: errorCode,
      reason: 'cause=microphone_handoff_failed',
      source: 'runtime',
    })
    beginMaintenanceRecovery('audio')
  }

  async function acquireWakeSafely(): Promise<boolean> {
    if (runtimeStopped) return false
    const result = await options.wakeMicrophoneHandoff?.acquire()
    if (runtimeStopped) return false
    if (result?.status === 'failed') return false
    if (result?.status === 'degraded') emitMetadata(telemetry, { module: 'wake', event: 'wake_module_unavailable',
      status: 'degraded', reason: safeReason(result.reason, 'wake_worker_unavailable'), source: 'runtime' })
    return true
  }
  function reacquireWakeAfterCloudFailure(): void {
    const handoff = options.wakeMicrophoneHandoff
    if (handoff === undefined || runtimeStopped || wakeReacquire !== null) return
    wakeReacquire = Promise.resolve()
      .then(() => acquireWakeSafely())
      .then((acquired) => {
        if (!acquired && !runtimeStopped) recordWakeHandoffFailure('wake_microphone_acquire_failed')
        return acquired
      })
      .catch(() => { if (!runtimeStopped) recordWakeHandoffFailure('wake_microphone_acquire_failed'); return false })
      .finally(() => { wakeReacquire = null })
  }

  async function probeConfiguredModelAvailability(): Promise<'available' | 'unavailable' | 'probe_failed'> {
    try {
      await ready
      const modelId = resolvedModelSettings?.active.realtimeDialogue
      const broker = options.clientSecretBroker
      if (broker === undefined || typeof modelId !== 'string' || modelId.length === 0) {
        return 'probe_failed'
      }
      const result = await broker.probeModelAvailability({ modelId })
      return result.status
    } catch {
      return 'probe_failed'
    }
  }

  function emitRealtimeRecoveryUnavailable(): Record<string, unknown> {
    emitMetadata(telemetry, sanitizeRealtimeRecoveryMetadata(realtimeRecoveryUnavailable))
    return realtimeRecoveryUnavailable
  }

  async function handleRealtimeFailure(
    input: RealtimeFailureInput,
  ): Promise<Record<string, unknown>> {
    await ready
    if (runtimeStopped) return emitRealtimeRuntimeResult('failure', 'ignored', 'runtime_shutting_down')
    lastRealtimeRuntimeOutcomeReason = null
    const kindValue = readProperty(input, 'kind')
    const kind = kindValue === 'connect' || kindValue === 'ice' || kindValue === 'active_disconnect'
      ? kindValue
      : null
    const reportedRealtimeSessionId = safeIdentifier(readProperty(input, 'realtimeSessionId'))
    const reportedReason = safeReason(readProperty(input, 'reason'), 'realtime_failure_unknown')
    const state = lifecycleState()
    const authority = state === 'activating'
      ? pendingRealtimeSessionIdentity
      : state === 'active'
        ? authoritativeRealtimeSessionIdentity()
        : null

    if (
      kind === null
      || reportedRealtimeSessionId === null
      || authority === null
      || reportedRealtimeSessionId !== authority.realtimeSessionId
    ) {
      emitMetadata(telemetry, {
        module: 'openai',
        event: 'realtime_failure_ignored',
        status: 'info',
        reason: 'stale_realtime_session',
        source: 'runtime',
      })
      return Object.freeze({ status: 'ignored', reason: 'stale_realtime_session' })
    }

    const sessionId = authority.realtimeSessionId
    if (reportedReason === 'realtime_cleanup_failed') {
      recordRealtimeStopFailure()
      return Object.freeze({ status: 'failed', reason: 'realtime_cleanup_failed' })
    }
    const errorCode = `realtime_${kind}_failed`
    const failureReason = safeReason(
      `failure_kind=${kind};cause=${reportedReason}`,
      `failure_kind=${kind};cause=realtime_failure_unknown`,
    )
    lastRealtimeRuntimeOutcomeReason = null
    cancelRecoveryProbeCycle()
    pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    sendLifecycle({ type: 'CLOUD_FAILED', errorCode })
    lastError = {
      module: 'openai',
      error_code: errorCode,
      time: nowValue(now),
    }
    maintenance = null
    refreshSnapshot()
    notifyListeners()
    emitMetadata(telemetry, {
      module: 'openai',
      event: 'realtime_failure_entered',
      status: 'degraded',
      error_code: errorCode,
      session_id: sessionId,
      reason: failureReason,
      source: 'runtime',
    })
    emitMetadata(telemetry, {
      module: 'openai',
      event: 'offline_loop_started',
      status: 'degraded',
      session_id: sessionId,
      reason: reportedReason,
      source: 'runtime',
    })
    startRecoveryProbeCycle()
    reacquireWakeAfterCloudFailure()
    return Object.freeze({ status: 'degraded', reason: 'offline_loop_started' })
  }

  function scheduleRecoveryProbes(): void {
    const invoke = (): void => startRecoveryProbeCycle()
    if (readySettled) {
      invoke()
      return
    }
    void ready.then(invoke)
  }

  async function manualStart(): Promise<Record<string, unknown>> {
    await ready
    if (options.operatorLoopActive?.()) return emitRealtimeRuntimeResult('start', 'ignored', 'operator_loop_active')
    if (runtimeStopped) return emitRealtimeRuntimeResult('start', 'ignored', 'runtime_shutting_down')
    if (wakeReacquire !== null) await wakeReacquire
    if (runtimeStopped) return emitRealtimeRuntimeResult('start', 'ignored', 'runtime_shutting_down')
    lastRealtimeRuntimeOutcomeReason = null
    const dispatch = options.dispatchRealtimeRuntimeCommand
    if (dispatch === undefined) return emitRealtimeRecoveryUnavailable()

    const state = lifecycleState()
    if (state !== 'dormant') {
      return emitRealtimeRuntimeResult(
        'start',
        'ignored',
        state === 'activating' && pendingRealtimeSessionIdentity !== null
          ? 'start_in_progress'
          : 'manual_start_requires_dormant',
      )
    }
    cancelRecoveryProbeCycle()

    let activationId: string
    try {
      activationId = createActivationId()
    } catch {
      return emitRealtimeRuntimeResult('start', 'failed', 'runtime_command_send_failed')
    }

    if (!sendLifecycle({
      type: 'WAKE_DETECTED',
      activationId,
      lastInteractionAt: nowValue(now),
    })) {
      return emitRealtimeRuntimeResult('start', 'failed', 'runtime_command_send_failed')
    }

    const wakeHandoff = options.wakeMicrophoneHandoff
    if (wakeHandoff !== undefined) {
      let released = false
      try {
        const result = await Promise.resolve(wakeHandoff.release())
        released = result.status === 'success'
      } catch {
        released = false
      }
      if (!released) {
        recordWakeHandoffFailure('wake_microphone_release_failed')
        return emitRealtimeRuntimeResult('start', 'failed', 'wake_microphone_release_failed')
      }
    }

    const sessionGeneration = lifecycleView.context.sessionGeneration
    let realtimeSessionId: string
    try {
      realtimeSessionId = createRealtimeSessionId()
    } catch {
      recordRealtimeStartFailure()
      return emitRealtimeRuntimeResult('start', 'failed', 'runtime_command_send_failed')
    }
    if (
      safeIdentifier(realtimeSessionId) === null
      || !Number.isSafeInteger(sessionGeneration)
      || sessionGeneration < 1
    ) {
      recordRealtimeStartFailure()
      return emitRealtimeRuntimeResult('start', 'failed', 'runtime_command_send_failed')
    }

    pendingRealtimeSessionIdentity = Object.freeze({
      realtimeSessionId,
      sessionGeneration,
    })

    let dispatchResult: RealtimeRuntimeCommandDispatchResult
    try {
      dispatchResult = normalizeRealtimeRuntimeCommandDispatchResult(dispatch(Object.freeze({
        operation: 'start',
        reason: 'manual_start',
      })))
    } catch {
      dispatchResult = Object.freeze({
        status: 'failed',
        reason: 'runtime_command_send_failed',
      })
    }

    if (dispatchResult.status === 'failed') {
      recordRealtimeStartFailure()
    } else if (options.onFatalFailure) {
      startDeadline = scheduleRealtimeTimer(() => {
        startDeadline = null
        if (!runtimeStopped && lifecycleState() === 'activating') recordRealtimeActivationTimeout()
      }, 30_000)
    }
    return emitRealtimeRuntimeResult('start', dispatchResult.status, dispatchResult.reason)
  }

  async function stopRealtime(
    cause: 'manual_stop' | 'sleep_command' | 'idle_timeout',
  ): Promise<Record<string, unknown>> {
    await ready
    if (runtimeStopped) return emitRealtimeRuntimeResult('stop', 'ignored', 'runtime_shutting_down')
    lastRealtimeRuntimeOutcomeReason = null
    const dispatch = options.dispatchRealtimeRuntimeCommand
    if (dispatch === undefined) return emitRealtimeRecoveryUnavailable()

    if (lifecycleState() !== 'active') {
      return emitRealtimeRuntimeResult('stop', 'ignored', `${cause}_requires_active`)
    }

    pendingRealtimeRolloverSessionIdentity = null
    cancelRealtimeRolloverTimer()
    if (!sendLifecycle({ type: cause === 'idle_timeout' ? 'IDLE_TIMEOUT' : 'SLEEP_REQUESTED' })) {
      recordRealtimeStopFailure()
      return emitRealtimeRuntimeResult('stop', 'failed', 'runtime_command_send_failed')
    }

    let dispatchResult: RealtimeRuntimeCommandDispatchResult
    try {
      dispatchResult = normalizeRealtimeRuntimeCommandDispatchResult(dispatch(Object.freeze({
        operation: 'stop',
        reason: 'manual_stop',
      })))
    } catch {
      dispatchResult = Object.freeze({
        status: 'failed',
        reason: 'runtime_command_send_failed',
      })
    }

    if (dispatchResult.status === 'failed') {
      recordRealtimeStopFailure()
    } else if (options.onFatalFailure) {
      cancelStopDeadline()
      stopDeadline = scheduleRealtimeTimer(() => {
        stopDeadline = null
        if (!runtimeStopped && lifecycleState() === 'suspending') recordRealtimeStopFailure()
      }, 15_000)
    }
    return emitRealtimeRuntimeResult('stop', dispatchResult.status, dispatchResult.reason)
  }

  function manualStop(): Promise<Record<string, unknown>> {
    return stopRealtime('manual_stop')
  }

  async function suspendForOperatorLoop(): Promise<void> {
    await ready
    cancelRecoveryProbeCycle()
    cancelRealtimeRolloverTimer()
    if (lifecycleState() === 'active') { await manualStop(); return }
    if (lifecycleState() === 'activating') {
      cancelStartDeadline()
      if (!sendLifecycle({ type: 'SLEEP_REQUESTED' })) throw Error('operator_loop_suspend_failed')
      refreshSnapshot(); notifyListeners()
      dispatchStopForRecovery()
    }
  }

  async function requestSleep(): Promise<Record<string, unknown>> {
    // Offline demos use simulated sessions and do not own a renderer microphone.
    // Keep their media-triggered sleep on the same explicit simulator seam.
    if (options.completeSleepForDemo === true) {
      const result = await handleSimulator({ type: 'sleep' })
      return { status: result.op === 'success' ? 'success' : 'failed', reason: 'simulated_sleep_handoff' }
    }
    return stopRealtime('sleep_command')
  }

  function commitRealtimeStop(reason: string): Record<string, unknown> {
    const closed = sendLifecycle({ type: 'MEDIA_CLOSED' })
    if (!closed || lifecycleState() !== 'dormant') {
      recordRealtimeStopFailure()
      return emitRealtimeRuntimeResult('stop', 'failed', 'runtime_command_send_failed')
    }
    pendingRealtimeSessionIdentity = null
    lastError = null
    maintenance = null
    refreshSnapshot()
    notifyListeners()
    return emitRealtimeRuntimeResult('stop', 'success', reason)
  }

  async function acquireWakeMicrophoneThenCommitStop(reason: string): Promise<Record<string, unknown>> {
    let acquired = false
    try {
      acquired = await acquireWakeSafely()
    } catch {
      acquired = false
    }
    if (!acquired) {
      recordWakeHandoffFailure('wake_microphone_acquire_failed')
      return emitRealtimeRuntimeResult('stop', 'failed', 'wake_microphone_acquire_failed')
    }
    if (runtimeStopped || (lifecycleState() !== 'suspending' && !(lifecycleState() === 'activating' && activationStopping))) {
      return emitRealtimeRuntimeResult('stop', 'ignored', 'outcome_ignored_wrong_state')
    }
    if (activationStopping) {
      activationStopping = false
      sendLifecycle({ type: 'CLOUD_FAILED', errorCode: 'realtime_activation_timeout' })
      refreshSnapshot()
      notifyListeners()
      startRecoveryProbeCycle()
      return emitRealtimeRuntimeResult('stop', 'success', reason)
    }
    if (rolloverStopping) {
      rolloverStopping = false
      sendLifecycle({ type: 'CLOUD_FAILED', errorCode: 'realtime_runtime_rollover_failed' })
      refreshSnapshot()
      notifyListeners()
      startRecoveryProbeCycle()
      return emitRealtimeRuntimeResult('stop', 'success', reason)
    }
    return commitRealtimeStop(reason)
  }

  function handleRealtimeRuntimeOutcome(
    report: RealtimeRuntimeOutcomeReport,
  ): Record<string, unknown> | Promise<Record<string, unknown>> {
    const operationValue = readProperty(report, 'operation')
    const operation = operationValue === 'start' || operationValue === 'stop' || operationValue === 'rollover'
      ? operationValue
      : 'unknown'
    const status = readProperty(report, 'status')
    const reason = safeReason(readProperty(report, 'reason'), 'renderer_outcome_invalid')
    const state = lifecycleState()

    if (
      runtimeStopped || operation === 'unknown'
      || (operation === 'start' && (state !== 'activating' || pendingRealtimeSessionIdentity === null))
      || (operation === 'stop' && (stopReceiptProcessing || (state !== 'suspending'
        && !(state === 'activating' && activationStopping) && !(state === 'maintenance' && maintenanceMode === 'audio'))))
      || (operation === 'rollover' && (state !== 'active' || pendingRealtimeRolloverSessionIdentity === null))
    ) {
      return emitRealtimeRuntimeResult(operation, 'ignored', 'outcome_ignored_wrong_state')
    }

    if (operation === 'rollover') {
      const pendingIdentity = pendingRealtimeRolloverSessionIdentity
      if (pendingIdentity === null) {
        return emitRealtimeRuntimeResult('rollover', 'ignored', 'outcome_ignored_wrong_state')
      }
      if (status === 'success') {
        lastRealtimeRuntimeOutcomeReason = null
        const committed = sendLifecycle({
          type: 'REALTIME_SESSION_REPLACED',
          realtimeSessionId: pendingIdentity.realtimeSessionId,
          sessionGeneration: pendingIdentity.sessionGeneration,
        })
        if (!committed || lifecycleState() !== 'active') {
          recordRealtimeRolloverFailure()
          return emitRealtimeRuntimeResult('rollover', 'failed', 'runtime_command_send_failed')
        }
        pendingRealtimeRolloverSessionIdentity = null
        lastError = null
        maintenance = null
        refreshSnapshot()
        notifyListeners()
        armRealtimeRolloverTimer()
        if (realtimePlaybackSessionId !== pendingIdentity.realtimeSessionId) realtimePlaybackSessionId = null
        armRealtimeIdleTimer('realtime_rollover')
        return emitRealtimeRuntimeResult('rollover', 'success', reason)
      }

      lastRealtimeRuntimeOutcomeReason = reason
      recordRealtimeRolloverFailure()
      return emitRealtimeRuntimeResult('rollover', 'failed', reason)
    }

    if (operation === 'start') {
      const pendingIdentity = pendingRealtimeSessionIdentity
      if (pendingIdentity === null) {
        return emitRealtimeRuntimeResult('start', 'ignored', 'outcome_ignored_wrong_state')
      }
      if (status === 'success') {
        cancelStartDeadline()
        lastRealtimeRuntimeOutcomeReason = null
        const committed = sendLifecycle({
          type: 'REALTIME_READY',
          realtimeSessionId: pendingIdentity.realtimeSessionId,
        })
        if (!committed || lifecycleState() !== 'active') {
          recordRealtimeStartFailure()
          return emitRealtimeRuntimeResult('start', 'failed', 'runtime_command_send_failed')
        }
        pendingRealtimeSessionIdentity = null
        lastError = null
        maintenance = null
        refreshSnapshot()
        notifyListeners()
        armRealtimeRolloverTimer()
        armRealtimeIdleTimer('realtime_started')
        return emitRealtimeRuntimeResult('start', 'success', reason)
      }

      lastRealtimeRuntimeOutcomeReason = reason
      recordRealtimeStartFailure()
      return emitRealtimeRuntimeResult('start', 'failed', reason)
    }

    if (status === 'success' || (status === 'ignored' && reason === 'stop_no_active_session')) {
      cancelStopDeadline()
      lastRealtimeRuntimeOutcomeReason = null
      stopReceiptProcessing = true
      const operation = state === 'maintenance'
        ? finishMaintenanceRecovery(true).then(() => emitRealtimeRuntimeResult('stop',
          lifecycleState() === 'dormant' ? 'success' : 'failed', 'maintenance_owner_rebuild'))
        : acquireWakeMicrophoneThenCommitStop(reason)
      return operation.finally(() => { stopReceiptProcessing = false })
    }

    lastRealtimeRuntimeOutcomeReason = reason
    recordRealtimeStopFailure()
    return emitRealtimeRuntimeResult('stop', 'failed', reason)
  }

  async function rolloverAtSafeBoundary(): Promise<Record<string, unknown>> {
    await ready
    if (runtimeStopped) return emitRealtimeRuntimeResult('rollover', 'ignored', 'runtime_shutting_down')
    const dispatch = options.dispatchRealtimeRuntimeCommand
    const state = lifecycleState()
    if (state !== 'active') {
      return emitRealtimeRuntimeResult('rollover', 'ignored', 'rollover_requires_active')
    }
    if (pendingRealtimeRolloverSessionIdentity !== null) {
      return emitRealtimeRuntimeResult('rollover', 'ignored', 'rollover_in_progress')
    }
    if (dispatch === undefined) return emitRealtimeRecoveryUnavailable()

    const authoritativeIdentity = authoritativeRealtimeSessionIdentity()
    if (authoritativeIdentity === null) {
      recordRealtimeRolloverFailure()
      return emitRealtimeRuntimeResult('rollover', 'failed', 'runtime_command_send_failed')
    }

    let realtimeSessionId: string
    try {
      realtimeSessionId = createRealtimeSessionId()
    } catch {
      recordRealtimeRolloverFailure()
      return emitRealtimeRuntimeResult('rollover', 'failed', 'runtime_command_send_failed')
    }
    const sessionGeneration = authoritativeIdentity.sessionGeneration + 1
    if (
      safeIdentifier(realtimeSessionId) === null
      || realtimeSessionId === authoritativeIdentity.realtimeSessionId
      || !Number.isSafeInteger(sessionGeneration)
      || sessionGeneration < 1
    ) {
      recordRealtimeRolloverFailure()
      return emitRealtimeRuntimeResult('rollover', 'failed', 'runtime_command_send_failed')
    }

    pendingRealtimeRolloverSessionIdentity = Object.freeze({
      realtimeSessionId,
      sessionGeneration,
    })
    cancelRealtimeRolloverTimer()
    cancelRealtimeIdleTimer()

    let dispatchResult: RealtimeRuntimeCommandDispatchResult
    try {
      dispatchResult = normalizeRealtimeRuntimeCommandDispatchResult(dispatch(Object.freeze({
        operation: 'rollover',
        reason: 'session_limit',
      })))
    } catch {
      dispatchResult = Object.freeze({
        status: 'failed',
        reason: 'runtime_command_send_failed',
      })
    }

    if (dispatchResult.status === 'failed') {
      recordRealtimeRolloverFailure()
    }
    return emitRealtimeRuntimeResult('rollover', dispatchResult.status, dispatchResult.reason)
  }

  let configRefresh: Promise<ConsoleConfigRefreshResult> | null = null
  let configRefreshFailed = false
  // One refresh at a time; a later caller queues behind the in-flight one so it reads after its own write.
  function refreshConfig(): Promise<ConsoleConfigRefreshResult> {
    const next = configRefresh ? configRefresh.then(refreshConfigNow, refreshConfigNow) : refreshConfigNow()
    configRefresh = next
    const settle = (): void => { if (configRefresh === next) configRefresh = null }
    void next.then(settle, settle)
    return next
  }

  async function retryFailedConfigRefreshForSession(): Promise<void> {
    const refreshed = await (configRefresh ?? refreshConfig()).catch(() => null)
    emitMetadata(telemetry, { module: 'config', event: 'config_refresh_retried', status: refreshed?.ok ? 'success' : 'failed',
      ...(refreshed?.ok ? {} : { error_code: 'console_config_refresh_failed' }),
      reason: `cause=session_start;result=${refreshed?.ok ? 'recovered' : 'refresh_failed'}`, source: 'runtime' })
  }

  async function refreshConfigNow(): Promise<ConsoleConfigRefreshResult> {
    const refreshFailure = (): ConsoleConfigRefreshResult => {
      configRefreshFailed = true
      resolvedModelSettings = null
      publishedAvatarSettings = undefined
      publishedAvatarId = ''
      publishedConfig = null
      publishedControlPhrases = null
      avatarModels.clear()
      configVersion = null
      refreshSnapshot()
      notifyListeners()
      return { ok: false, error: 'console_config_refresh_failed', reason: 'cause=refresh_failed' }
    }
    const service = configService
    if (service === null) {
      return refreshFailure()
    }
    try {
      const slots = await service.read()
      const resolution = await Promise.resolve(resolveModelSettings(slots))
      const activeVersion = resolution.active.configVersion
      if (!Number.isSafeInteger(activeVersion) || activeVersion < 1) {
        return refreshFailure()
      }
      configVersion = activeVersion
      cachePublishedConfig(slots)
      resolvedModelSettings = resolution
      configRefreshFailed = false
      publishedAvatarSettings = slots.active?.persona ? avatarSessionSettings(slots.active) : undefined
      publishedAvatarId = slots.active?.avatarCatalog?.activeAvatarId ?? ''
      // Publishing/loading an avatar changes the local keyword listener too.
      // A wake-only failure is reported by Main and must not invalidate voice.
      if (options.onWakeConfigChanged && slots.active?.wake) {
        try { await options.onWakeConfigChanged(slots.active.wake) }
        catch { await setWakeRuntimeStatus('degraded', 'wake_config_refresh_failed') }
      }
      const configuredIdle = readProperty(readProperty(slots, 'active'), 'idleSeconds')
      if (typeof configuredIdle === 'number' && Number.isSafeInteger(configuredIdle) && configuredIdle > 0) {
        activeIdleSeconds = configuredIdle
      }
      refreshSnapshot()
      notifyListeners()
      return { ok: true, configVersion: activeVersion, resolution }
    } catch {
      return refreshFailure()
    }
  }

  const consoleConfigController = createConsoleConfigController({
    getLifecycle: lifecycleState,
    acquireAvatarSwitch: () => {
      if (avatarSwitchInProgress || lifecycleState() !== 'dormant') return null
      avatarSwitchInProgress = true
      return () => { avatarSwitchInProgress = false }
    },
    getConfigService: () => configService,
    onSlotsRead: cacheAvatarModels,
    getModelSettings: () => resolvedModelSettings,
    refreshConfig,
    getDeveloperMode: () => developerMode.enabled,
    emit: (event) => emitMetadata(telemetry, event),
    now: () => nowValue(now),
    validateWakeConfig: options.validateWakeConfig,
    getWakeTuningDefaults: options.getWakeTuningDefaults,
    validateSceneAssets: options.validateSceneAssets,
    mockDraftProbe: options.mockDraftProbe,
  })

  const consoleDataPlane = createConsoleDataPlane({
    getSnapshot: () => projectAppSnapshot(current),
    getTelemetry: () => ({
      readPage: (request) => telemetry.readPage(request),
      emit: (event) => emitMetadata(telemetry, event),
    }),
    getDeveloperMode: () => developerMode,
    getStartedAt: () => startedAt,
    handleSimulator,
    getConfigController: () => consoleConfigController,
    getPhaseTestsReader: () => phaseTestsReader,
  })

  const runtime: BootRuntime = {
    handleMirrorRendererGone,
    handleMirrorRendererReady,
    getAvatarModelForRuntime: id => avatarModels.get(id),
    getPublishedControlPhrasesForRuntime: () => {
      if (publishedControlPhrases === null) throw new Error('memory_control_phrases_unavailable')
      return publishedControlPhrases
    },
    ready,
    console: consoleDataPlane,
    requestRealtimeClientSecret,
    isRealtimeSessionCurrent: identity => {
      const current = currentRealtimeSessionIdentity()
      return !runtimeStopped && !options.operatorLoopActive?.()
        && current?.realtimeSessionId === identity.realtimeSessionId
        && current.sessionGeneration === identity.sessionGeneration
    },
    getPublishedSessionModelSnapshotForDiagnostics,
    getPublishedWakeConfigForRuntime,
    getMagicWakePhrase,
    getPublishedSceneConfigForRuntime,
    getAvatarSkillsForRuntime,
    setWakeRuntimeStatus,
    setCameraRuntimeStatus,
    setAvatarRuntimeStatus,
    probeConfiguredModelAvailability,
    shutdown,
    telemetry: {
      emit: (event) => emitMetadata(telemetry, event),
    },
    appendPhaseTestRecord,
    createInitialRuntimeSnapshotsForTest: () => consoleDataPlane.createInitialRuntimeSnapshotsForTest(),
    getPublishedAvatarId: () => publishedAvatarId,
    setMemoryRuntimeStatus,
    snapshot: () => projectAppSnapshot(current),
    handleRealtimeFailure,
    handleRealtimeRuntimeOutcome,
    getLastRealtimeRuntimeOutcomeReason,
    scheduleRecoveryProbes,
    manualStart,
    manualStop,
    suspendForOperatorLoop,
    requestSleep,
    noteRealtimeActivity,
    noteSceneActivity,
    rolloverAtSafeBoundary,
    subscribe(listener) {
      listeners.add(listener)
      try {
        listener(current)
      } catch {
        emitMetadata(telemetry, {
          module: 'app',
          event: 'snapshot_subscription_failed',
          status: 'failed',
          error_code: 'snapshot_subscription_failed',
          reason: 'listener_failed',
          source: 'runtime',
        })
      }
      return {
        unsubscribe: () => listeners.delete(listener),
      }
    },
    handleSimulator,
  }

  return runtime
}
