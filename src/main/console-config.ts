import { createHash } from 'node:crypto'
import { avatarCatalogFor, projectActiveAvatar, type AvatarWakeTuning } from '../shared/avatar-profiles'
import { studioWakePhrase } from '../shared/portrait-studio-config'
import { DEFAULT_WAKE_PHRASE } from '../shared/avatar-commands'
import { avatarCatalogSchema } from './avatar/avatar-config'
import { sceneActionSchema } from './scenes/scene-config'
import type { ZodIssue } from 'zod'

import type {
  ConfigService,
  ConfigSlots,
} from './config-service'
import { ConfigServiceError, makeConfigDiff } from './config-service'
import {
  buildModelSettingsSimulatorEvidence,
  createJobModelSnapshot,
  createSessionModelSnapshot,
  resolveModelSettings,
  type ActiveModelSettings,
  type ModelSettingsResolution,
} from './model-settings'
import type {
  ConfigDiff as ServiceConfigDiff,
  MirrorConfig,
  MirrorEvent,
} from '../shared/types'
import type {
  ConsoleConfigDiff,
  ConsoleConfigDraftInput,
  ConsoleConfigPayload,
  ConsoleConfigSafeView,
  ConsoleDiffConfirmation,
  ConsoleDraftTestResult,
  ConsoleErrorCode,
  ConsoleFieldError,
  ConsoleModelCard,
  ConsoleModelDraftInput,
  ConsoleModelRole,
  ConsoleModelsPayload,
  ConsoleReason,
  ConsoleResponse,
  ConsoleRuntimeSnapshot,
  ConsoleRuntimeSnapshotResult,
} from '../shared/console-types'

const MODEL_PATHS = [
  'aiModels.realtimeDialogue.modelId',
  'aiModels.inputTranscription.modelId',
  'aiModels.memoryExtractor.modelId',
] as const

const MODEL_ROLES: readonly ConsoleModelRole[] = [
  'realtimeDialogue',
  'inputTranscription',
  'memoryExtractor',
]

const MODEL_LABELS: Readonly<Record<ConsoleModelRole, ConsoleModelCard['label']>> = {
  realtimeDialogue: 'Realtime Dialogue',
  inputTranscription: 'Input Transcription',
  memoryExtractor: 'Memory Extractor',
}

const SAFE_DRAFT_KEYS = [
  'personaName',
  'voice',
  'idleSeconds',
  'wake',
  'faceModel',
  'assets',
  'adapters',
  'visualAssets',
  'musicAssets',
  'sceneActions',
  'spells',
  'scenes',
] as const

const MODEL_DRAFT_KEYS = [
  'realtimeDialogue',
  'inputTranscription',
  'memoryExtractor',
] as const

const CONFIRMATION_KEYS = [
  'operation',
  'expectedActiveVersion',
  'changedPaths',
  'nonModelChanges',
  'confirmationDigest',
] as const

const SAFE_DIGEST_PATTERN = /^[A-Za-z0-9:_-]{1,256}$/

type ConfigOperation = 'publish' | 'rollback'

interface RawConfigChange {
  readonly path: string
  readonly from: unknown
  readonly to: unknown
}

interface OperationDiff {
  readonly operation: ConfigOperation
  readonly from: 'active' | 'previous'
  readonly to: 'draft' | 'active'
  readonly expectedActiveVersion: number
  readonly changes: readonly RawConfigChange[]
  readonly publicDiff: ConsoleConfigDiff
}

interface ControllerState {
  readonly service: ConfigService
  readonly slots: ConfigSlots
  readonly resolution: ModelSettingsResolution
}

export type ConsoleDraftProbeResult = {
  readonly result: 'mock_passed' | 'failed'
  readonly reason: 'cause=all_configured_ids_observed' | 'cause=mock_probe_failed' | 'cause=draft_invalid'
}

export type ConsoleConfigRefreshResult =
  | {
      readonly ok: true
      readonly configVersion: number
      readonly resolution: ModelSettingsResolution
    }
  | {
      readonly ok: false
      readonly error: 'console_config_refresh_failed'
      readonly reason: 'cause=refresh_failed'
    }

export interface ConsoleConfigControllerOptions {
  readonly onSlotsRead?: (slots: ConfigSlots) => void
  readonly getWakeTuningDefaults?: (wake: MirrorConfig['wake']) => Promise<import('../shared/console-types').ConsoleWakeTuningDefaults | null>
  readonly getLifecycle?: () => string
  readonly acquireAvatarSwitch?: () => (() => void) | null
  readonly validateSceneAssets?: (config: MirrorConfig) => boolean | PromiseLike<boolean>
  readonly getConfigService: () => ConfigService | null | undefined
  readonly getModelSettings: () => ModelSettingsResolution | null | undefined
  readonly refreshConfig: () => Promise<ConsoleConfigRefreshResult>
  readonly getDeveloperMode: () => boolean
  readonly emit: (event: Omit<MirrorEvent, 'time'>) => void
  readonly now: () => string
  readonly validateWakeConfig?: (wake: MirrorConfig['wake'], tuning?: AvatarWakeTuning) => boolean | PromiseLike<boolean>
  readonly mockDraftProbe?: (...args: readonly unknown[]) =>
    | ConsoleDraftProbeResult
    | PromiseLike<ConsoleDraftProbeResult>
}

export interface ConsoleConfigController {
  deleteAvatar(id: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>>
  loadAvatar(id: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>>
  getConfig(): Promise<ConsoleResponse<ConsoleConfigPayload>>
  getModels(): Promise<ConsoleResponse<ConsoleModelsPayload>>
  saveModelDraft(input: unknown): Promise<ConsoleResponse<ConsoleModelsPayload>>
  /** Console callers pass the payload's draftRevision; Main-only fixtures may omit it. */
  saveDraft(input: unknown, baseRevision?: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>>
  testDraft(): Promise<ConsoleResponse<ConsoleDraftTestResult>>
  publish(confirmation: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>>
  rollback(confirmation: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>>
  createNextRuntimeSnapshots(): Promise<ConsoleResponse<ConsoleRuntimeSnapshotResult>>
  /** Deterministic fixture seam; it is not exposed through IPC. */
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

function exactKeys(value: unknown, expected: readonly string[]): boolean {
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

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function safeFieldError(path: string, message: string): ConsoleFieldError {
  return { path, message }
}

function schemaFieldErrors(issues: readonly ZodIssue[], prefix: string): ConsoleFieldError[] {
  return issues.flatMap(issue => {
    if (issue.code === 'invalid_union') {
      // Ignore branches for other kinds/commands; never return schema messages or input values.
      const matching = issue.errors.filter(branch => !branch.some(error =>
        error.code === 'invalid_value' && ['kind', 'command'].includes(String(error.path.at(-1)))))
      if (matching.length === 1) return schemaFieldErrors(matching[0], prefix)
    }
    const path = issue.path.reduce<string>((result, segment) => typeof segment === 'number'
      ? `${result}[${segment}]` : /^[a-zA-Z][a-zA-Z0-9_]*$/.test(String(segment)) ? `${result}.${String(segment)}` : result, prefix)
    return [safeFieldError(path, issue.code)]
  })
}

function safeFields(fields: readonly ConsoleFieldError[]): readonly ConsoleFieldError[] {
  return fields.slice(0, 32).map((field) => ({
    path: typeof field.path === 'string' && field.path.length <= 128 ? field.path : '$',
    message: typeof field.message === 'string' && field.message.length <= 128
      ? field.message
      : 'schema_invalid',
  }))
}

function responseError<T>(
  error: ConsoleErrorCode,
  reason: ConsoleReason,
  fields?: readonly ConsoleFieldError[],
): ConsoleResponse<T> {
  return fields === undefined
    ? { ok: false, error, reason }
    : { ok: false, error, reason, fields: safeFields(fields) }
}

function emitSafely(
  options: ConsoleConfigControllerOptions,
  event: Omit<MirrorEvent, 'time'>,
): void {
  try {
    options.emit(event)
  } catch {
    // Console telemetry is observational and never gates the action result.
  }
}

function emitAction(
  options: ConsoleConfigControllerOptions,
  event: string,
  status: MirrorEvent['status'],
  reason: string,
  errorCode?: string,
): void {
  emitSafely(options, {
    module: 'config',
    event,
    status,
    ...(errorCode === undefined ? {} : { error_code: errorCode }),
    reason,
    source: 'runtime',
  })
}

function safeInitialResolution(
  options: ConsoleConfigControllerOptions,
): ModelSettingsResolution | null {
  try {
    return options.getModelSettings() ?? null
  } catch {
    return null
  }
}

function getService(options: ConsoleConfigControllerOptions): ConfigService | null {
  try {
    const service = options.getConfigService()
    return service === undefined || service === null ? null : service
  } catch {
    return null
  }
}

function stableValue(value: unknown, ancestors: Set<object> = new Set<object>()): unknown {
  if (Array.isArray(value)) {
    if (ancestors.has(value)) return '[cycle]'
    ancestors.add(value)
    try {
      return value.map((item) => stableValue(item, ancestors))
    } finally {
      ancestors.delete(value)
    }
  }

  if (typeof value === 'object' && value !== null) {
    if (ancestors.has(value)) return '[cycle]'
    ancestors.add(value)
    try {
      const output: Record<string, unknown> = {}
      for (const key of Object.keys(value).sort()) {
        output[key] = stableValue((value as Record<string, unknown>)[key], ancestors)
      }
      return output
    } finally {
      ancestors.delete(value)
    }
  }

  if (value === undefined) return '[undefined]'
  if (typeof value === 'number' && !Number.isFinite(value)) return String(value)
  return value
}

function digestFor(
  operation: ConfigOperation,
  from: 'active' | 'previous',
  to: 'draft' | 'active',
  expectedActiveVersion: number,
  changes: readonly RawConfigChange[],
): string {
  const input = stableValue({
    operation,
    from,
    to,
    expectedActiveVersion,
    changed: changes.map((change) => ({
      path: change.path,
      from: change.from,
      to: change.to,
    })),
  })
  const serialized = JSON.stringify(input) ?? ''
  return 'sha256:' + createHash('sha256').update(serialized, 'utf8').digest('hex')
}

function changeKind(path: string): 'model' | 'non_model' {
  return (MODEL_PATHS as readonly string[]).includes(path) ? 'model' : 'non_model'
}

function changeType(change: RawConfigChange): 'added' | 'removed' | 'updated' {
  if (change.from === undefined) return 'added'
  if (change.to === undefined) return 'removed'
  return 'updated'
}

function publicDiff(
  operation: ConfigOperation,
  from: 'active' | 'previous',
  to: 'draft' | 'active',
  expectedActiveVersion: number,
  changes: readonly RawConfigChange[],
): ConsoleConfigDiff {
  const changed = changes.map((change) => ({
    path: change.path,
    kind: changeKind(change.path),
    change: changeType(change),
  }))
  return {
    operation,
    from,
    to,
    expectedActiveVersion,
    changed,
    nonModelChanges: changed.some((change) => change.kind === 'non_model'),
    confirmationDigest: digestFor(operation, from, to, expectedActiveVersion, changes),
  }
}

function safeConfigView(config: MirrorConfig): ConsoleConfigSafeView {
  return {
    avatarCatalog: avatarCatalogFor(config),
    ...(config.presentation ? { presentation: structuredClone(config.presentation) } : {}),
    configVersion: config.configVersion,
    personaName: config.persona.name,
    voice: config.voice,
    idleSeconds: config.idleSeconds,
    wake: {
      phrase: config.wake.phrase,
      modelVersion: config.wake.modelVersion,
      packageId: config.wake.packageId,
    },
    faceModel: {
      detectorId: config.faceModel.detectorId,
      recognizerId: config.faceModel.recognizerId,
    },
    assets: {
      offlineLoopVideo: config.assets.offlineLoopVideo,
      avatarDir: config.assets.avatarDir,
      musicDir: config.assets.musicDir,
    },
    adapters: {
      lighting: config.adapters.lighting,
      fog: config.adapters.fog,
      music: config.adapters.music,
    },
    visualAssets: structuredClone(config.visualAssets),
    musicAssets: structuredClone(config.musicAssets),
    sceneActions: structuredClone(config.sceneActions),
    spells: structuredClone(config.spells),
    scenes: structuredClone(config.scenes),
  }
}

const DRAFT_REVISION_PATTERN = /^sha256:[0-9a-f]{64}$/
export const isConsoleDraftRevision = (value: unknown): value is string =>
  typeof value === 'string' && DRAFT_REVISION_PATTERN.test(value)

/** Everything a Console draft save replaces; the publish counter alone does not make an edit stale. */
function draftRevisionFor(config: MirrorConfig): string {
  const serialized = JSON.stringify(stableValue({ ...safeConfigView(config), configVersion: undefined })) ?? ''
  return 'sha256:' + createHash('sha256').update(serialized, 'utf8').digest('hex')
}

function configDiffFromService(
  result: ServiceConfigDiff,
): readonly RawConfigChange[] {
  return result.changed.map((change) => ({
    path: change.path,
    from: change.from,
    to: change.to,
  }))
}

function normalizeProbeResult(value: unknown): ConsoleDraftProbeResult {
  const result = readProperty(value, 'result')
  const reason = readProperty(value, 'reason')
  if (result === 'mock_passed') {
    return { result, reason: 'cause=all_configured_ids_observed' }
  }
  if (reason === 'cause=draft_invalid') return { result: 'failed', reason }
  return { result: 'failed', reason: 'cause=mock_probe_failed' }
}

function defaultDraftProbe(
  resolution: ModelSettingsResolution,
  now: string,
): ConsoleDraftProbeResult {
  try {
    const draft = resolution.draft
    const activeLike = {
      ...draft,
      slot: 'active' as const,
    } as ActiveModelSettings
    const session = createSessionModelSnapshot(activeLike, now)
    const job = createJobModelSnapshot(activeLike, now)
    const evidence = buildModelSettingsSimulatorEvidence(activeLike, session, job, {
      session: {
        realtimeDialogue: draft.realtimeDialogue,
        inputTranscription: draft.inputTranscription,
        voice: draft.voice,
      },
      job: { memoryExtractor: draft.memoryExtractor },
    })
    return evidence.result === 'mock_passed'
      ? { result: 'mock_passed', reason: 'cause=all_configured_ids_observed' }
      : { result: 'failed', reason: 'cause=mock_probe_failed' }
  } catch {
    return { result: 'failed', reason: 'cause=draft_invalid' }
  }
}

function sanitizeConfirmation(value: unknown): ConsoleDiffConfirmation | null {
  if (!exactKeys(value, CONFIRMATION_KEYS)) return null
  const operation = readProperty(value, 'operation')
  const expectedActiveVersion = readProperty(value, 'expectedActiveVersion')
  const changedPaths = readProperty(value, 'changedPaths')
  const nonModelChanges = readProperty(value, 'nonModelChanges')
  const confirmationDigest = readProperty(value, 'confirmationDigest')
  if (
    (operation !== 'publish' && operation !== 'rollback')
    || typeof expectedActiveVersion !== 'number'
    || !Number.isSafeInteger(expectedActiveVersion)
    || expectedActiveVersion < 1
    || !Array.isArray(changedPaths)
    || !changedPaths.every((path) => typeof path === 'string' && path.length > 0 && path.length <= 256)
    || typeof nonModelChanges !== 'boolean'
    || typeof confirmationDigest !== 'string'
    || !SAFE_DIGEST_PATTERN.test(confirmationDigest)
  ) {
    return null
  }
  return {
    operation,
    expectedActiveVersion,
    changedPaths,
    nonModelChanges,
    confirmationDigest,
  }
}

function samePaths(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  return left.every((path, index) => path === right[index])
}

function confirmationMatches(
  confirmation: ConsoleDiffConfirmation,
  diff: ConsoleConfigDiff,
): boolean {
  const expectedPaths = diff.changed.map((entry) => entry.path).slice().sort()
  return confirmation.operation === diff.operation
    && confirmation.expectedActiveVersion === diff.expectedActiveVersion
    && confirmation.nonModelChanges === diff.nonModelChanges
    && confirmation.confirmationDigest === diff.confirmationDigest
    && samePaths(confirmation.changedPaths, expectedPaths)
}

function draftInputValidation(value: unknown):
  | { readonly ok: true; readonly value: ConsoleConfigDraftInput }
  | { readonly ok: false; readonly fields: readonly ConsoleFieldError[] } {
  if (!exactKeys(value, [...SAFE_DRAFT_KEYS,
    ...(readProperty(value, 'presentation') === undefined ? [] : ['presentation']),
    ...(readProperty(value, 'avatarCatalog') === undefined ? [] : ['avatarCatalog'])])) {
    return { ok: false, fields: [safeFieldError('$', 'unrecognized_keys')] }
  }

  const stringFields = ['personaName', 'voice'] as const
  const catalog = readProperty(value, 'avatarCatalog')
  if (catalog !== undefined) {
    const parsed = avatarCatalogSchema.safeParse(catalog)
    if (!parsed.success) return { ok: false, fields: schemaFieldErrors(parsed.error.issues, 'avatarCatalog') }
  }
  for (const field of stringFields) {
    const fieldValue = readProperty(value, field)
    if (!nonEmptyString(fieldValue)) {
      return { ok: false, fields: [safeFieldError(field, 'invalid_type')] }
    }
  }

  const idleSeconds = readProperty(value, 'idleSeconds')
  if (typeof idleSeconds !== 'number' || !Number.isSafeInteger(idleSeconds) || idleSeconds < 1 || idleSeconds > 86_400) {
    return { ok: false, fields: [safeFieldError('idleSeconds', 'invalid_type')] }
  }

  for (const field of ['visualAssets', 'musicAssets', 'sceneActions', 'spells', 'scenes'] as const) {
    if (!Array.isArray(readProperty(value, field))) {
      return { ok: false, fields: [safeFieldError(field, 'invalid_type')] }
    }
  }
  const actionErrors = (readProperty(value, 'sceneActions') as unknown[]).flatMap((action, index) => {
    const parsed = sceneActionSchema.safeParse(action)
    return parsed.success ? [] : schemaFieldErrors(parsed.error.issues, `sceneActions[${index}]`)
  })
  if (actionErrors.length) return { ok: false, fields: actionErrors }

  const nested = [
    ['wake', ['phrase', 'modelVersion', 'packageId']],
    ['faceModel', ['detectorId', 'recognizerId']],
    ['assets', ['offlineLoopVideo', 'avatarDir', 'musicDir']],
    ['adapters', ['lighting', 'fog', 'music']],
  ] as const
  for (const [parent, keys] of nested) {
    const child = readProperty(value, parent)
    if (!exactKeys(child, keys)) {
      return { ok: false, fields: [safeFieldError(parent, 'unrecognized_keys')] }
    }
    for (const key of keys) {
      const childValue = readProperty(child, key)
      if (parent === 'adapters') {
        if (childValue !== 'mock' && childValue !== 'physical') {
          return { ok: false, fields: [safeFieldError(`${parent}.${key}`, 'invalid_enum_value')] }
        }
      } else if (!nonEmptyString(childValue)) {
        return { ok: false, fields: [safeFieldError(`${parent}.${key}`, 'invalid_type')] }
      }
    }
  }

  return {
    ok: true,
    value: {
      ...(readProperty(value, 'avatarCatalog') === undefined ? {} : {
        avatarCatalog: structuredClone(readProperty(value, 'avatarCatalog')) as ConsoleConfigDraftInput['avatarCatalog'],
      }),
      ...(readProperty(value, 'presentation') === undefined ? {} : {
        presentation: structuredClone(readProperty(value, 'presentation')) as ConsoleConfigDraftInput['presentation'],
      }),
      personaName: readProperty(value, 'personaName') as string,
      voice: readProperty(value, 'voice') as string,
      idleSeconds: idleSeconds as number,
      wake: {
        phrase: readProperty(readProperty(value, 'wake'), 'phrase') as string,
        modelVersion: readProperty(readProperty(value, 'wake'), 'modelVersion') as string,
        packageId: readProperty(readProperty(value, 'wake'), 'packageId') as string,
      },
      faceModel: {
        detectorId: readProperty(readProperty(value, 'faceModel'), 'detectorId') as string,
        recognizerId: readProperty(readProperty(value, 'faceModel'), 'recognizerId') as string,
      },
      assets: {
        offlineLoopVideo: readProperty(readProperty(value, 'assets'), 'offlineLoopVideo') as string,
        avatarDir: readProperty(readProperty(value, 'assets'), 'avatarDir') as string,
        musicDir: readProperty(readProperty(value, 'assets'), 'musicDir') as string,
      },
      adapters: {
        lighting: readProperty(readProperty(value, 'adapters'), 'lighting') as 'mock' | 'physical',
        fog: readProperty(readProperty(value, 'adapters'), 'fog') as 'mock' | 'physical',
        music: readProperty(readProperty(value, 'adapters'), 'music') as 'mock' | 'physical',
      },
      visualAssets: structuredClone(readProperty(value, 'visualAssets')) as ConsoleConfigDraftInput['visualAssets'],
      musicAssets: structuredClone(readProperty(value, 'musicAssets')) as ConsoleConfigDraftInput['musicAssets'],
      sceneActions: structuredClone(readProperty(value, 'sceneActions')) as ConsoleConfigDraftInput['sceneActions'],
      spells: structuredClone(readProperty(value, 'spells')) as ConsoleConfigDraftInput['spells'],
      scenes: structuredClone(readProperty(value, 'scenes')) as ConsoleConfigDraftInput['scenes'],
    },
  }
}

function modelDraftValidation(value: unknown):
  | { readonly ok: true; readonly value: ConsoleModelDraftInput }
  | { readonly ok: false; readonly fields: readonly ConsoleFieldError[] } {
  if (!exactKeys(value, MODEL_DRAFT_KEYS)) {
    return { ok: false, fields: [safeFieldError('$', 'unrecognized_keys')] }
  }
  for (const role of MODEL_DRAFT_KEYS) {
    if (!nonEmptyString(readProperty(value, role))) {
      return { ok: false, fields: [safeFieldError(role, 'invalid_type')] }
    }
  }
  return {
    ok: true,
    value: {
      realtimeDialogue: readProperty(value, 'realtimeDialogue') as string,
      inputTranscription: readProperty(value, 'inputTranscription') as string,
      memoryExtractor: readProperty(value, 'memoryExtractor') as string,
    },
  }
}

function mapConfigError<T>(
  error: unknown,
  operation: 'read' | 'save' | 'publish' | 'rollback',
): ConsoleResponse<T> {
  if (error instanceof ConfigServiceError) {
    if (error.code === 'config_schema_invalid') {
      return responseError('console_config_invalid', 'cause=config_schema_invalid', error.fields)
    }
    if (error.code === 'config_previous_unavailable') {
      return responseError('console_config_previous_unavailable', 'cause=previous_unavailable')
    }
  }
  if (operation === 'publish') {
    return responseError('console_config_publish_failed', 'cause=atomic_publish_failed')
  }
  if (operation === 'rollback') {
    return responseError('console_config_rollback_failed', 'cause=atomic_rollback_failed')
  }
  if (operation === 'read') {
    return responseError('console_not_ready', 'cause=config_service_unavailable')
  }
  return responseError('console_config_invalid', 'cause=config_service_unavailable')
}

function copyConfigInput(
  config: MirrorConfig,
  input: ConsoleConfigDraftInput,
): MirrorConfig {
  return projectActiveAvatar({
    ...config,
    ...(input.avatarCatalog ? { avatarCatalog: structuredClone(input.avatarCatalog) } : {}),
    persona: { ...config.persona, name: input.personaName },
    voice: input.voice,
    idleSeconds: input.idleSeconds,
    wake: { ...input.wake },
    faceModel: { ...input.faceModel },
    assets: { ...input.assets },
    adapters: { ...input.adapters },
    ...(input.presentation === undefined ? {} : { presentation: structuredClone(input.presentation) }),
    visualAssets: structuredClone(input.visualAssets) as MirrorConfig['visualAssets'],
    musicAssets: structuredClone(input.musicAssets) as MirrorConfig['musicAssets'],
    sceneActions: structuredClone(input.sceneActions) as MirrorConfig['sceneActions'],
    spells: structuredClone(input.spells) as MirrorConfig['spells'],
    scenes: structuredClone(input.scenes) as MirrorConfig['scenes'],
  })
}

function copyModelInput(
  config: MirrorConfig,
  input: ConsoleModelDraftInput,
): MirrorConfig {
  return {
    ...config,
    aiModels: {
      ...config.aiModels,
      realtimeDialogue: { ...config.aiModels.realtimeDialogue, modelId: input.realtimeDialogue },
      inputTranscription: { ...config.aiModels.inputTranscription, modelId: input.inputTranscription },
      memoryExtractor: { ...config.aiModels.memoryExtractor, modelId: input.memoryExtractor },
    },
  }
}

function snapshotSlot(
  settings: ModelSettingsResolution['active'] | ModelSettingsResolution['draft'] | ModelSettingsResolution['previous'],
  role: ConsoleModelRole,
): { readonly configVersion: number; readonly fingerprint: string; readonly modelId: string } {
  return {
    configVersion: settings.configVersion,
    fingerprint: settings.fingerprint,
    modelId: settings[role],
  }
}

function runtimeSlot(
  runtime: ConsoleRuntimeSnapshot | null,
  role: ConsoleModelRole,
  baseline: ReturnType<typeof snapshotSlot>,
): ReturnType<typeof snapshotSlot> {
  if (runtime === null) return baseline
  if (role === 'memoryExtractor') {
    const job = runtime.job
    if (job === null) return baseline
    return {
      configVersion: job.configVersion,
      fingerprint: job.fingerprint,
      modelId: job.memoryExtractor,
    }
  }
  const session = runtime.session
  if (session === null) return baseline
  return {
    configVersion: session.configVersion,
    fingerprint: session.fingerprint,
    modelId: role === 'realtimeDialogue' ? session.realtimeDialogue : session.inputTranscription,
  }
}

function makeRuntimeSnapshot(
  active: ModelSettingsResolution['active'],
  takenAt: string,
  label: ConsoleRuntimeSnapshot['label'],
): ConsoleRuntimeSnapshot {
  const activeLike = active as ActiveModelSettings
  const session = createSessionModelSnapshot(activeLike, takenAt)
  const job = createJobModelSnapshot(activeLike, takenAt)
  return Object.freeze({
    label,
    source: 'simulator' as const,
    session,
    job,
  })
}

function runtimePending(
  runtimeLoaded: ReturnType<typeof snapshotSlot>,
  active: ReturnType<typeof snapshotSlot>,
  role: ConsoleModelRole,
): 'none' | 'next_session' | 'next_job' {
  if (runtimeLoaded.configVersion === active.configVersion && runtimeLoaded.fingerprint === active.fingerprint) {
    return 'none'
  }
  return role === 'memoryExtractor' ? 'next_job' : 'next_session'
}

export function createConsoleConfigController(
  options: ConsoleConfigControllerOptions,
): ConsoleConfigController {
  let cachedResolution = safeInitialResolution(options)
  let resolutionStale = false
  let draftTest: ConsoleDraftTestResult | null = null
  let runtimeCurrent: ConsoleRuntimeSnapshot | null = null
  let runtimeOld: ConsoleRuntimeSnapshot | null = null
  let runtimeNew: ConsoleRuntimeSnapshot | null = null

  async function wakeConfigIsValid(wake: MirrorConfig['wake'], tuning?: AvatarWakeTuning): Promise<boolean> {
    if (options.validateWakeConfig === undefined) return true
    try {
      return await Promise.resolve(options.validateWakeConfig(wake, tuning))
    } catch {
      return false
    }
  }

  function wakeConfigChanged(slots: ConfigSlots): boolean {
    return slots.active.wake.phrase !== slots.draft.wake.phrase
      || slots.active.wake.modelVersion !== slots.draft.wake.modelVersion
      || slots.active.wake.packageId !== slots.draft.wake.packageId
  }

  async function changedWakeConfigsAreValid(slots: ConfigSlots): Promise<boolean> {
    const current = avatarCatalogFor(slots.active)
    const draft = avatarCatalogFor(slots.draft)
    const packageChanged = slots.active.wake.packageId !== slots.draft.wake.packageId
      || slots.active.wake.modelVersion !== slots.draft.wake.modelVersion
    const configs = draft.avatars.filter(avatar => packageChanged
      || !current.avatars.some(old => old.id === avatar.id
        && old.wakePhrase === avatar.wakePhrase
        && JSON.stringify(old.wakeTuning) === JSON.stringify(avatar.wakeTuning)))
      .map(avatar => ({
        wake: { ...slots.draft.wake, phrase: avatar.wakePhrase ?? slots.draft.wake.phrase },
        tuning: avatar.wakeTuning,
      }))
    for (const avatar of draft.avatars) {
      const old = current.avatars.find(candidate => candidate.id === avatar.id)
      const phrase = avatar.magicWakePhrase ?? DEFAULT_WAKE_PHRASE
      if (packageChanged || phrase !== (old?.magicWakePhrase ?? DEFAULT_WAKE_PHRASE)) {
        configs.push({ wake: { ...slots.draft.wake, phrase }, tuning: undefined })
      }
      const studio = avatar.experience?.studio
      if ((packageChanged && studio?.wakePhrase) || studioWakePhrase(studio) !== studioWakePhrase(old?.experience?.studio)) {
        configs.push({ wake: { ...slots.draft.wake, phrase: studioWakePhrase(studio) }, tuning: undefined })
      }
    }
    if (wakeConfigChanged(slots)) configs.push({ wake: { ...slots.draft.wake }, tuning: undefined })
    const seen = new Set<string>()
    for (const config of configs) {
      const key = JSON.stringify(config)
      if (seen.has(key)) continue
      seen.add(key)
      if (!(await wakeConfigIsValid(config.wake, config.tuning))) return false
    }
    return true
  }

  async function readState(): Promise<ControllerState | null> {
    const service = getService(options)
    if (service === null) return null
    const slots = await service.read()
    options.onSlotsRead?.(slots)
    const resolution = resolveModelSettings(slots)
    cachedResolution = resolution
    return { service, slots, resolution }
  }

  async function readOperationDiff(
    operation: ConfigOperation,
    existingState?: ControllerState,
  ): Promise<OperationDiff | null> {
    const state = existingState ?? await readState()
    if (state === null) return null
    const from: 'active' | 'previous' = operation === 'publish' ? 'active' : 'previous'
    const to: 'draft' | 'active' = operation === 'publish' ? 'draft' : 'active'
    const serviceDiff = makeConfigDiff(state.slots[from], state.slots[to])
    const changes = configDiffFromService(serviceDiff)
    return {
      operation,
      from,
      to,
      expectedActiveVersion: state.slots.active.configVersion,
      changes,
      publicDiff: publicDiff(
        operation,
        from,
        to,
        state.slots.active.configVersion,
        changes,
      ),
    }
  }

  function currentDraftTest(resolution: ModelSettingsResolution): ConsoleDraftTestResult | null {
    if (draftTest === null) return null
    if (
      draftTest.configVersion !== resolution.draft.configVersion
      || draftTest.fingerprint !== resolution.draft.fingerprint
    ) {
      draftTest = null
      return null
    }
    return draftTest
  }

  async function getConfig(): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    const service = getService(options)
    if (service === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
    try {
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      const publish = await readOperationDiff('publish', state)
      const rollback = await readOperationDiff('rollback', state)
      if (publish === null || rollback === null) {
        return responseError('console_not_ready', 'cause=config_service_unavailable')
      }
      return {
        ok: true,
        value: {
          wakeTuningDefaults: await options.getWakeTuningDefaults?.(state.slots.draft.wake).catch(() => null) ?? null,
          active: safeConfigView(state.slots.active),
          draft: safeConfigView(state.slots.draft),
          previous: safeConfigView(state.slots.previous),
          publishDiff: publish.publicDiff,
          rollbackDiff: rollback.publicDiff,
          draftTest: currentDraftTest(state.resolution),
          draftRevision: draftRevisionFor(state.slots.draft),
        },
      }
    } catch (error) {
      return mapConfigError(error, 'read')
    }
  }

  function makeModelsPayload(resolution: ModelSettingsResolution): ConsoleModelsPayload {
    const current = runtimeCurrent
    const cards = MODEL_ROLES.map((role) => {
      const draft = snapshotSlot(resolution.draft, role)
      const publishedActive = snapshotSlot(resolution.active, role)
      const previous = snapshotSlot(resolution.previous, role)
      const runtimeLoaded = runtimeSlot(current, role, publishedActive)
      return {
        role,
        label: MODEL_LABELS[role],
        draft,
        publishedActive,
        runtimeLoaded,
        previous,
        pending: runtimePending(runtimeLoaded, publishedActive, role),
      }
    })
    return {
      cards,
      runtime: {
        current: runtimeCurrent,
        old: runtimeOld,
        new: runtimeNew,
      },
      latestTest: currentDraftTest(resolution),
    }
  }

  async function getModels(): Promise<ConsoleResponse<ConsoleModelsPayload>> {
    if (!(await refreshIfStale())) return responseError('console_config_refresh_failed', 'cause=refresh_failed')
    const service = getService(options)
    if (service === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
    try {
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      return { ok: true, value: makeModelsPayload(state.resolution) }
    } catch (error) {
      return mapConfigError(error, 'read')
    }
  }

  async function saveDraft(input: unknown, baseRevision?: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    const validation = draftInputValidation(input)
    if (baseRevision !== undefined && !isConsoleDraftRevision(baseRevision)) {
      emitAction(options, 'config_draft_rejected', 'failed', 'cause=payload_schema_invalid', 'console_config_invalid')
      return responseError('console_config_invalid', 'cause=payload_schema_invalid', [safeFieldError('baseRevision', 'invalid_type')])
    }
    if (!validation.ok) {
      emitAction(options, 'config_draft_rejected', 'failed', 'cause=payload_schema_invalid', 'console_config_invalid')
      return responseError('console_config_invalid', 'cause=payload_schema_invalid', validation.fields)
    }
    const service = getService(options)
    if (service === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
    try {
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      // Another Console (or tab) saved since this editor loaded: never overwrite it.
      if (baseRevision !== undefined && baseRevision !== draftRevisionFor(state.slots.draft)) {
        emitAction(options, 'config_draft_rejected', 'failed', 'cause=draft_conflict', 'console_config_draft_conflict')
        return responseError('console_config_draft_conflict', 'cause=draft_conflict')
      }
      await state.service.saveDraft(copyConfigInput(state.slots.draft, validation.value))
      draftTest = null
      emitAction(
        options,
        'config_draft_saved',
        'success',
        'operation=save_draft;config_version=' + String(state.slots.active.configVersion),
      )
      return getConfig()
    } catch (error) {
      emitAction(options, 'config_draft_rejected', 'failed', 'cause=config_service_unavailable', 'console_config_invalid')
      return mapConfigError(error, 'save')
    }
  }

  async function saveModelDraft(input: unknown): Promise<ConsoleResponse<ConsoleModelsPayload>> {
    const validation = modelDraftValidation(input)
    if (!validation.ok) {
      emitAction(options, 'config_draft_rejected', 'failed', 'cause=payload_schema_invalid', 'console_config_invalid')
      return responseError('console_config_invalid', 'cause=payload_schema_invalid', validation.fields)
    }
    const service = getService(options)
    if (service === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
    try {
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      await state.service.saveDraft(copyModelInput(state.slots.draft, validation.value))
      draftTest = null
      emitAction(
        options,
        'config_draft_saved',
        'success',
        'operation=save_model_draft;role_count=3;config_version=' + String(state.slots.active.configVersion),
      )
      return getModels()
    } catch (error) {
      emitAction(options, 'config_draft_rejected', 'failed', 'cause=config_service_unavailable', 'console_config_invalid')
      return mapConfigError(error, 'save')
    }
  }

  async function testDraft(): Promise<ConsoleResponse<ConsoleDraftTestResult>> {
    if (!(await refreshIfStale())) return responseError('console_config_refresh_failed', 'cause=refresh_failed')
    const service = getService(options)
    if (service === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
    try {
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      let probeResult: ConsoleDraftProbeResult
      if (!(await sceneAssetsAreValid(state.slots.draft))
        || !(await changedWakeConfigsAreValid(state.slots))) {
        probeResult = { result: 'failed', reason: 'cause=draft_invalid' }
      } else try {
        probeResult = options.mockDraftProbe === undefined
          ? defaultDraftProbe(state.resolution, options.now())
          : normalizeProbeResult(await Promise.resolve(options.mockDraftProbe(state.resolution.draft, state.slots)))
      } catch {
        probeResult = { result: 'failed', reason: 'cause=mock_probe_failed' }
      }
      const result: ConsoleDraftTestResult = Object.freeze({
        result: probeResult.result,
        source: 'simulator',
        configVersion: state.resolution.draft.configVersion,
        fingerprint: state.resolution.draft.fingerprint,
        roleCount: 3,
        reason: probeResult.reason,
      })
      draftTest = result
      emitAction(
        options,
        'model_settings_simulated',
        result.result === 'mock_passed' ? 'success' : 'failed',
        'operation=test_draft;result=' + result.result + ';role_count=3;config_version=' + String(result.configVersion) + ';cause=' + result.reason.slice('cause='.length),
        result.result === 'mock_passed' ? undefined : 'model_settings_simulator_mismatch',
      )
      return { ok: true, value: result }
    } catch (error) {
      return mapConfigError(error, 'read')
    }
  }

  function invalidConfirmation<T>(): ConsoleResponse<T> {
    emitAction(options, 'config_diff_rejected', 'failed', 'cause=confirmation_invalid', 'console_config_confirmation_invalid')
    return responseError('console_config_confirmation_invalid', 'cause=confirmation_invalid')
  }

  async function sceneAssetsAreValid(config: MirrorConfig): Promise<boolean> {
    try {
      return options.validateSceneAssets === undefined || await options.validateSceneAssets(config)
    } catch {
      return false
    }
  }

  async function attemptRefresh(): Promise<ConsoleConfigRefreshResult> {
    try {
      return await options.refreshConfig()
    } catch {
      return { ok: false, error: 'console_config_refresh_failed', reason: 'cause=refresh_failed' }
    }
  }

  // A failed post-mutation refresh is re-attempted by the next guarded call, so the Console can always repair it.
  async function refreshIfStale(): Promise<boolean> {
    if (!resolutionStale) return true
    const refreshed = await attemptRefresh()
    if (!refreshed.ok) {
      emitAction(options, 'config_refresh_failed', 'failed', 'cause=refresh_failed', 'console_config_refresh_failed')
      return false
    }
    resolutionStale = false
    cachedResolution = refreshed.resolution
    draftTest = null
    emitAction(options, 'config_refresh_recovered', 'success', 'cause=refresh_retried')
    return true
  }

  async function refreshAfterMutation(): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    let refreshed = await attemptRefresh()
    // Main's refresh is a serialized, idempotent re-read, so one immediate retry is safe.
    if (!refreshed.ok) refreshed = await attemptRefresh()
    if (!refreshed.ok) {
      resolutionStale = true
      cachedResolution = null
      emitAction(options, 'config_refresh_failed', 'failed', 'cause=refresh_failed', 'console_config_refresh_failed')
      return responseError('console_config_refresh_failed', 'cause=refresh_failed')
    }
    resolutionStale = false
    cachedResolution = refreshed.resolution
    draftTest = null
    const config = await getConfig()
    if (!config.ok) {
      emitAction(options, 'config_refresh_failed', 'failed', 'cause=refresh_failed', 'console_config_refresh_failed')
      return responseError('console_config_refresh_failed', 'cause=refresh_failed')
    }
    return config
  }

  async function publish(confirmation: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    emitAction(options, 'config_publish_requested', 'info', 'operation=publish;action=requested')
    const parsed = sanitizeConfirmation(confirmation)
    if (parsed === null || parsed.operation !== 'publish') return invalidConfirmation()
    if (!(await refreshIfStale())) return responseError('console_config_refresh_failed', 'cause=refresh_failed')
    try {
      const currentDiff = await readOperationDiff('publish')
      if (currentDiff === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      if (!confirmationMatches(parsed, currentDiff.publicDiff)) {
        emitAction(options, 'config_diff_rejected', 'failed', 'cause=diff_stale', 'console_config_diff_stale')
        return responseError('console_config_diff_stale', 'cause=diff_stale')
      }
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      const matchingTest = currentDraftTest(state.resolution)
      if (matchingTest === null) return responseError('console_config_not_tested', 'cause=draft_not_tested')
      if (matchingTest.result !== 'mock_passed') {
        return responseError('console_config_test_failed', 'cause=draft_test_failed')
      }
      if (!(await sceneAssetsAreValid(state.slots.draft))
        || !(await changedWakeConfigsAreValid(state.slots))) {
        draftTest = null
        return responseError('console_config_test_failed', 'cause=draft_test_failed')
      }
      if (avatarCatalogFor(state.slots.active).activeAvatarId !== avatarCatalogFor(state.slots.draft).activeAvatarId
        && options.getLifecycle?.() !== 'dormant') {
        return responseError('console_config_publish_failed', 'cause=avatar_switch_requires_dormant')
      }
      const switching = avatarCatalogFor(state.slots.active).activeAvatarId !== avatarCatalogFor(state.slots.draft).activeAvatarId
      const release = switching ? options.acquireAvatarSwitch?.() : undefined
      if (release === null) return responseError('console_config_publish_failed', 'cause=avatar_switch_requires_dormant')
      try {
        await state.service.publish()
        if (runtimeCurrent !== null) runtimeOld = runtimeCurrent
        runtimeNew = null
        return await refreshAfterMutation()
      } finally { release?.() }
    } catch (error) {
      return mapConfigError(error, 'publish')
    }
  }

  async function rollback(confirmation: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    emitAction(options, 'config_rollback_requested', 'info', 'operation=rollback;action=requested')
    const parsed = sanitizeConfirmation(confirmation)
    if (parsed === null || parsed.operation !== 'rollback') return invalidConfirmation()
    if (!(await refreshIfStale())) return responseError('console_config_refresh_failed', 'cause=refresh_failed')
    try {
      const currentDiff = await readOperationDiff('rollback')
      if (currentDiff === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      if (!confirmationMatches(parsed, currentDiff.publicDiff)) {
        emitAction(options, 'config_diff_rejected', 'failed', 'cause=diff_stale', 'console_config_diff_stale')
        return responseError('console_config_diff_stale', 'cause=diff_stale')
      }
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      if (avatarCatalogFor(state.slots.active).activeAvatarId !== avatarCatalogFor(state.slots.previous).activeAvatarId
        && options.getLifecycle?.() !== 'dormant') {
        return responseError('console_config_rollback_failed', 'cause=avatar_switch_requires_dormant')
      }
      const switching = avatarCatalogFor(state.slots.active).activeAvatarId !== avatarCatalogFor(state.slots.previous).activeAvatarId
      const release = switching ? options.acquireAvatarSwitch?.() : undefined
      if (release === null) return responseError('console_config_rollback_failed', 'cause=avatar_switch_requires_dormant')
      try {
        await state.service.rollback()
        if (runtimeCurrent !== null) runtimeOld = runtimeCurrent
        runtimeNew = null
        return await refreshAfterMutation()
      } finally { release?.() }
    } catch (error) {
      return mapConfigError(error, 'rollback')
    }
  }

  async function createInitialRuntimeSnapshotsForTest(): Promise<ConsoleRuntimeSnapshot> {
    const state = await readState()
    const resolution = state?.resolution ?? cachedResolution
    if (state === null || resolution === null) throw new Error('console_not_ready')
    const snapshot = makeRuntimeSnapshot(resolution.active, options.now(), 'current')
    runtimeCurrent = snapshot
    runtimeOld = null
    runtimeNew = null
    return snapshot
  }

  async function createNextRuntimeSnapshots(): Promise<ConsoleResponse<ConsoleRuntimeSnapshotResult>> {
    if (!safeDeveloperMode(options)) {
      const result: ConsoleRuntimeSnapshotResult = {
        result: 'failed',
        source: 'simulator',
        reason: 'cause=developer_mode_disabled',
      }
      emitAction(options, 'runtime_snapshot_created', 'failed', result.reason)
      return { ok: true, value: result }
    }
    if (!(await refreshIfStale())) {
      const result: ConsoleRuntimeSnapshotResult = {
        result: 'failed',
        source: 'simulator',
        reason: 'cause=refresh_failed',
      }
      emitAction(options, 'runtime_snapshot_created', 'failed', result.reason)
      return { ok: true, value: result }
    }
    try {
      const state = await readState()
      if (state === null) return responseError('console_not_ready', 'cause=config_service_unavailable')
      runtimeNew = makeRuntimeSnapshot(state.resolution.active, options.now(), 'new')
      const result: ConsoleRuntimeSnapshotResult = {
        result: 'mock_passed',
        source: 'simulator',
        reason: 'cause=next_snapshot_created',
      }
      emitAction(options, 'runtime_snapshot_created', 'success', result.reason)
      return { ok: true, value: result }
    } catch {
      const result: ConsoleRuntimeSnapshotResult = {
        result: 'failed',
        source: 'simulator',
        reason: 'cause=refresh_failed',
      }
      emitAction(options, 'runtime_snapshot_created', 'failed', result.reason)
      return { ok: true, value: result }
    }
  }

  async function deleteAvatar(id: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(id)) return responseError('console_request_invalid', 'cause=payload_schema_invalid')
    try {
      const state = await readState()
      if (!state) return responseError('console_not_ready', 'cause=config_service_unavailable')
      await state.service.deleteAvatar(id)
      draftTest = null
      return await refreshAfterMutation()
    } catch (error) { return mapConfigError(error, 'save') }
  }

  async function loadAvatar(id: unknown): Promise<ConsoleResponse<ConsoleConfigPayload>> {
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(id)) return responseError('console_request_invalid', 'cause=payload_schema_invalid')
    if (options.getLifecycle?.() !== 'dormant') return responseError('console_config_publish_failed', 'cause=avatar_switch_requires_dormant')
    try {
      const state = await readState()
      if (!state) return responseError('console_not_ready', 'cause=config_service_unavailable')
      const catalog = avatarCatalogFor(state.slots.active)
      if (!catalog.avatars.some(a => a.id === id)) return responseError('console_request_invalid', 'cause=payload_schema_invalid')
      if ((await state.service.diff('active', 'draft')).changed.length) return responseError('console_config_publish_failed', 'cause=avatar_draft_unsaved')
      if (catalog.activeAvatarId === id) return getConfig()
      const candidate = projectActiveAvatar({ ...state.slots.active, avatarCatalog: { ...catalog, activeAvatarId: id } })
      if (!(await sceneAssetsAreValid(candidate))) return responseError('console_config_test_failed', 'cause=draft_test_failed')
      const release = options.acquireAvatarSwitch?.()
      if (release === null || options.getLifecycle?.() !== 'dormant') { release?.(); return responseError('console_config_publish_failed', 'cause=avatar_switch_requires_dormant') }
      try {
        await state.service.saveDraft(candidate)
        try {
          await state.service.publish()
        } catch (error) {
          // publish compensates its slot transaction, whose starting draft is
          // our temporary load candidate. Restore the operator's original draft.
          const after = await state.service.read()
          if (after.active.configVersion === state.slots.active.configVersion) {
            await state.service.saveDraft(state.slots.draft)
          }
          throw error
        }
        runtimeNew = null
        return await refreshAfterMutation()
      } finally { release?.() }
    } catch (error) { return mapConfigError(error, 'publish') }
  }

  // Keep Console reads and mutations outside another operation's multi-slot
  // transaction. Internal calls use the functions directly (no recursive queue).
  let pending: Promise<unknown> = Promise.resolve()
  function serial<A extends unknown[], R>(operation: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
    return (...args) => {
      const result = pending.then(() => operation(...args))
      pending = result.catch(() => undefined)
      return result
    }
  }
  return {
    deleteAvatar: serial(deleteAvatar),
    loadAvatar: serial(loadAvatar),
    getConfig: serial(getConfig),
    getModels: serial(getModels),
    saveModelDraft: serial(saveModelDraft),
    saveDraft: serial(saveDraft),
    testDraft: serial(testDraft),
    publish: serial(publish),
    rollback: serial(rollback),
    createNextRuntimeSnapshots: serial(createNextRuntimeSnapshots),
    createInitialRuntimeSnapshotsForTest: serial(createInitialRuntimeSnapshotsForTest),
  }
}

function safeDeveloperMode(options: ConsoleConfigControllerOptions): boolean {
  try {
    return options.getDeveloperMode() === true
  } catch {
    return false
  }
}
