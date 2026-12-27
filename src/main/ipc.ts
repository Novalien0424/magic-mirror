import { spokenCommandKey } from '../shared/spoken-command'
import { LIVE_CONFIG } from '../shared/live-config'
import { parseLiveSessionOffer } from './realtime/live-session-broker'
import { getAudioPreferences, saveAudioPreferences } from './audio-preferences'
import { isWebConsoleEvent } from './web-console'
import { isConsoleDraftRevision } from './console-config'
import { createMediaSkillRuntime } from './avatar/media-skill-runtime'
import { registerStudioIpc } from './studio/studio-ipc'
import { isImageSkillId } from '../shared/image-skill'
import { registerImageSkillIpc } from './studio/image-skill-ipc'
import { createAvatarImageService } from './avatar/image-service'
import { defaultExperience } from '../shared/portrait-studio'
import { DEFAULT_MEDIA_SKILL, parseMediaSkillRequest } from '../shared/media-skill'
import { folderMediaSkill, isFolderMediaId, validMediaAliases, type FolderMediaEntry, type MediaFolderCommand, type MediaFoldersView } from '../shared/media-folders'
import { parseMediaDiscoveryRequest, rankMediaResources, type MediaDiscoveryReply } from '../shared/media-discovery'
import { mediaClueKey } from '../shared/media-clue'
import { mediaPhoneticKey } from '../shared/media-phonetics'
import { parseYoutubeSearchRequest, type YoutubeSearchReply } from '../shared/youtube-search'
import { youtubeVideoId } from '../shared/youtube-media'
import { wakeCalibrationCommandSchema } from '../shared/wake-calibration'
import { parseAvatarSessionSettings, studioToolSpecs } from '../shared/avatar-prompt'
import { parseSceneTestScope } from '../shared/scene-test-scope'
import { canUseAvatarAction, canUseAvatarResource, parseAvatarModelReference } from '../shared/avatar-profiles'
import type { CameraSnapshot } from '../shared/camera-tracking'
import { parsePresentation } from '../shared/presentation'
import { parseAvatarLibraryLabelRequest } from '../shared/avatar-library'
import { isAudioDeviceState, parseAudioPreferences } from '../shared/audio-devices'
import { voiceEffectsSchema } from '../shared/voice-effects-schema'
import { VISUAL_FADE_MAX_MS } from '../shared/types'
import type {
  AppSnapshot,
  MirrorEvent,
  MirrorConfig,
  ManagedVisualAsset,
  OpStatus,
  PendingVisualAsset,
  SceneActionDefinition,
  SceneActionCommandContext,
  SceneActionRendererReport,
  ScenePublicCatalog,
  SceneRunResult,
  SceneStartResult,
  SceneStatusEvent,
  SceneVisualPlaybackReport,
  SimulatorCommand,
  SimulatorResult,
  VisualAssetProbe,
} from '../shared/types'
import type {
  AvatarControlCommand,
  LiveSessionOffer,
  LiveSessionAnswer,
  AvatarRuntimeSnapshot,
  ConsoleChannelMap,
  MirrorChannelMap,
  MirrorWindowKind,
  RealtimeRuntimeCommand,
  RealtimeRuntimeOutcomeOperation,
  RealtimeRuntimeOutcomeReport,
  RealtimeRuntimeOutcomeStatus,
  RealtimeSessionIdentity,
  RealtimeFailureReport,
  RealtimeRendererMetadataKind,
  RealtimeRendererMetadataReport,
  RealtimeRendererMetadataStatus,
  RealtimeSessionStartBundleValue,
  TransientRealtimeSecretInput,
  TransientRealtimeSecretResult,
} from '../shared/bridge'
import { AVATAR_RUNTIME_STATES } from '../shared/bridge'
import type {
  ConsoleErrorCode,
  ConsoleLifecycleAction,
  ConsoleLifecycleActionResult,
  ConsoleReason,
  ConsoleResponse,
  PhaseTestPhase,
} from '../shared/console-types'
import { projectAppSnapshot, type BootRuntime } from './boot'
import type { ConsoleDataPlane } from './console-data'
import type { RealtimeSessionStartBundle } from './realtime/session-start-bundle'
import type { RealtimeFailureKind } from '../shared/realtime-recovery'
import { createSceneRuntime, type SceneRuntime, type SceneRuntimeEvent } from './scenes/scene-runtime'
import {
  createMockPhysicalAdapter,
  createUnavailablePhysicalAdapter,
  type PhysicalSceneAdapter,
} from './scenes/adapters'

export const MIRROR_IPC_CHANNELS: MirrorChannelMap = Object.freeze({
  getSnapshot: 'mirror:get-snapshot',
  snapshot: 'mirror:snapshot',
  requestRealtimeClientSecret: 'mirror:request-realtime-client-secret',
  openLiveSession: 'mirror:open-live-session',
  realtimeRuntimeCommand: 'mirror:realtime-runtime-command',
  interrupt: 'mirror:interrupt',
  reportRealtimeRuntimeOutcome: 'mirror:report-realtime-runtime-outcome',
  reportRealtimeFailure: 'mirror:report-realtime-failure',
  reportRealtimeMetadata: 'mirror:report-realtime-metadata',
  sleepRequest: 'mirror:sleep-request',
  avatarControl: 'mirror:avatar-control',
  reportAvatarRuntime: 'mirror:report-avatar-runtime',
  reportSceneAction: 'mirror:report-scene-action',
  reportSceneVisual: 'mirror:report-scene-visual',
  mediaSkill: 'mirror:media-skill',
  findMedia: 'mirror:find-media',
  searchYoutube: 'mirror:search-youtube',
  setDeveloperMode: 'mirror:set-developer-mode',
  readDeveloperFrame: 'mirror:read-developer-frame',
  getSceneCatalog: 'mirror:get-scene-catalog',
  triggerScene: 'mirror:trigger-scene',
  stopScene: 'mirror:stop-scene',
  sceneStatus: 'mirror:scene-status',
  ready: 'boot:renderer-ready',
})

export const CONSOLE_IPC_CHANNELS: ConsoleChannelMap = Object.freeze({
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
  saveModelDraft: 'console:save-model-draft',
  saveDraft: 'console:save-draft',
  loadAvatar: 'console:load-avatar',
  deleteAvatar: 'console:delete-avatar',
  testDraft: 'console:test-draft',
  publish: 'console:publish',
  rollback: 'console:rollback',
  nextRuntime: 'console:create-next-runtime',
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
  ready: 'boot:renderer-ready',
})

type MetadataEvent = Omit<MirrorEvent, 'time'>

interface WebContentsLike {
  readonly id: number
  readonly mainFrame: unknown
  readonly isDestroyed?: () => boolean
  readonly send: (channel: string, ...payload: readonly unknown[]) => void
}

interface TrackedWindowLike {
  readonly webContents: WebContentsLike
  readonly webContentsId?: number
  readonly isDestroyed?: () => boolean
}

export type TrackedWindows =
  | Readonly<Partial<Record<MirrorWindowKind, TrackedWindowLike>>>
  | ReadonlyMap<MirrorWindowKind, TrackedWindowLike>

export interface IpcMainRegistrar {
  handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown): void
  on(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown): void
}

export interface IpcEventSink {
  emit(event: MetadataEvent): void
}

export type SenderRejectionReason =
  'unknown_sender'
  | 'sender_frame_invalid'
  | 'web_contents_mismatch'
  | 'window_destroyed'

export interface RegisterIpcHandlersOptions {
  readonly onConsoleSceneStatus?: (status: SceneStatusEvent) => void
  readonly isShuttingDown?: () => boolean
  readonly youtube?: import('../shared/youtube-media').YoutubePlayer
  /** Release (true) or restore (false) the Dormant wake microphone around an online song. */
  readonly mediaWakeMicrophone?: (released: boolean) => unknown | PromiseLike<unknown>
  readonly searchYoutube?: import('./avatar/youtube-search').YoutubeSearch
  readonly captureCamera?: (preview: boolean) => Promise<CameraSnapshot | null>
  /** Fits a camera question's picture to the Realtime connection; null when it cannot fit. */
  readonly fitCameraQuestionImage?: (frame: CameraSnapshot) => CameraSnapshot | null
  readonly mediaFolders?: (request: MediaFolderCommand) => Promise<MediaFoldersView>
  readonly getFolderMedia?: (avatarId: string) => FolderMediaEntry[]
  /** Copies linked-folder media for local playback; false when it cannot be read in time. */
  readonly prepareFolderMedia?: (assetId: string, avatarId: string) => Promise<boolean>
  /** Keeps the Interactive Studio ChatGPT sign-in refreshed in the background. */
  readonly keepChatgptSignedIn?: boolean
  /** The Mirror's Conversation / Interactive Studio switch. */
  readonly mirrorMode?: import('./mirror-mode').MirrorModeStore
  readonly wakeCalibration?: (command: import('../shared/wake-calibration').WakeCalibrationCommand) => Promise<import('../shared/wake-calibration').WakeCalibrationSnapshot>
  readonly voicePreview?: import('./realtime/voice-preview').VoicePreviewLease
  readonly openLiveSession?: (offer: LiveSessionOffer, signal: AbortSignal) => Promise<LiveSessionAnswer>
  readonly getWakeInput?: () => import('../shared/wake-input').WakeInputSnapshot | undefined
  readonly importAvatarModel?: () => Promise<import('../shared/avatar-profiles').AvatarModel | null>
  readonly listAvatarModels?: () => Promise<import('../shared/avatar-library').AvatarLibrary>
  readonly saveAvatarModelLabel?: (request: import('../shared/avatar-library').AvatarLibraryLabelRequest) => Promise<import('../shared/avatar-profiles').AvatarModel>
  readonly ipcMain: IpcMainRegistrar
  readonly runtime: Pick<BootRuntime, 'snapshot' | 'handleSimulator' | 'manualStart' | 'manualStop'> & {
    readonly console?: ConsoleDataPlane
    readonly requestRealtimeClientSecret?: () => Promise<Readonly<RealtimeSessionStartBundle>>
    readonly isRealtimeSessionCurrent?: BootRuntime['isRealtimeSessionCurrent']
    readonly handleRealtimeRuntimeOutcome?: (
      report: RealtimeRuntimeOutcomeReport,
    ) => unknown
    readonly handleRealtimeFailure?: (
      report: RealtimeFailureReport,
    ) => unknown | PromiseLike<unknown>
    readonly requestSleep?: () => unknown | PromiseLike<unknown>
    readonly noteSceneActivity?: BootRuntime['noteSceneActivity']
    readonly noteRealtimeActivity?: BootRuntime['noteRealtimeActivity']
    readonly getPublishedSceneConfigForRuntime?: BootRuntime['getPublishedSceneConfigForRuntime']
    readonly getMagicWakePhrase?: BootRuntime['getMagicWakePhrase']
    readonly getAvatarSkillsForRuntime?: BootRuntime['getAvatarSkillsForRuntime']
    readonly subscribe?: BootRuntime['subscribe']
  }
  readonly console?: ConsoleDataPlane
  readonly windows: TrackedWindows
  readonly telemetry: IpcEventSink
  readonly onReady?: (kind: MirrorWindowKind) => void
  readonly importMusicAsset?: () => Promise<MirrorConfig['musicAssets'][number] | null>
  readonly importMedia?: (request: import('../shared/media-import').MediaImportRequest) => Promise<import('../shared/media-import').MediaImportEntry[]>
  readonly importVisualAsset?: () => Promise<PendingVisualAsset | null>
  readonly finalizeVisualAsset?: (input: Readonly<{ token: string; probe: VisualAssetProbe }>) => Promise<ManagedVisualAsset>
  readonly cancelVisualAsset?: (token: string) => Promise<void>
}

export interface SceneRuntimeControl {
  stopAll(options?: { preserveSleepingMedia?: boolean }): Promise<void>
  /** RAM-only Portrait Studio image for the media protocol; undefined when unknown or closed. */
  studioImage?(id: string): { readonly bytes: Buffer; readonly mimeType: string } | undefined
  skillImage?(id: string): { readonly bytes: Buffer; readonly mimeType: string } | undefined
}

export type SenderAuthResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: SenderRejectionReason }

export type SimulatorPayloadValidation =
  | { readonly ok: true; readonly value: SimulatorCommand }
  | { readonly ok: false; readonly reason: 'ipc_payload_invalid' }

export interface RealtimeIpcContractSender {
  readonly identity: 'mirror' | 'console' | 'unknown'
}

export interface RealtimeIpcContractRequest {
  readonly sender: RealtimeIpcContractSender
}

export interface RealtimeIpcContractOptions {
  readonly issueRealtimeSessionStartBundle: () => Promise<Readonly<RealtimeSessionStartBundle>>
}

export interface RealtimeIpcContract {
  readonly handleTransientSecretRequest: (
    request: RealtimeIpcContractRequest,
  ) => Promise<TransientRealtimeSecretResult>
  readonly mirror: {
    readonly requestRealtimeClientSecret: () => Promise<TransientRealtimeSecretResult>
  }
  readonly console: Readonly<Record<string, never>>
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9._:-]{1,64}$/
const SAFE_STATE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/
const SAFE_REASON_PATTERN = /^[A-Za-z0-9_=;.%:+,/?-]{1,1024}$/
const OP_STATUS_VALUES: ReadonlySet<OpStatus> = new Set(['success', 'degraded', 'failed'])
const REALTIME_RUNTIME_OUTCOME_STATUS_VALUES: ReadonlySet<RealtimeRuntimeOutcomeStatus> = new Set([
  'success',
  'degraded',
  'failed',
  'ignored',
])
const REALTIME_RUNTIME_OUTCOME_OPERATION_VALUES: ReadonlySet<RealtimeRuntimeOutcomeOperation> = new Set([
  'start',
  'stop',
  'dispose',
  'interrupt',
  'rollover',
])
const REALTIME_RUNTIME_OUTCOME_ALLOWED_STATUSES: Readonly<Record<RealtimeRuntimeOutcomeOperation, ReadonlySet<RealtimeRuntimeOutcomeStatus>>> = {
  start: new Set(['success', 'failed', 'ignored']),
  stop: new Set(['success', 'failed', 'ignored']),
  dispose: new Set(['success', 'failed', 'ignored']),
  interrupt: new Set(['success', 'failed', 'ignored']),
  rollover: new Set(['success', 'degraded', 'failed', 'ignored']),
}
const REALTIME_RUNTIME_OUTCOME_REASON_PATTERN = /^[a-z][a-z0-9_]{0,95}$/
const REALTIME_FAILURE_KIND_VALUES: ReadonlySet<RealtimeFailureKind> = new Set([
  'connect',
  'ice',
  'active_disconnect',
])
const REALTIME_RENDERER_METADATA_KIND_VALUES: ReadonlySet<RealtimeRendererMetadataKind> = new Set([
  'session',
  'mic',
  'playback',
  'transcript',
  'cleanup',
  'avatar',
])
const REALTIME_RENDERER_METADATA_STATUS_VALUES: ReadonlySet<RealtimeRendererMetadataStatus> = new Set([
  'success',
  'degraded',
  'failed',
  'info',
])
const REALTIME_RENDERER_METADATA_EVENTS: Readonly<Record<RealtimeRendererMetadataKind, string>> = Object.freeze({
  session: 'realtime_session_metadata',
  mic: 'realtime_mic_metadata',
  playback: 'realtime_playback_metadata',
  transcript: 'realtime_transcript_metadata',
  cleanup: 'realtime_cleanup_metadata',
  avatar: 'avatar_runtime_metadata',
})

const AVATAR_STATUS_VALUES = new Set(['not_ready', 'ready', 'degraded', 'failed'])
const AVATAR_STATE_VALUES = new Set<string>(AVATAR_RUNTIME_STATES)
const SCENE_RENDERER_REPORT_STATUSES = new Set(['acknowledged', 'completed', 'failed', 'timeout'])

function isUnitNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
}

function isValidAvatarRuntimeSnapshot(value: unknown): value is AvatarRuntimeSnapshot {
  const audioDevices = readProperty(value, 'audioDevices')
  if (audioDevices !== undefined && !isAudioDeviceState(audioDevices)) return false
  if (!exactKeys(value, [
    'status', 'reason', 'state', 'fps', 'waveform', 'mouthOpen',
    'audioUnderruns', 'voiceGain', 'musicGain',
    ...(audioDevices === undefined ? [] : ['audioDevices']),
  ])) return false
  const fps = readProperty(value, 'fps')
  const underruns = readProperty(value, 'audioUnderruns')
  return AVATAR_STATUS_VALUES.has(readProperty(value, 'status') as string)
    && typeof readProperty(value, 'reason') === 'string'
    && REALTIME_RUNTIME_OUTCOME_REASON_PATTERN.test(readProperty(value, 'reason') as string)
    && AVATAR_STATE_VALUES.has(readProperty(value, 'state') as string)
    && typeof fps === 'number' && Number.isFinite(fps) && fps >= 0 && fps <= 240
    && isUnitNumber(readProperty(value, 'waveform'))
    && isUnitNumber(readProperty(value, 'mouthOpen'))
    && typeof underruns === 'number' && Number.isSafeInteger(underruns) && underruns >= 0
    && isUnitNumber(readProperty(value, 'voiceGain'))
    && isUnitNumber(readProperty(value, 'musicGain'))
}

// Simulation and developer avatar controls stay on the Mac (CONSOLE-02); a tailnet Console keeps devices and test stop.
const REMOTE_AVATAR_CONTROLS: ReadonlySet<AvatarControlCommand['type']> = new Set(['audio_devices', 'refresh_audio_devices', 'stop_avatar_test'])

function validateAvatarControl(value: unknown): value is AvatarControlCommand {
  const type = readProperty(value, 'type')
  if (type === 'refresh_audio_devices' || type === 'stop_avatar_test') return exactKeys(value, ['type'])
  if (type === 'audio_devices') return exactKeys(value, ['type', 'preferences'])
    && parseAudioPreferences(readProperty(value, 'preferences')) !== null
  if (type === 'state') {
    return exactKeys(value, ['type', 'state'])
      && AVATAR_STATE_VALUES.has(readProperty(value, 'state') as string)
  }
  if (type === 'asset_failure') {
    return exactKeys(value, ['type', 'action'])
      && (readProperty(value, 'action') === 'inject' || readProperty(value, 'action') === 'clear')
  }
  if (type === 'expression') {
    return exactKeys(value, ['type', 'name'])
      && typeof readProperty(value, 'name') === 'string'
      && /^[A-Za-z0-9._-]{1,80}$/.test(readProperty(value, 'name') as string)
  }
  if (type === 'motion') {
    return exactKeys(value, ['type', 'group'])
      && typeof readProperty(value, 'group') === 'string'
      && /^[A-Za-z0-9._-]{1,80}$/.test(readProperty(value, 'group') as string)
  }
  if (type === 'scene_dialogue') {
    const text = readProperty(value, 'text')
    return exactKeys(value, ['type', 'text'])
      && typeof text === 'string' && text.trim().length > 0 && text.length <= 1000
  }
  if (type === 'scene_music') {
    const action = readProperty(value, 'action')
    if (action === 'play') {
      return exactKeys(value, ['type', 'action', 'assetId', 'gain', 'loop'])
        && SAFE_ID_PATTERN.test(readProperty(value, 'assetId') as string)
        && isUnitNumber(readProperty(value, 'gain'))
        && typeof readProperty(value, 'loop') === 'boolean'
    }
    if (action === 'stop') {
      const duration = readProperty(value, 'fadeDurationMs')
      return exactKeys(value, ['type', 'action', 'fadeDurationMs'])
        && typeof duration === 'number' && Number.isSafeInteger(duration)
        && duration >= 0 && duration <= 60_000
    }
    if (action === 'fade') {
      const duration = readProperty(value, 'durationMs')
      return exactKeys(value, ['type', 'action', 'targetGain', 'durationMs'])
        && isUnitNumber(readProperty(value, 'targetGain'))
        && typeof duration === 'number' && Number.isSafeInteger(duration)
        && duration >= 1 && duration <= 60_000
    }
    return false
  }
  if (type === 'scene_visual') {
    const action = readProperty(value, 'action')
    if (action === 'start') {
      const fadeInMs = readProperty(value, 'fadeInMs')
      const fadeOutMs = readProperty(value, 'fadeOutMs')
      return (
        exactKeys(value, ['type', 'action', 'assetId', 'fit', 'playback', 'audio', 'gain'])
        || exactKeys(value, ['type', 'action', 'assetId', 'fit', 'playback', 'audio', 'gain', 'fadeInMs', 'fadeOutMs'])
      )
        && SAFE_ID_PATTERN.test(readProperty(value, 'assetId') as string)
        && (readProperty(value, 'fit') === 'contain' || readProperty(value, 'fit') === 'cover')
        && (readProperty(value, 'playback') === 'still' || readProperty(value, 'playback') === 'once' || readProperty(value, 'playback') === 'loop')
        && (readProperty(value, 'audio') === 'muted' || readProperty(value, 'audio') === 'embedded')
        && isUnitNumber(readProperty(value, 'gain'))
        && (fadeInMs === undefined || (typeof fadeInMs === 'number' && Number.isSafeInteger(fadeInMs) && fadeInMs >= 0 && fadeInMs <= VISUAL_FADE_MAX_MS))
        && (fadeOutMs === undefined || (typeof fadeOutMs === 'number' && Number.isSafeInteger(fadeOutMs) && fadeOutMs >= 0 && fadeOutMs <= VISUAL_FADE_MAX_MS))
    }
    if (action === 'stop') {
      return exactKeys(value, ['type', 'action', 'runId', 'sceneId'])
        && SAFE_ID_PATTERN.test(readProperty(value, 'runId') as string)
        && SAFE_ID_PATTERN.test(readProperty(value, 'sceneId') as string)
    }
    return false
  }
  if (type === 'recorded_audio' || type === 'music') {
    return exactKeys(value, ['type', 'action'])
      && (readProperty(value, 'action') === 'play' || readProperty(value, 'action') === 'stop')
  }
  if (type === 'voice_gain' || type === 'music_gain') {
    return exactKeys(value, ['type', 'value']) && isUnitNumber(readProperty(value, 'value'))
  }
  return false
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

function getTrackedWindow(windows: TrackedWindows, kind: MirrorWindowKind): TrackedWindowLike | null {
  try {
    if (windows instanceof Map) return windows.get(kind) ?? null
    const value = readProperty(windows, kind)
    return isRecord(value) ? value as unknown as TrackedWindowLike : null
  } catch {
    return null
  }
}

function isWebContentsLike(value: unknown): value is WebContentsLike {
  if (!isRecord(value)) return false
  try {
    return typeof readProperty(value, 'id') === 'number'
      && typeof readProperty(value, 'mainFrame') !== 'undefined'
      && typeof readProperty(value, 'send') === 'function'
  } catch {
    return false
  }
}

function isDestroyed(value: unknown): boolean {
  const method = readProperty(value, 'isDestroyed')
  if (typeof method !== 'function') return false
  try {
    return method.call(value) === true
  } catch {
    return true
  }
}

function isTrackedWindowDestroyed(value: TrackedWindowLike): boolean {
  const method = readProperty(value, 'isDestroyed')
  if (typeof method === 'function') {
    try {
      if (method.call(value) === true) return true
    } catch {
      return true
    }
  }
  return isDestroyed(readProperty(value, 'webContents'))
}

function senderFromEvent(event: unknown): unknown {
  return readProperty(event, 'sender')
}

function senderFrameFromEvent(event: unknown): unknown {
  return readProperty(event, 'senderFrame')
}

function otherKind(kind: MirrorWindowKind): MirrorWindowKind {
  return kind === 'mirror' ? 'console' : 'mirror'
}

export function authorizeSender(
  event: unknown,
  expectedKind: MirrorWindowKind,
  windows: TrackedWindows,
): SenderAuthResult {
  if (expectedKind === 'console' && isWebConsoleEvent(event)) return { ok: true }
  const expectedWindow = getTrackedWindow(windows, expectedKind)
  if (expectedWindow === null) return { ok: false, reason: 'unknown_sender' }

  const sender = senderFromEvent(event)
  const expectedSender = readProperty(expectedWindow, 'webContents')
  if (!isWebContentsLike(sender) || !isWebContentsLike(expectedSender)) {
    return { ok: false, reason: 'unknown_sender' }
  }

  const knownOtherWindow = getTrackedWindow(windows, otherKind(expectedKind))
  const otherSender = knownOtherWindow === null ? null : readProperty(knownOtherWindow, 'webContents')
  if (sender !== expectedSender) {
    if (
      sender === otherSender
      || (sender.mainFrame === expectedSender.mainFrame && isWebContentsLike(sender))
    ) {
      return { ok: false, reason: 'web_contents_mismatch' }
    }
    return { ok: false, reason: 'unknown_sender' }
  }

  if (isTrackedWindowDestroyed(expectedWindow)) return { ok: false, reason: 'window_destroyed' }

  const configuredId = readProperty(expectedWindow, 'webContentsId')
  const expectedId = typeof configuredId === 'number' ? configuredId : readProperty(expectedSender, 'id')
  const senderId = readProperty(sender, 'id')
  if (
    typeof expectedId !== 'number'
    || typeof senderId !== 'number'
    || senderId !== expectedId
    || readProperty(expectedSender, 'id') !== expectedId
  ) {
    return { ok: false, reason: 'web_contents_mismatch' }
  }

  const senderFrame = senderFrameFromEvent(event)
  if (senderFrame === undefined || senderFrame !== expectedSender.mainFrame) {
    return { ok: false, reason: 'sender_frame_invalid' }
  }

  return { ok: true }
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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  try {
    const prototype = Object.getPrototypeOf(value)
    return prototype === Object.prototype || prototype === null
  } catch {
    return false
  }
}

function isValidRealtimeRuntimeOutcomeReport(value: unknown): boolean {
  if (!isPlainObject(value) || !exactKeys(value, ['status', 'operation', 'reason'])) return false
  const status = readProperty(value, 'status')
  const operation = readProperty(value, 'operation')
  const reason = readProperty(value, 'reason')
  return (
    typeof status === 'string'
    && typeof operation === 'string'
    && REALTIME_RUNTIME_OUTCOME_STATUS_VALUES.has(status as RealtimeRuntimeOutcomeStatus)
    && REALTIME_RUNTIME_OUTCOME_OPERATION_VALUES.has(operation as RealtimeRuntimeOutcomeOperation)
    && REALTIME_RUNTIME_OUTCOME_ALLOWED_STATUSES[operation as RealtimeRuntimeOutcomeOperation]?.has(
      status as RealtimeRuntimeOutcomeStatus,
    ) === true
    && typeof reason === 'string'
    && REALTIME_RUNTIME_OUTCOME_REASON_PATTERN.test(reason)
  )
}

function isValidRealtimeFailureReport(value: unknown): boolean {
  if (!isPlainObject(value) || !exactKeys(value, ['kind', 'realtimeSessionId', 'reason'])) return false
  const kind = readProperty(value, 'kind')
  const realtimeSessionId = readProperty(value, 'realtimeSessionId')
  const reason = readProperty(value, 'reason')
  return (
    typeof kind === 'string'
    && REALTIME_FAILURE_KIND_VALUES.has(kind as RealtimeFailureKind)
    && typeof realtimeSessionId === 'string'
    && SAFE_ID_PATTERN.test(realtimeSessionId)
    && typeof reason === 'string'
    && REALTIME_RUNTIME_OUTCOME_REASON_PATTERN.test(reason)
  )
}

function isValidRealtimeRendererMetadataReport(
  value: unknown,
): value is RealtimeRendererMetadataReport {
  if (!isPlainObject(value)) return false

  const hasRequiredKeys = exactKeys(value, ['kind', 'status', 'reason'])
  const hasDuration = exactKeys(value, ['kind', 'status', 'reason', 'durationMs'])
  const hasSessionId = exactKeys(value, ['kind', 'status', 'reason', 'sessionId'])
  const hasBothOptionals = exactKeys(value, ['kind', 'status', 'reason', 'durationMs', 'sessionId'])
  if (!hasRequiredKeys && !hasDuration && !hasSessionId && !hasBothOptionals) return false

  const kind = readProperty(value, 'kind')
  const status = readProperty(value, 'status')
  const reason = readProperty(value, 'reason')
  const durationMs = readProperty(value, 'durationMs')
  const sessionId = readProperty(value, 'sessionId')
  return (
    typeof kind === 'string'
    && REALTIME_RENDERER_METADATA_KIND_VALUES.has(kind as RealtimeRendererMetadataKind)
    && typeof status === 'string'
    && REALTIME_RENDERER_METADATA_STATUS_VALUES.has(status as RealtimeRendererMetadataStatus)
    && typeof reason === 'string'
    && SAFE_REASON_PATTERN.test(reason)
    && (!hasDuration
      && !hasBothOptionals
      || typeof durationMs === 'number'
        && Number.isSafeInteger(durationMs)
        && durationMs >= 0
        && durationMs <= 86_400_000)
    && (!hasSessionId
      && !hasBothOptionals
      || typeof sessionId === 'string'
        && SAFE_ID_PATTERN.test(sessionId))
  )
}

function invalidPayload(): SimulatorPayloadValidation {
  return { ok: false, reason: 'ipc_payload_invalid' }
}

function rejectedTransientSecret(
  reason:
    | 'unauthorized_sender'
    | 'broker_unavailable'
    | 'broker_failed'
    | 'session_unavailable'
    | 'invalid_payload',
): TransientRealtimeSecretResult {
  return { status: 'rejected', reason }
}

const SESSION_SNAPSHOT_KEYS = [
  'configVersion',
  'fingerprint',
  'sdkVersion',
  'realtimeDialogue',
  'inputTranscription',
  'memoryExtractor',
  'voice',
  'reasoningEffort',
  'turnDetectionProfile',
  'takenAt',
] as const
const OPTIONAL_SESSION_SNAPSHOT_KEYS = ['voiceSpeed', 'voiceEffects'] as const

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0
}

const INVALID_REALTIME_SESSION_START_BUNDLE_CODE = 'invalid_realtime_session_start_bundle' as const

class InvalidRealtimeSessionStartBundleError extends Error {
  readonly code = INVALID_REALTIME_SESSION_START_BUNDLE_CODE

  constructor() {
    super('Realtime session start bundle is invalid')
    this.name = 'InvalidRealtimeSessionStartBundleError'
    Object.setPrototypeOf(this, new.target.prototype)
  }
}

function isValidRealtimeSessionStartBundle(
  value: unknown,
): value is RealtimeSessionStartBundle {
  if (!isRecord(value) || !exactKeys(value, ['snapshot', 'identity', 'clientSecret', ...('avatar' in value ? ['avatar'] : [])])) return false
  if ('avatar' in value && !parseAvatarSessionSettings(value.avatar)) return false

  const snapshot = readProperty(value, 'snapshot')
  if (!isRecord(snapshot)) return false
  const snapshotKeys = OPTIONAL_SESSION_SNAPSHOT_KEYS.filter(key => Object.prototype.hasOwnProperty.call(snapshot, key))
  if (!exactKeys(snapshot, [...SESSION_SNAPSHOT_KEYS, ...snapshotKeys])) return false
  if (
    typeof readProperty(snapshot, 'configVersion') !== 'number'
    || !Number.isSafeInteger(readProperty(snapshot, 'configVersion'))
    || (readProperty(snapshot, 'configVersion') as number) < 1
    || !nonEmptyString(readProperty(snapshot, 'sdkVersion'))
  ) {
    return false
  }
  if (snapshotKeys.includes('voiceSpeed') && (
    typeof readProperty(snapshot, 'voiceSpeed') !== 'number'
    || !Number.isFinite(readProperty(snapshot, 'voiceSpeed'))
    || (readProperty(snapshot, 'voiceSpeed') as number) < 0.5
    || (readProperty(snapshot, 'voiceSpeed') as number) > 1.5
  )) return false
  if (snapshotKeys.includes('voiceEffects') && !voiceEffectsSchema.safeParse(readProperty(snapshot, 'voiceEffects')).success) return false
  for (const key of SESSION_SNAPSHOT_KEYS) {
    if (key === 'configVersion' || key === 'sdkVersion') continue
    if (!nonEmptyString(readProperty(snapshot, key))) return false
  }

  const identity = readProperty(value, 'identity')
  if (
    !isRecord(identity)
    || !exactKeys(identity, ['realtimeSessionId', 'sessionGeneration'])
    || !nonEmptyString(readProperty(identity, 'realtimeSessionId'))
    || typeof readProperty(identity, 'sessionGeneration') !== 'number'
    || !Number.isSafeInteger(readProperty(identity, 'sessionGeneration'))
    || (readProperty(identity, 'sessionGeneration') as number) <= 0
  ) {
    return false
  }

  const clientSecret = readProperty(value, 'clientSecret')
  if (!isRecord(clientSecret)) return false
  const hasExpiry = exactKeys(clientSecret, ['value', 'expiresAt'])
  if (!hasExpiry && !exactKeys(clientSecret, ['value'])) return false
  const secretValue = readProperty(clientSecret, 'value')
  if (typeof secretValue !== 'string' || !secretValue.startsWith('ek_') || secretValue.length <= 3) {
    return false
  }
  const expiresAt = readProperty(clientSecret, 'expiresAt')
  return !hasExpiry || (
    typeof expiresAt === 'number'
    && Number.isSafeInteger(expiresAt)
  )
}

function mapRealtimeSessionStartBundle(
  bundle: unknown,
): TransientRealtimeSecretResult {
  if (!isValidRealtimeSessionStartBundle(bundle)) {
    throw new InvalidRealtimeSessionStartBundleError()
  }

  const clientSecret = readProperty(bundle, 'clientSecret') as Record<string, unknown>
  const mappedValue: RealtimeSessionStartBundleValue = {
    ...(bundle.avatar ? { avatar: parseAvatarSessionSettings(bundle.avatar)! } : {}),
    snapshot: readProperty(bundle, 'snapshot') as RealtimeSessionStartBundleValue['snapshot'],
    identity: readProperty(bundle, 'identity') as RealtimeSessionStartBundleValue['identity'],
    clientSecret: readProperty(clientSecret, 'value') as TransientRealtimeSecretInput,
  }
  const expiresAt = readProperty(clientSecret, 'expiresAt')
  const value = expiresAt === undefined
    ? Object.freeze(mappedValue)
    : Object.freeze({ ...mappedValue, expiresAt: expiresAt as number })
  return {
    status: 'accepted',
    reason: 'mirror_authorized',
    value,
  }
}

export function createRealtimeIpcContract(
  options: RealtimeIpcContractOptions,
): RealtimeIpcContract {
  const handleTransientSecretRequest = async (
    request: RealtimeIpcContractRequest,
  ): Promise<TransientRealtimeSecretResult> => {
    if (readProperty(readProperty(request, 'sender'), 'identity') !== 'mirror') {
      return rejectedTransientSecret('unauthorized_sender')
    }
    try {
      return mapRealtimeSessionStartBundle(await options.issueRealtimeSessionStartBundle())
    } catch (error) {
      if (
        error instanceof InvalidRealtimeSessionStartBundleError
        && readProperty(error, 'code') === INVALID_REALTIME_SESSION_START_BUNDLE_CODE
      ) {
        return rejectedTransientSecret('invalid_payload')
      }
      if (readProperty(error, 'code') === 'realtime_session_unavailable') {
        return rejectedTransientSecret('session_unavailable')
      }
      return rejectedTransientSecret('broker_failed')
    }
  }

  return Object.freeze({
    handleTransientSecretRequest,
    mirror: Object.freeze({
      requestRealtimeClientSecret: () => handleTransientSecretRequest({
        sender: { identity: 'mirror' },
      }),
    }),
    console: Object.freeze({}),
  })
}

export function validateSimulatorPayload(value: unknown): SimulatorPayloadValidation {
  const type = readProperty(value, 'type')
  if (typeof type !== 'string') return invalidPayload()

  if (
    type === 'wake'
    || type === 'cloud_failure'
    || type === 'cloud_recovery'
    || type === 'sqlite_failure'
    || type === 'sleep'
  ) {
    return exactKeys(value, ['type'])
      ? { ok: true, value: value as SimulatorCommand }
      : invalidPayload()
  }

  if (type === 'camera_result') {
    const faces = readProperty(value, 'faces')
    if (!exactKeys(value, ['type', 'faces']) || !(faces === 0 || faces === 1 || faces === 'multiple')) {
      return invalidPayload()
    }
    return { ok: true, value: value as SimulatorCommand }
  }

  if (type === 'avatar_state') {
    const state = readProperty(value, 'state')
    if (!exactKeys(value, ['type', 'state']) || typeof state !== 'string' || !SAFE_STATE_PATTERN.test(state)) {
      return invalidPayload()
    }
    return { ok: true, value: value as SimulatorCommand }
  }

  if (type === 'scene_result') {
    const sceneId = readProperty(value, 'sceneId')
    const status = readProperty(value, 'status')
    if (
      !exactKeys(value, ['type', 'sceneId', 'status'])
      || typeof sceneId !== 'string'
      || !SAFE_ID_PATTERN.test(sceneId)
      || typeof status !== 'string'
      || !OP_STATUS_VALUES.has(status as OpStatus)
    ) {
      return invalidPayload()
    }
    return { ok: true, value: value as SimulatorCommand }
  }

  return invalidPayload()
}

function emit(telemetry: IpcEventSink, event: MetadataEvent): void {
  try {
    telemetry.emit(event)
  } catch {
    // IPC diagnostics cannot turn a sender rejection into a renderer failure.
  }
}

function senderRejected(telemetry: IpcEventSink, reason: SenderRejectionReason): void {
  emit(telemetry, {
    module: 'app',
    event: 'ipc_sender_rejected',
    status: 'failed',
    reason,
    source: 'runtime',
  })
}

function payloadRejected(telemetry: IpcEventSink, repeatedCount?: number): void {
  emit(telemetry, {
    module: 'app',
    event: 'ipc_payload_invalid',
    status: 'failed',
    error_code: 'ipc_payload_invalid',
    reason: repeatedCount ? `payload_schema_invalid;repeated_count=${repeatedCount}` : 'payload_schema_invalid',
    source: 'runtime',
  })
}

function consoleFailure<T>(
  error: ConsoleErrorCode,
  reason: ConsoleReason,
): ConsoleResponse<T> {
  return { ok: false, error, reason }
}

function consoleUnavailable(telemetry: IpcEventSink): ConsoleResponse<never> {
  emit(telemetry, {
    module: 'app',
    event: 'console_request_failed',
    status: 'failed',
    error_code: 'console_not_ready',
    reason: 'cause=console_data_plane_unavailable',
    source: 'runtime',
  })
  return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
}

async function invokeConsole<T>(
  facade: ConsoleDataPlane | null,
  operation: (value: ConsoleDataPlane) => ConsoleResponse<T> | PromiseLike<ConsoleResponse<T>>,
  telemetry: IpcEventSink,
): Promise<ConsoleResponse<T>> {
  if (facade === null) return consoleUnavailable(telemetry)
  try {
    return await Promise.resolve(operation(facade))
  } catch {
    return consoleUnavailable(telemetry)
  }
}

function consoleFacade(options: RegisterIpcHandlersOptions): ConsoleDataPlane | null {
  try {
    if (options.console !== undefined) return options.console
    return options.runtime.console ?? null
  } catch {
    return null
  }
}

function rejectedSimulatorResult(): SimulatorResult {
  return { op: 'failed' }
}

function eventArgsAreEmpty(args: readonly unknown[]): boolean {
  return args.length === 0
}

function isPhaseTestPhase(value: unknown): value is PhaseTestPhase {
  return value === '0' || value === '1' || value === '2' || value === '3' || value === '4'
}

function cloneProjectedSnapshot(value: unknown): AppSnapshot {
  return projectAppSnapshot(value)
}

export async function publishSnapshot(
  kind: MirrorWindowKind,
  value: unknown,
  windows: TrackedWindows,
  telemetry: IpcEventSink,
  isShuttingDown?: () => boolean,
): Promise<void> {
  if (isShuttingDown?.()) return
  const tracked = getTrackedWindow(windows, kind)
  const channel = kind === 'mirror' ? MIRROR_IPC_CHANNELS.snapshot : CONSOLE_IPC_CHANNELS.snapshot
  if (tracked === null) {
    // Console is optional and normally closed during Mirror playback.
    if (kind === 'console') return
    emit(telemetry, {
      module: 'app',
      event: 'ipc_snapshot_delivery_failed',
      status: 'failed',
      error_code: 'ipc_snapshot_delivery_failed',
      reason: `window=${kind};cause=window_unknown`,
      source: 'runtime',
    })
    return
  }

  const sender = readProperty(tracked, 'webContents')
  if (!isWebContentsLike(sender) || isTrackedWindowDestroyed(tracked)) {
    emit(telemetry, {
      module: 'app',
      event: 'ipc_snapshot_delivery_failed',
      status: 'failed',
      error_code: 'ipc_snapshot_delivery_failed',
      reason: `window=${kind};cause=window_destroyed`,
      source: 'runtime',
    })
    return
  }

  let snapshot: AppSnapshot
  try {
    snapshot = cloneProjectedSnapshot(value)
  } catch {
    emit(telemetry, {
      module: 'app',
      event: 'ipc_snapshot_delivery_failed',
      status: 'failed',
      error_code: 'ipc_snapshot_delivery_failed',
      reason: `window=${kind};cause=projection_failed`,
      source: 'runtime',
    })
    return
  }
  try {
    sender.send(channel, snapshot)
  } catch {
    emit(telemetry, {
      module: 'app',
      event: 'ipc_snapshot_delivery_failed',
      status: 'failed',
      error_code: 'ipc_snapshot_delivery_failed',
      reason: `window=${kind};cause=send_failed`,
      source: 'runtime',
    })
  }
}

async function invokeSimulator(
  runtime: Pick<BootRuntime, 'handleSimulator'>,
  command: SimulatorCommand,
  telemetry: IpcEventSink,
): Promise<SimulatorResult> {
  try {
    return await runtime.handleSimulator(command)
  } catch {
    emit(telemetry, {
      module: 'app',
      event: 'ipc_dispatch_failed',
      status: 'failed',
      error_code: 'ipc_dispatch_failed',
      reason: 'cause=runtime_dispatch_failed',
      source: 'runtime',
    })
    return rejectedSimulatorResult()
  }
}

function lifecycleActionStatus(value: unknown): ConsoleLifecycleActionResult['status'] | null {
  if (value === 'ignored') return 'degraded'
  return value === 'success' || value === 'degraded' || value === 'failed'
    ? value
    : null
}

function lifecycleActionReason(value: unknown): string | null {
  return typeof value === 'string' && SAFE_REASON_PATTERN.test(value) ? value : null
}

function projectLifecycleActionResult(
  action: ConsoleLifecycleAction,
  value: unknown,
  telemetry: IpcEventSink,
): ConsoleResponse<ConsoleLifecycleActionResult> {
  const status = lifecycleActionStatus(readProperty(value, 'status'))
  const reason = lifecycleActionReason(readProperty(value, 'reason'))
  if (status === null || reason === null) {
    const fallback: ConsoleLifecycleActionResult = {
      action,
      status: 'failed',
      reason: 'cause=action_result_invalid',
    }
    emit(telemetry, {
      module: 'app',
      event: 'console_lifecycle_action',
      status: 'failed',
      error_code: 'console_lifecycle_action_failed',
      reason: `action=${action};${fallback.reason}`,
      source: 'runtime',
    })
    return { ok: true, value: fallback }
  }

  const result: ConsoleLifecycleActionResult = { action, status, reason }
  emit(telemetry, {
    module: 'app',
    event: 'console_lifecycle_action',
    status,
    reason: `action=${action};${reason}`,
    source: 'runtime',
  })
  return { ok: true, value: result }
}

async function invokeLifecycleAction(
  action: ConsoleLifecycleAction,
  operation: () => Promise<Record<string, unknown>>,
  telemetry: IpcEventSink,
): Promise<ConsoleResponse<ConsoleLifecycleActionResult>> {
  try {
    return projectLifecycleActionResult(action, await operation(), telemetry)
  } catch {
    emit(telemetry, {
      module: 'app',
      event: 'console_lifecycle_action',
      status: 'failed',
      error_code: 'console_lifecycle_action_failed',
      reason: `action=${action};cause=runtime_action_failed`,
      source: 'runtime',
    })
    return consoleFailure('console_lifecycle_action_failed', 'cause=runtime_action_failed')
  }
}

function dispatchMirrorInterrupt(windows: TrackedWindows): Record<string, unknown> {
  const tracked = getTrackedWindow(windows, 'mirror')
  if (tracked === null || isTrackedWindowDestroyed(tracked)) {
    return {
      status: 'failed',
      reason: 'cause=interrupt_dispatch_failed',
    }
  }

  const sender = readProperty(tracked, 'webContents')
  if (!isWebContentsLike(sender)) {
    return {
      status: 'failed',
      reason: 'cause=interrupt_dispatch_failed',
    }
  }

  try {
    sender.send(MIRROR_IPC_CHANNELS.interrupt)
    return {
      status: 'success',
      reason: 'cause=interrupt_dispatched',
    }
  } catch {
    return {
      status: 'failed',
      reason: 'cause=interrupt_dispatch_failed',
    }
  }
}

export type RealtimeRuntimeCommandDispatchResult =
  | Readonly<{ status: 'success'; reason: 'runtime_command_delivered' }>
  | Readonly<{ status: 'failed'; reason: 'mirror_window_missing' }>
  | Readonly<{ status: 'failed'; reason: 'mirror_window_destroyed' }>
  | Readonly<{ status: 'failed'; reason: 'runtime_command_send_failed' }>

export function dispatchMirrorRealtimeRuntimeCommand(
  command: RealtimeRuntimeCommand,
  windows: TrackedWindows,
): RealtimeRuntimeCommandDispatchResult {
  const tracked = getTrackedWindow(windows, 'mirror')
  if (tracked === null) {
    return { status: 'failed', reason: 'mirror_window_missing' }
  }
  if (isTrackedWindowDestroyed(tracked)) {
    return { status: 'failed', reason: 'mirror_window_destroyed' }
  }

  const sender = readProperty(tracked, 'webContents')
  if (!isWebContentsLike(sender)) {
    return { status: 'failed', reason: 'mirror_window_destroyed' }
  }

  const dto = Object.freeze({
    operation: command.operation,
    reason: command.reason,
  })
  try {
    sender.send(MIRROR_IPC_CHANNELS.realtimeRuntimeCommand, dto)
    return { status: 'success', reason: 'runtime_command_delivered' }
  } catch {
    return { status: 'failed', reason: 'runtime_command_send_failed' }
  }
}

function dispatchMirrorAvatarControl(
  command: AvatarControlCommand,
  windows: TrackedWindows,
): boolean {
  const tracked = getTrackedWindow(windows, 'mirror')
  if (tracked === null || isTrackedWindowDestroyed(tracked)) return false
  const sender = readProperty(tracked, 'webContents')
  if (!isWebContentsLike(sender)) return false
  try {
    sender.send(MIRROR_IPC_CHANNELS.avatarControl, Object.freeze({ ...command }))
    return true
  } catch {
    return false
  }
}

const VISUAL_PENDING_TOKEN_PATTERN = /^[a-f0-9]{24}$/

function isValidVisualAssetProbe(value: unknown): value is VisualAssetProbe {
  const hasDuration = Object.prototype.hasOwnProperty.call(
    typeof value === 'object' && value !== null ? value : {},
    'durationMs',
  )
  if (!exactKeys(value, hasDuration
    ? ['width', 'height', 'durationMs', 'audioTrack']
    : ['width', 'height', 'audioTrack'])) return false
  const width = readProperty(value, 'width')
  const height = readProperty(value, 'height')
  const audioTrack = readProperty(value, 'audioTrack')
  if (
    typeof width !== 'number' || !Number.isSafeInteger(width) || width < 1 || width > 4096
    || typeof height !== 'number' || !Number.isSafeInteger(height) || height < 1 || height > 4096
    || (audioTrack !== 'present' && audioTrack !== 'absent' && audioTrack !== 'unknown')
  ) return false
  if (!hasDuration) return audioTrack === 'absent'
  const durationMs = readProperty(value, 'durationMs')
  return typeof durationMs === 'number' && Number.isSafeInteger(durationMs)
    && durationMs >= 1 && durationMs <= 10 * 60_000
}

function isValidSceneActionRendererReport(value: unknown): value is SceneActionRendererReport {
  const status = readProperty(value, 'status')
  const errorCode = readProperty(value, 'errorCode')
  const expectedKeys = status === 'failed' || status === 'timeout'
    ? ['runId', 'sceneId', 'stageId', 'actionId', 'status', 'errorCode']
    : ['runId', 'sceneId', 'stageId', 'actionId', 'status']
  return exactKeys(value, expectedKeys)
    && ['runId', 'sceneId', 'stageId', 'actionId'].every((key) =>
      SAFE_ID_PATTERN.test(readProperty(value, key) as string))
    && SCENE_RENDERER_REPORT_STATUSES.has(status as string)
    && (errorCode === undefined || REALTIME_RUNTIME_OUTCOME_REASON_PATTERN.test(errorCode as string))
}

function isValidSceneVisualPlaybackReport(value: unknown): value is SceneVisualPlaybackReport {
  const type = readProperty(value, 'type')
  const expectedKeys = type === 'playing'
    ? ['runId', 'sceneId', 'stageId', 'actionId', 'type', 'durationMs']
    : type === 'progress'
      ? ['runId', 'sceneId', 'stageId', 'actionId', 'type', 'currentTimeMs']
      : type === 'failed'
        ? ['runId', 'sceneId', 'stageId', 'actionId', 'type', 'errorCode']
        : ['runId', 'sceneId', 'stageId', 'actionId', 'type']
  if (!exactKeys(value, expectedKeys)) return false
  if (!['runId', 'sceneId', 'stageId', 'actionId'].every((key) =>
    SAFE_ID_PATTERN.test(readProperty(value, key) as string))) return false
  if (type === 'ready' || type === 'ended') return true
  if (type === 'playing') {
    const durationMs = readProperty(value, 'durationMs')
    return typeof durationMs === 'number' && Number.isFinite(durationMs) && durationMs >= 1
  }
  if (type === 'progress') {
    const currentTimeMs = readProperty(value, 'currentTimeMs')
    return typeof currentTimeMs === 'number' && Number.isFinite(currentTimeMs) && currentTimeMs >= 0
  }
  return type === 'failed'
    && REALTIME_RUNTIME_OUTCOME_REASON_PATTERN.test(readProperty(value, 'errorCode') as string)
}

function sceneRendererCommand(
  action: SceneActionDefinition,
  context: SceneActionCommandContext,
): AvatarControlCommand | null {
  if (action.kind === 'avatar_dialogue') {
    return { type: 'scene_dialogue', text: action.text, context }
  }
  if (action.kind === 'avatar_motion') {
    return { type: 'motion', group: action.motionGroup, context }
  }
  if (action.kind === 'avatar_expression') {
    return { type: 'expression', name: action.expression, context }
  }
  if (action.kind === 'music') {
    if (action.command === 'play') {
      return {
        type: 'scene_music',
        action: 'play',
        assetId: action.assetId,
        gain: action.gain,
        loop: action.loop,
        context,
      }
    }
    if (action.command === 'stop') {
      return {
        type: 'scene_music',
        action: 'stop',
        fadeDurationMs: action.fadeDurationMs,
        context,
      }
    }
    return {
      type: 'scene_music',
      action: 'fade',
      targetGain: action.targetGain,
      durationMs: action.durationMs,
      context,
    }
  }
  if (action.kind === 'visual') {
    return {
      type: 'scene_visual',
      action: 'start',
      assetId: action.assetId,
      fit: action.fit,
      playback: action.playback,
      audio: action.audio,
      gain: action.gain,
      fadeInMs: action.fadeInMs ?? 0,
      fadeOutMs: action.fadeOutMs ?? 0,
      context,
    }
  }
  return null
}

export function registerIpcHandlers(options: RegisterIpcHandlersOptions): SceneRuntimeControl {
  const { ipcMain, runtime, windows, telemetry } = options
  ipcMain.handle('console:voice-preview-cancel-pending', (event, ...args) => {
    const auth = authorizeSender(event, 'console', windows)
    if (!auth.ok) { senderRejected(telemetry, auth.reason); return false }
    if (args.length !== 0) { payloadRejected(telemetry); return false }
    return options.voicePreview?.cancelPending() ?? false
  })
  ipcMain.handle('console:voice-preview-acquire', async (event, ...args) => {
    const auth = authorizeSender(event, 'console', windows)
    if (!auth.ok) { senderRejected(telemetry, auth.reason); return { ok: false, reason: 'unauthorized_sender' } }
    if (args.length !== 1 || !options.voicePreview) return { ok: false, reason: 'voice_preview_unavailable' }
    return options.voicePreview.acquire(args[0])
  })
  ipcMain.handle('console:voice-preview-release', (event, ...args) => {
    const auth = authorizeSender(event, 'console', windows)
    if (!auth.ok) { senderRejected(telemetry, auth.reason); return false }
    return args.length === 1 && options.voicePreview?.release(args[0]) === true
  })
  let avatarRuntime: AvatarRuntimeSnapshot = Object.freeze({
    status: 'not_ready',
    reason: 'avatar_renderer_not_ready',
    state: 'Dormant',
    fps: 0,
    waveform: 0,
    mouthOpen: 0,
    audioUnderruns: 0,
    voiceGain: 1,
    musicGain: 1,
  })
  let cachedSceneRuntime: { readonly key: string; readonly value: SceneRuntime } | null = null
  let sleepingMedia = false, mediaMicrophoneReleased = false
  // Videos Main's own YouTube search returned per session identity: play_youtube accepts only
  // these, never a URL the model invented (audit 2026-11-08). The last two identities survive a rollover.
  const searchedYoutube = new Map<string, Set<string>>()
  const youtubeKey = (identity: unknown) => `${String(readProperty(identity, 'realtimeSessionId'))}:${String(readProperty(identity, 'sessionGeneration'))}`
  // The wake listener returns once the online song has ended or stopped, by any path.
  const restoreMediaMicrophone = () => {
    if (!mediaMicrophoneReleased) return
    mediaMicrophoneReleased = false
    void Promise.resolve(options.mediaWakeMicrophone?.(false)).catch(() => undefined)
  }
  let imageSkill: ReturnType<typeof registerImageSkillIpc> | undefined
  const mediaSkill = createMediaSkillRuntime({
    youtube: options.youtube,
    activity: (kind, runId) => runtime.noteSceneActivity?.(kind, runId),
    dispatch: command => {
      if (command.type === 'media_skill_state' && command.active) imageSkill?.close('image_replaced_by_media')
      return dispatchMirrorAvatarControl(command, windows)
    },
    report: reason => {
      if (!mediaSkill.isActive()) { sleepingMedia = false; restoreMediaMicrophone() }
      emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime',
        status: /failed|timeout|unavailable/.test(reason) ? 'degraded' : 'info', reason })
    },
  })
  const images = createAvatarImageService({ keepSignedIn: options.keepChatgptSignedIn,
    report: (reason, status) => emit(telemetry, { module: 'avatar', event: 'image_service', source: 'runtime', status, reason }) })
  const imageEnabled = (identity?: import('./studio/studio-runtime').StudioIdentity) =>
    runtime.getAvatarSkillsForRuntime?.(identity).imageGeneration ?? false
  // A visit uses the Studio settings published when its session started, like the renderer's agent
  // (published changes apply to the next visit, audit 2026-11-08); without a session, the live ones.
  const liveExperience = async () => {
    const config = await runtime.getPublishedSceneConfigForRuntime?.()
    const catalog = config?.avatarCatalog
    return config ? catalog?.avatars.find(a => a.id === catalog.activeAvatarId)?.experience ?? defaultExperience() : null
  }
  const sessionKey = () => { const snapshot = runtime.snapshot(); return snapshot.realtimeSessionId ? `${snapshot.realtimeSessionId}:${snapshot.sessionGeneration}` : null }
  type CameraRequestKind = 'preview' | 'check' | 'still'
  let cameraRequest: { key: string | null; kind: CameraRequestKind; pending: Promise<CameraSnapshot | null> } | undefined
  const captureCamera = (kind: CameraRequestKind, isCurrent?: () => boolean): Promise<CameraSnapshot | null> => {
    const preview = kind === 'preview'
    const key = sessionKey()
    const previous = cameraRequest
    if (kind !== 'still' && previous?.key === key && previous.kind === kind) return previous.pending
    // A still always needs its own full-resolution frame. Drop competing previews,
    // and serialize a queued still behind the one USB owner without caching either.
    if (previous && preview) return Promise.resolve(null)
    const ready = previous ? previous.pending.catch(() => null) : Promise.resolve()
    const pending = ready.then(() => key === sessionKey() && !options.isShuttingDown?.() && (!isCurrent || isCurrent())
      ? options.captureCamera?.(preview) : null).then(frame => frame ?? null).finally(() => {
      if (cameraRequest?.pending === pending) cameraRequest = undefined
    })
    cameraRequest = { key, kind, pending }
    return pending
  }
  let pinnedExperience: { key: string, value: ReturnType<typeof liveExperience> } | undefined
  runtime.subscribe?.(() => {
    const key = sessionKey()
    if (key && pinnedExperience?.key !== key) pinnedExperience = { key, value: liveExperience().catch(() => null) }
  })
  const studio = registerStudioIpc({
    images, imageEnabled, magicWakePhrase: runtime.getMagicWakePhrase,
    ipcMain,
    authorize: (event, kind) => {
      const auth = authorizeSender(event, kind, windows)
      if (!auth.ok) senderRejected(telemetry, auth.reason)
      return auth.ok
    },
    payloadRejected: () => payloadRejected(telemetry),
    snapshot: () => runtime.snapshot(),
    subscribe: listener => runtime.subscribe?.(listener),
    experience: async () => {
      const key = sessionKey()
      return key && pinnedExperience?.key === key ? pinnedExperience.value : liveExperience()
    },
    dispatch: command => {
      if (command.type === 'studio_view' && (!command.view || !imageSkill?.studioPending())) imageSkill?.close('image_studio_changed')
      return dispatchMirrorAvatarControl(command, windows)
    },
    photoPending: () => imageSkill?.photoPending() ?? false,
    activity: (kind, runId) => runtime.noteSceneActivity?.(kind, runId),
    stopMedia: () => { sleepingMedia = false; mediaSkill.stop('media_stopped_for_studio') },
    report: (reason, status, durationMs) => emit(telemetry, { module: 'avatar', event: 'portrait_studio', source: 'runtime', status, reason,
      ...(durationMs === undefined ? {} : { duration_ms: Math.round(durationMs) }) }),
    ...(options.mirrorMode ? { mirrorMode: options.mirrorMode } : {}),
  })
  imageSkill = registerImageSkillIpc({ ipcMain, studio, images,
    magicMode: owner => options.mirrorMode?.sessionMode(owner) === 'magic',
    enabled: owner => imageEnabled(owner) && (options.mirrorMode?.sessionMode(owner) === 'magic') === (options.mirrorMode?.get() === 'magic'),
    authorize: event => authorizeSender(event, 'mirror', windows).ok,
    snapshot: () => runtime.snapshot(), subscribe: listener => runtime.subscribe?.(listener),
    quality: async () => {
      const config = await runtime.getPublishedSceneConfigForRuntime?.()
      if (!config) throw Error('image_config_unavailable')
      const catalog = config.avatarCatalog
      return (catalog?.avatars.find(a => a.id === catalog.activeAvatarId)?.experience ?? defaultExperience()).studio.quality
    },
    capture: isCurrent => captureCamera('still', isCurrent),
    dispatch: command => dispatchMirrorAvatarControl(command, windows),
    report: reason => emit(telemetry, { module: 'avatar', event: 'image_skill', source: 'runtime', status: /failed|unavailable|rejected|expired/.test(reason) ? 'degraded' : 'info', reason }),
    activity: (kind, id) => runtime.noteSceneActivity?.(kind, id),
  })
  options.mirrorMode?.subscribe(() => { imageSkill?.resetPicker(); imageSkill?.close('image_mode_changed') })
  let sceneRuntimeGeneration = 0
  let consoleSceneGeneration = 0
  let sceneOperations: Promise<unknown> = Promise.resolve()
  const enqueueSceneOperation = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = sceneOperations.then(operation)
    sceneOperations = result.catch(() => undefined)
    return result
  }
  let unavailableSceneRunSequence = 0

  const unavailableSceneResult = (): SceneStartResult => ({
    runId: 'scene-unavailable-' + String(++unavailableSceneRunSequence),
    status: 'skipped',
    skipReason: 'invalid_config',
  })

  const dispatchSceneStatus = (status: SceneStatusEvent): void => {
    options.onConsoleSceneStatus?.(status)
    for (const kind of ['mirror', 'console'] as const) {
      const tracked = getTrackedWindow(windows, kind)
      if (tracked === null || isTrackedWindowDestroyed(tracked)) continue
      const sender = readProperty(tracked, 'webContents')
      if (!isWebContentsLike(sender)) continue
      try {
        sender.send(kind === 'mirror' ? MIRROR_IPC_CHANNELS.sceneStatus : CONSOLE_IPC_CHANNELS.sceneStatus, status)
      } catch {
        emit(telemetry, {
          module: 'lighting',
          event: 'scene_status_delivery_failed',
          status: 'degraded',
          reason: `window=${kind};cause=send_failed`,
          source: 'runtime',
        })
      }
    }
  }

  const onSceneRuntimeEvent = (event: SceneRuntimeEvent): void => {
    if (event.type === 'diagnostic') {
      emit(telemetry, {
        module: event.category === 'visual' ? 'avatar' : 'lighting',
        event: 'scene_runtime_diagnostic',
        status: 'degraded',
        reason: event.reason,
        ...(event.sceneId === undefined ? {} : { scene_id: event.sceneId }),
        source: 'runtime',
      })
      return
    }
    if (event.type === 'started') options.runtime.noteSceneActivity?.('started', event.runId)
    if (event.type === 'finished') options.runtime.noteSceneActivity?.('finished', event.result.runId)
    dispatchSceneStatus(event)
    if (event.type === 'finished') emitSceneResult(event.result, 'runtime')
  }

  const loadSceneRuntime = async (source: 'published' | 'draft' = 'published'): Promise<{
    readonly config: Readonly<Pick<
      MirrorConfig,
      'configVersion' | 'wake' | 'visualAssets' | 'musicAssets' | 'sceneActions' | 'spells' | 'scenes' | 'adapters'
    >>
    readonly value: SceneRuntime
  } | null> => {
    const getConfig = runtime.getPublishedSceneConfigForRuntime
    if (getConfig === undefined) return null
    let config: Awaited<ReturnType<NonNullable<typeof getConfig>>>
    try {
      if (source === 'draft') {
        const response = await consoleFacade(options)?.getConfig()
        if (!response?.ok) return null
        const { draft, active } = response.value
        const avatarId = active.avatarCatalog?.activeAvatarId ?? ''
        if ((draft.avatarCatalog?.activeAvatarId ?? '') !== avatarId) return null
        config = { ...draft, visualAssets: [...draft.visualAssets], musicAssets: [...draft.musicAssets],
          scenes: [...draft.scenes], spells: [...draft.spells], sceneActions: draft.sceneActions.filter(action =>
          canUseAvatarAction(draft.avatarCatalog, avatarId, action)
          && canUseAvatarAction(active.avatarCatalog, avatarId, action)) }
      } else config = await getConfig()
    } catch {
      return null
    }
    const key = source + ':' + (source === 'draft' ? JSON.stringify(config) : config.configVersion)
    if (cachedSceneRuntime?.key === key) {
      return { config, value: cachedSceneRuntime.value }
    }
    if (cachedSceneRuntime !== null) await cachedSceneRuntime.value.stopAll()

    const physicalAdapter = (kind: 'lighting' | 'fog'): PhysicalSceneAdapter =>
      config.adapters[kind] === 'mock'
        ? createMockPhysicalAdapter(kind, { behavior: 'success' })
        : createUnavailablePhysicalAdapter(kind)
    const lighting = physicalAdapter('lighting')
    const fog = physicalAdapter('fog')
    const value = createSceneRuntime({
      runIdPrefix: sceneRuntimeGeneration++ === 0 ? 'scene' : `scene-${sceneRuntimeGeneration}`,
      spells: config.spells,
      scenes: config.scenes,
      actions: config.sceneActions,
      visualAssets: config.visualAssets,
      eventSink: onSceneRuntimeEvent,
      executor: {
        dispatch(action, actionContext, signal) {
          if (action.kind === 'lighting' || action.kind === 'fog') {
            const adapter = action.kind === 'lighting' ? lighting : fog
            return {
              status: 'dispatched',
              feedback: adapter.execute(action, signal),
            }
          }
          const context: SceneActionCommandContext = { ...actionContext, actionId: action.id }
          let command = sceneRendererCommand(action, context)
          if (command === null) {
            return { status: 'failed', errorCode: 'scene_renderer_unavailable' }
          }
          if (source === 'draft' && (command.type === 'scene_visual' && command.action === 'start'
            || command.type === 'scene_music' && command.action === 'play')) command = { ...command, preview: true }
          if (!dispatchMirrorAvatarControl(command, windows)) {
            return { status: 'failed', errorCode: 'scene_renderer_unavailable' }
          }
          return { status: 'dispatched' }
        },
        async release(category, context) {
          if (category === 'lighting') return lighting.stopAll()
          if (category === 'fog') return fog.stopAll()
          const delivered = category === 'music'
            ? dispatchMirrorAvatarControl({ type: 'scene_music', action: 'stop', fadeDurationMs: 0 }, windows)
            : dispatchMirrorAvatarControl({
                type: 'scene_visual', action: 'stop', runId: context.runId, sceneId: context.sceneId,
              }, windows)
          if (!delivered) throw new Error('scene_renderer_unavailable')
        },
        async stopAll() {
          await Promise.allSettled([lighting.stopAll(), fog.stopAll()])
          const musicStopped = dispatchMirrorAvatarControl({
            type: 'scene_music',
            action: 'stop',
            fadeDurationMs: 0,
          }, windows)
          const visualStopped = dispatchMirrorAvatarControl({
            type: 'scene_visual', action: 'stop', runId: 'all', sceneId: 'all',
          }, windows)
          if (!musicStopped || !visualStopped) throw new Error('scene_renderer_unavailable')
        },
      },
    })
    cachedSceneRuntime = { key, value }
    return { config, value }
  }

  const emitSceneResult = (result: SceneRunResult, source: 'runtime' | 'simulator'): void => {
    emit(telemetry, {
      module: 'lighting',
      event: 'scene_run_finished',
      status: result.status === 'completed'
        ? 'success'
        : result.status === 'partial_failure' || result.status === 'skipped'
          ? 'degraded'
          : 'failed',
      duration_ms: result.durationMs,
      ...(result.sceneId === undefined ? {} : { scene_id: result.sceneId }),
      ...(result.skipReason === undefined ? {} : { reason: result.skipReason }),
      source,
    })
  }
  const realtimeIpcContract = createRealtimeIpcContract({
    issueRealtimeSessionStartBundle: () => {
      const issue = runtime.requestRealtimeClientSecret
      if (issue === undefined) return Promise.reject(new Error('realtime_client_secret_unavailable'))
      return issue()
    },
  })

  // The atomic credential bundle authorizes an offer only for the issued Live visit.
  let liveLease: {
    identity: LiveSessionOffer['identity']
    voice: string
    chatConsumed: boolean
    studioTools: ReadonlySet<string>
    studioConsumedThrough: number
    studioPreflight?: { visit: number; startEpoch: number }
  } | undefined
  ipcMain.handle(MIRROR_IPC_CHANNELS.requestRealtimeClientSecret, async (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return rejectedTransientSecret('unauthorized_sender')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return rejectedTransientSecret('invalid_payload')
    }

    const issue = runtime.requestRealtimeClientSecret
    if (issue === undefined) return rejectedTransientSecret('broker_unavailable')

    const result = await realtimeIpcContract.handleTransientSecretRequest({
      sender: { identity: 'mirror' },
    })
    if (result.status === 'accepted' && runtime.isRealtimeSessionCurrent?.(result.value.identity)) {
      const { identity, snapshot, avatar } = result.value
      if (snapshot.realtimeDialogue === LIVE_CONFIG.model) {
        if (liveLease?.identity.realtimeSessionId !== identity.realtimeSessionId
          || liveLease.identity.sessionGeneration !== identity.sessionGeneration) {
          const visit = studio.liveVisit(identity)
          liveLease = {
            identity, voice: snapshot.voice, chatConsumed: false,
            studioTools: new Set(avatar ? studioToolSpecs(avatar).map(tool => tool.name) : []),
            studioConsumedThrough: 0,
            ...(avatar?.experience?.defaultMode === 'portrait_studio' && visit.active === undefined
              ? { studioPreflight: { visit: visit.next, startEpoch: visit.startEpoch } } : {}),
          }
        }
      } else liveLease = undefined
    }
    return result
  })

  ipcMain.handle(MIRROR_IPC_CHANNELS.openLiveSession, async (event, ...args): Promise<LiveSessionAnswer> => {
    const failure = (reason: string): LiveSessionAnswer => {
      emit(telemetry, { module: 'avatar', event: 'live_session', source: 'runtime', status: 'degraded', reason })
      return { ok: false, reason }
    }
    const auth = authorizeSender(event, 'mirror', windows)
    if (!auth.ok) { senderRejected(telemetry, auth.reason); return failure('live_session_sender_rejected') }
    const offer = args.length === 1 ? parseLiveSessionOffer(args[0]) : undefined
    if (!offer) { payloadRejected(telemetry); return failure('live_session_invalid_offer') }
    const lease = liveLease
    const currentStudioVisit = (): number | undefined => {
      if (!lease || !lease.studioTools.size || !imageEnabled(offer.identity)) return undefined
      const visit = studio.liveVisit(offer.identity)
      if (visit.active !== undefined) return visit.active
      // A default Studio can negotiate while Main is still checking sign-in.
      // Its preflight is the lease for that first run, not a second session.
      const preflight = lease.studioPreflight
      if (preflight?.visit === visit.next && preflight.startEpoch === visit.startEpoch
        && (!options.mirrorMode || options.mirrorMode.get() === 'studio')) return preflight.visit
      return undefined
    }
    const studioVisit = offer.studio ? currentStudioVisit() : undefined
    const current = () => !!lease && liveLease === lease
      && offer.identity.realtimeSessionId === lease.identity.realtimeSessionId
      && offer.identity.sessionGeneration === lease.identity.sessionGeneration
      && offer.voice === lease.voice
      && runtime.isRealtimeSessionCurrent?.(offer.identity) === true
      && (!offer.studio || studioVisit !== undefined && currentStudioVisit() === studioVisit)
      && authorizeSender(event, 'mirror', windows).ok
    if (!current() || !lease) return failure('live_session_stale')
    if (offer.studio) {
      if (studioVisit === undefined || studioVisit <= lease.studioConsumedThrough) return failure('live_session_stale')
      if (offer.tools.some(tool => !lease.studioTools.has(tool.name))) return failure('live_session_invalid_offer')
    } else if (lease.chatConsumed) return failure('live_session_stale')
    if (!options.openLiveSession) return failure('live_session_unavailable')
    if (studioVisit !== undefined) lease.studioConsumedThrough = studioVisit
    else lease.chatConsumed = true
    const abort = new AbortController()
    const watch = setInterval(() => { if (!current()) abort.abort() }, 100)
    try {
      const answer = await options.openLiveSession(offer, abort.signal)
      if (!current()) return failure('live_session_stale')
      if (!answer.ok) return failure(answer.reason)
      return answer
    } catch { return failure('live_session_connection_failed') }
    finally { clearInterval(watch); abort.abort() }
  })

  ipcMain.on(MIRROR_IPC_CHANNELS.reportRealtimeRuntimeOutcome, (event, ...args) => {
    try {
      const authorization = authorizeSender(event, 'mirror', windows)
      if (!authorization.ok) {
        senderRejected(telemetry, authorization.reason)
        return
      }
      if (args.length !== 1 || !isValidRealtimeRuntimeOutcomeReport(args[0])) {
        payloadRejected(telemetry)
        return
      }

      const report = args[0]
      const status = readProperty(report, 'status') as RealtimeRuntimeOutcomeStatus
      const operation = readProperty(report, 'operation') as RealtimeRuntimeOutcomeOperation
      const reason = readProperty(report, 'reason') as string
      emit(telemetry, {
        module: 'openai',
        event: `realtime_runtime_${operation}`,
        status: status === 'success' ? 'success' : status === 'failed' ? 'failed' : 'info',
        reason,
        source: 'runtime',
      })
      const handleOutcome = runtime.handleRealtimeRuntimeOutcome
      if (handleOutcome === undefined) return
      try {
        const result = handleOutcome(report as RealtimeRuntimeOutcomeReport)
        if (isRecord(result) && typeof readProperty(result, 'then') === 'function') {
          void Promise.resolve(result).catch(() => {
            emit(telemetry, {
              module: 'openai',
              event: 'realtime_runtime_outcome_handler_failed',
              status: 'failed',
              error_code: 'realtime_runtime_outcome_handler_failed',
              reason: 'cause=handler_failed',
              source: 'runtime',
            })
          })
        }
      } catch {
        emit(telemetry, {
          module: 'openai',
          event: 'realtime_runtime_outcome_handler_failed',
          status: 'failed',
          error_code: 'realtime_runtime_outcome_handler_failed',
          reason: 'cause=handler_failed',
          source: 'runtime',
        })
      }
    } catch {
      payloadRejected(telemetry)
    }
  })

  let lastInvalidAvatarReport = -Infinity
  let repeatedInvalidReports = 0
  let invalidReportSummary: ReturnType<typeof setTimeout> | undefined
  ipcMain.on(MIRROR_IPC_CHANNELS.reportAvatarRuntime, (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return
    }
    if (args.length !== 1 || !isValidAvatarRuntimeSnapshot(args[0])) {
      if (performance.now() - lastInvalidAvatarReport >= 1000) {
        lastInvalidAvatarReport = performance.now()
        payloadRejected(telemetry)
      } else {
        repeatedInvalidReports++
        invalidReportSummary ??= setTimeout(() => {
          invalidReportSummary = undefined
          if (!options.isShuttingDown?.()) payloadRejected(telemetry, repeatedInvalidReports)
          repeatedInvalidReports = 0
        }, 1000)
        invalidReportSummary.unref?.()
      }
      return
    }
    const report = args[0] as AvatarRuntimeSnapshot
    avatarRuntime = Object.freeze({ ...report, ...(report.audioDevices || avatarRuntime.audioDevices
      ? { audioDevices: report.audioDevices ?? avatarRuntime.audioDevices } : {}) })
  })

  ipcMain.on(MIRROR_IPC_CHANNELS.reportSceneAction, (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return
    }
    if (args.length !== 1 || !isValidSceneActionRendererReport(args[0])) {
      payloadRejected(telemetry)
      return
    }
    const report = args[0] as SceneActionRendererReport
    if (!mediaSkill.reportAction(report)) cachedSceneRuntime?.value.reportAction(report)
  })

  ipcMain.on(MIRROR_IPC_CHANNELS.reportSceneVisual, (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return
    }
    if (args.length !== 1 || !isValidSceneVisualPlaybackReport(args[0])) {
      payloadRejected(telemetry)
      return
    }
    const report = args[0] as SceneVisualPlaybackReport
    if (!mediaSkill.reportVisual(report)) cachedSceneRuntime?.value.reportVisual(report)
  })

  ipcMain.on(MIRROR_IPC_CHANNELS.reportRealtimeMetadata, (event, ...args) => {
    try {
      const authorization = authorizeSender(event, 'mirror', windows)
      if (!authorization.ok) {
        senderRejected(telemetry, authorization.reason)
        return
      }
      if (args.length !== 1 || !isValidRealtimeRendererMetadataReport(args[0])) {
        payloadRejected(telemetry)
        return
      }

      const report = args[0]
      const kind = readProperty(report, 'kind') as RealtimeRendererMetadataKind
      const status = readProperty(report, 'status') as RealtimeRendererMetadataStatus
      const reason = readProperty(report, 'reason') as string
      const durationMs = readProperty(report, 'durationMs')
      const sessionId = readProperty(report, 'sessionId')
      emit(telemetry, {
        module: kind === 'avatar' ? 'avatar' : 'openai',
        event: REALTIME_RENDERER_METADATA_EVENTS[kind],
        status,
        reason,
        source: 'runtime',
        ...(durationMs === undefined ? {} : { duration_ms: durationMs as number }),
        ...(sessionId === undefined ? {} : { session_id: sessionId as string }),
      })
      if (status === 'success' && kind === 'transcript') {
        runtime.noteRealtimeActivity?.('user_turn', sessionId as string | undefined)
      } else if (
        kind === 'session' && status === 'success' && typeof sessionId === 'string'
        && (reason === 'cause=output_started' || reason === 'cause=output_stopped' || reason === 'cause=output_interrupted')
      ) {
        runtime.noteRealtimeActivity?.(reason === 'cause=output_started' ? 'assistant_playback_started' : 'assistant_playback', sessionId)
      }
    } catch {
      payloadRejected(telemetry)
    }
  })

  ipcMain.on(MIRROR_IPC_CHANNELS.sleepRequest, (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return
    }
    try {
      const result = runtime.requestSleep?.()
      void Promise.resolve(result).catch(() => undefined)
    } catch {
      // The runtime emits the bounded failure outcome.
    }
  })

  ipcMain.on(MIRROR_IPC_CHANNELS.reportRealtimeFailure, (event, ...args) => {
    try {
      const authorization = authorizeSender(event, 'mirror', windows)
      if (!authorization.ok) {
        senderRejected(telemetry, authorization.reason)
        return
      }
      if (args.length !== 1 || !isValidRealtimeFailureReport(args[0])) {
        payloadRejected(telemetry)
        return
      }

      const source = args[0]
      const report: RealtimeFailureReport = Object.freeze({
        kind: readProperty(source, 'kind') as RealtimeFailureKind,
        realtimeSessionId: readProperty(source, 'realtimeSessionId') as string,
        reason: readProperty(source, 'reason') as string,
      })
      emit(telemetry, {
        module: 'openai',
        event: 'realtime_failure_reported',
        status: 'failed',
        reason: `failure_kind=${report.kind};cause=${report.reason}`,
        source: 'runtime',
        session_id: report.realtimeSessionId,
      })

      const handleFailure = runtime.handleRealtimeFailure
      if (handleFailure === undefined) return
      try {
        const result = handleFailure(report)
        if (isRecord(result) && typeof readProperty(result, 'then') === 'function') {
          void Promise.resolve(result).catch(() => {
            emit(telemetry, {
              module: 'openai',
              event: 'realtime_failure_handler_failed',
              status: 'failed',
              error_code: 'realtime_failure_handler_failed',
              reason: 'cause=handler_failed',
              source: 'runtime',
            })
          })
        }
      } catch {
        emit(telemetry, {
          module: 'openai',
          event: 'realtime_failure_handler_failed',
          status: 'failed',
          error_code: 'realtime_failure_handler_failed',
          reason: 'cause=handler_failed',
          source: 'runtime',
        })
      }
    } catch {
      payloadRejected(telemetry)
    }
  })

  ipcMain.handle('mirror:get-audio-preferences', (event, ...args) => {
    if (!authorizeSender(event, 'mirror', windows).ok || !eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      throw new Error('audio_preferences_request_rejected')
    }
    return getAudioPreferences()
  })

  ipcMain.handle(MIRROR_IPC_CHANNELS.getSnapshot, (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return null
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return null
    }
    return projectAppSnapshot(runtime.snapshot())
  })

  ipcMain.handle('console:check-camera', async (event, ...args) => {
    if (!authorizeSender(event, 'console', windows).ok || !eventArgsAreEmpty(args)) {
      payloadRejected(telemetry); return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    const frame = await captureCamera('check').catch(() => null)
    emit(telemetry, { module: 'camera', event: 'camera_capture_check', source: 'runtime', status: frame ? 'success' : 'degraded', reason: frame ? 'camera_frame_captured' : 'camera_capture_unavailable' })
    return { ok: true, value: frame ? { status: 'ready', width: frame.width, height: frame.height } : { status: 'unavailable' } }
  })

  ipcMain.handle('mirror:capture-camera', async (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return null }
    const [identity, runId] = args
    if (args.length !== 2 || !isImageSkillId(runId) || !exactKeys(identity, ['realtimeSessionId', 'sessionGeneration'])
      || typeof readProperty(identity, 'realtimeSessionId') !== 'string'
      || !Number.isSafeInteger(readProperty(identity, 'sessionGeneration'))) { payloadRejected(telemetry); return null }
    const current = () => {
      const snapshot = runtime.snapshot()
      return snapshot.lifecycle === 'active' && snapshot.realtimeSessionId !== null
        && snapshot.realtimeSessionId === readProperty(identity, 'realtimeSessionId')
        && snapshot.sessionGeneration === readProperty(identity, 'sessionGeneration')
    }
    let frame: CameraSnapshot | null = null
    let reason = 'camera_capture_session_stale'
    const claim = current() && imageSkill?.consumeCameraPermit({ realtimeSessionId: readProperty(identity, 'realtimeSessionId') as string,
      sessionGeneration: readProperty(identity, 'sessionGeneration') as number }, runId)
    if (claim) {
      const captured = await captureCamera('still', claim.live).catch(() => null)
      try { frame = captured && options.fitCameraQuestionImage ? options.fitCameraQuestionImage(captured) : captured } catch { frame = null }
      reason = frame ? 'camera_frame_captured' : captured ? 'camera_question_image_oversized' : 'camera_capture_unavailable'
      if (frame && frame !== captured) emit(telemetry, { module: 'camera', event: 'camera_capture', source: 'runtime', status: 'info', reason: 'camera_question_image_fitted' })
      if (!claim.finish() || !current()) { frame = null; reason = 'camera_capture_session_stale' }
    } else if (current()) reason = 'camera_capture_request_required'
    emit(telemetry, { module: 'camera', event: 'camera_capture', source: 'runtime', status: frame ? 'success' : 'degraded', reason })
    return frame
  })

  // The renderer reports a final command. Main independently checks whole-command
  // equality and retains only the current session and sender, never the utterance.
  const developerEnter = spokenCommandKey('進入工程模式'), developerExit = spokenCommandKey('退出工程模式')
  let developerGrant: { identity: RealtimeSessionIdentity; sender: unknown; frame: unknown } | undefined
  const inMagicSession = (identity: RealtimeSessionIdentity): boolean => {
    const snapshot = runtime.snapshot()
    return !options.isShuttingDown?.() && snapshot.lifecycle === 'active' && snapshot.realtimeSessionId === identity.realtimeSessionId
      && snapshot.sessionGeneration === identity.sessionGeneration && options.mirrorMode?.get() === 'magic'
      && options.mirrorMode.sessionMode(identity) === 'magic'
  }
  runtime.subscribe?.(() => {
    if (developerGrant && !inMagicSession(developerGrant.identity)) developerGrant = undefined
  })
  options.mirrorMode?.subscribe(() => { developerGrant = undefined })
  const developerIdentity = (event: unknown, candidate: unknown): RealtimeSessionIdentity | null => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return null }
    const realtimeSessionId = readProperty(candidate, 'realtimeSessionId')
    const sessionGeneration = readProperty(candidate, 'sessionGeneration')
    if (!exactKeys(candidate, ['realtimeSessionId', 'sessionGeneration'])
      || typeof realtimeSessionId !== 'string' || typeof sessionGeneration !== 'number'
      || !Number.isSafeInteger(sessionGeneration) || sessionGeneration <= 0) {
      payloadRejected(telemetry)
      return null
    }
    return { realtimeSessionId, sessionGeneration }
  }
  ipcMain.handle(MIRROR_IPC_CHANNELS.setDeveloperMode, (event, ...args) => {
    const identity = developerIdentity(event, args[0])
    if (!identity || !inMagicSession(identity)) return false
    const command = args.length === 2 && typeof args[1] === 'string' && args[1].length <= 128 ? spokenCommandKey(args[1]) : ''
    if (command !== developerEnter && command !== developerExit) { payloadRejected(telemetry); return false }
    developerGrant = command === developerEnter
      ? { identity, sender: senderFromEvent(event), frame: senderFrameFromEvent(event) } : undefined
    return true
  })
  ipcMain.handle(MIRROR_IPC_CHANNELS.readDeveloperFrame, async (event, ...args) => {
    const identity = developerIdentity(event, args[0])
    const grant = developerGrant
    if (args.length !== 1 || !identity || !grant || grant.sender !== senderFromEvent(event) || grant.frame !== senderFrameFromEvent(event)
      || grant.identity.realtimeSessionId !== identity.realtimeSessionId || grant.identity.sessionGeneration !== identity.sessionGeneration
      || !inMagicSession(identity)) return null
    const frame = await captureCamera('preview').catch(() => null)
    return frame && grant === developerGrant && inMagicSession(identity) && authorizeSender(event, 'mirror', windows).ok ? frame : null
  })

  for (const source of ['local', 'youtube'] as const) ipcMain.handle(source === 'local' ? MIRROR_IPC_CHANNELS.findMedia : MIRROR_IPC_CHANNELS.searchYoutube, async (event, ...args) => {
    const reply = (code: string, status: 'failed' | 'rejected' = 'rejected') => source === 'local'
      ? { status, code, resources: [], total: 0 } : { status, code, videos: [] }
    const prefix = source === 'local' ? 'media_discovery' : 'youtube_search'
    const auth = authorizeSender(event, 'mirror', windows)
    if (!auth.ok) { senderRejected(telemetry, auth.reason); return reply(`${prefix}_invalid`) }
    const envelope = args[0], identity = readProperty(envelope, 'identity')
    const request = source === 'local' ? parseMediaDiscoveryRequest(readProperty(envelope, 'request')) : parseYoutubeSearchRequest(readProperty(envelope, 'request'))
    if (args.length !== 1 || !exactKeys(envelope, ['request', 'identity']) || !request || !exactKeys(identity, ['realtimeSessionId', 'sessionGeneration'])) {
      payloadRejected(telemetry); return reply(`${prefix}_invalid`)
    }
    const generation = consoleSceneGeneration
    const current = () => {
      const snapshot = runtime.snapshot()
      return generation === consoleSceneGeneration && snapshot.lifecycle === 'active' && !mediaSkill.isActive()
        && snapshot.realtimeSessionId !== null && snapshot.realtimeSessionId === readProperty(identity, 'realtimeSessionId')
        && snapshot.sessionGeneration === readProperty(identity, 'sessionGeneration')
    }
    const stale = () => {
      emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'info', reason: `${prefix}_stale` })
      return reply(`${prefix}_stale`)
    }
    if (!current()) return stale()
    let result: MediaDiscoveryReply | YoutubeSearchReply
    try {
      if (source === 'youtube') result = await options.searchYoutube?.(request) ?? { status: 'failed', code: 'youtube_search_not_configured', videos: [] }
      else {
        const config = await runtime.getPublishedSceneConfigForRuntime?.()
        if (!config) throw Error()
        const catalog = config.avatarCatalog
        const skill = folderMediaSkill(catalog?.avatars.find(a => a.id === catalog.activeAvatarId)?.mediaSkill ?? DEFAULT_MEDIA_SKILL,
          options.getFolderMedia?.(catalog?.activeAvatarId ?? '') ?? [])
        const resources = skill.enabled ? skill.resources.filter(resource => !catalog || canUseAvatarResource(catalog, catalog.activeAvatarId,
          resource.kind === 'music' ? 'music' : 'visual', resource.assetId)) : []
        result = rankMediaResources(resources, request as import('../shared/media-discovery').MediaDiscoveryRequest, mediaClueKey, mediaPhoneticKey)
        // A model-guessed type must not hide an otherwise available local title.
        // Return cross-kind choices for clarification; never dispatch playback.
        if (result.code === 'media_discovery_no_match' && 'kind' in request && request.kind !== 'all') {
          const alternatives = rankMediaResources(resources, { query: request.query, kind: 'all' }, mediaClueKey, mediaPhoneticKey)
          if (alternatives.total) result = { ...alternatives, code: 'media_discovery_kind_mismatch' }
        }
      }
    } catch { result = reply(`${prefix}_unavailable`, 'failed') as MediaDiscoveryReply | YoutubeSearchReply }
    if (!current()) return stale()
    if (source === 'youtube' && result.status === 'accepted') {
      const key = youtubeKey(identity), ids = searchedYoutube.get(key) ?? new Set<string>()
      for (const video of (result as YoutubeSearchReply).videos) { const id = youtubeVideoId(video.url); if (id) ids.add(id) }
      searchedYoutube.delete(key); searchedYoutube.set(key, ids)
      if (searchedYoutube.size > 2) searchedYoutube.delete(searchedYoutube.keys().next().value!)
    }
    emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: result.status === 'accepted' ? 'info' : 'degraded', reason: result.code })
    return result
  })

  ipcMain.handle(MIRROR_IPC_CHANNELS.mediaSkill, async (event, ...args) => {
    let failureCode: import('../shared/media-skill').MediaFailureCode = 'media_playback_failed'
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return 'rejected' }
    const envelope = args[0]
    const request = parseMediaSkillRequest(readProperty(envelope, 'request'))
    const identity = readProperty(envelope, 'identity')
    if (args.length !== 1 || !exactKeys(envelope, ['request', 'identity']) || !request
      || !exactKeys(identity, ['realtimeSessionId', 'sessionGeneration'])) {
      payloadRejected(telemetry); return 'rejected'
    }
    const generation = consoleSceneGeneration
    const current = () => {
      const snapshot = runtime.snapshot()
      return generation === consoleSceneGeneration && snapshot.lifecycle === 'active' && snapshot.realtimeSessionId !== null
        && snapshot.realtimeSessionId === readProperty(identity, 'realtimeSessionId')
        && snapshot.sessionGeneration === readProperty(identity, 'sessionGeneration')
    }
    const outcome = await enqueueSceneOperation(async () => {
      if (!current()) { emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'info', reason: 'media_session_stale' }); return 'ignored' }
      if (request.action === 'stop') return mediaSkill.stop()
      if (request.mode === 'loop' && !runtime.requestSleep) {
        failureCode = 'media_loop_unavailable'
        emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason: 'media_wake_handoff_unavailable' })
        return 'failed'
      }
      const config = await runtime.getPublishedSceneConfigForRuntime?.().catch(() => null)
      if (!current()) return 'ignored'
      if (!config) {
        emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason: 'media_config_unavailable' })
        return 'rejected'
      }
      const catalog = config?.avatarCatalog
      const folderEntries = options.getFolderMedia?.(catalog?.activeAvatarId ?? '') ?? []
      const skill = folderMediaSkill(catalog?.avatars.find(a => a.id === catalog.activeAvatarId)?.mediaSkill ?? DEFAULT_MEDIA_SKILL, folderEntries)
      const searched = request.action === 'play_youtube' && searchedYoutube.get(youtubeKey(identity))?.has(youtubeVideoId(request.url) ?? '')
      if (request.action === 'play_youtube' && options.youtube && !searched) {
        emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason: 'media_youtube_not_searched' })
        failureCode = 'media_not_found'
        return 'rejected'
      }
      const available = request.action === 'play_youtube' ? !!options.youtube : skill.resources.some(r => r.kind === request.kind && r.assetId === request.assetId)
        && (folderEntries.some(entry => entry.assetId === request.assetId && entry.kind === request.kind) || (request.kind !== 'music'
          ? config.visualAssets.some(a => a.id === request.assetId && a.kind === request.kind) : config.musicAssets.some(a => a.id === request.assetId)))
        && (!catalog || canUseAvatarResource(catalog, catalog.activeAvatarId, request.kind === 'music' ? 'music' : 'visual', request.assetId))
      if (!skill.enabled || !available) {
        failureCode = request.action === 'play_youtube' && !options.youtube ? 'media_youtube_not_configured' : 'media_not_found'
        emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason: 'media_resource_unavailable' })
        return 'rejected'
      }
      await cachedSceneRuntime?.value.stopAll()
      // Scene stopAll owns global local-player stops. Retire that owner before
      // media takes over, so later Dormant cleanup cannot stop a preserved loop.
      cachedSceneRuntime = null
      if (!current()) return 'ignored'
      // Release the command queue while awaiting the player, so Stop/replacement can cancel startup.
      const folderFile = request.action === 'play' && folderEntries.some(entry => entry.assetId === request.assetId)
      const pending = mediaSkill.playConfirmed(request, skill, folderFile && options.prepareFolderMedia
        ? () => options.prepareFolderMedia!(request.assetId, catalog?.activeAvatarId ?? '') : undefined)
      return { pending, runId: mediaSkill.activeRunId() }
    }).catch(() => {
      mediaSkill.stop('media_playback_failed')
      return 'failed'
    })
    const result = typeof outcome === 'string' ? outcome : await outcome.pending
    if (result === 'accepted' && request.action !== 'stop'
      && (!current() || typeof outcome === 'string' || outcome.runId !== mediaSkill.activeRunId())) {
      // Its session ended or rolled over while it started (YouTube can take ~15 s): stop this run,
      // never a newer one, so it cannot play on in a conversation without its Dormant handoff.
      if (typeof outcome !== 'string' && outcome.runId === mediaSkill.activeRunId()) mediaSkill.stop('media_session_stale')
      emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'info', reason: 'media_session_stale' })
      return 'ignored'
    }
    // A loop, and every YouTube song or video found online (owner 2026-11-07: Raven goes Dormant
    // while it plays and stays Dormant after a play-once), hands off to Dormant.
    const handoff = request.action !== 'stop' && (request.mode === 'loop' || request.action === 'play_youtube')
    if (result === 'accepted' && handoff && current() && mediaSkill.isActive() && runtime.requestSleep) {
      // Let the existing lifecycle release Realtime's mic before the local
      // wake worker acquires it. The media survives this intentional sleep.
      sleepingMedia = true
      try {
        // Owner 2026-11-07: sync over voice control. Release the wake listener before Dormant would
        // take the microphone (the Jabra plays ~150 ms early with it open), for every song or loop;
        // restored when the media ends or is stopped (STOP, Console Stop All, a mode key).
        if (options.mediaWakeMicrophone) {
          mediaMicrophoneReleased = true
          await options.mediaWakeMicrophone(true)
        }
        const sleep = await runtime.requestSleep()
        if (readProperty(sleep, 'status') !== 'success') throw new Error('media_wake_handoff_failed')
        if (typeof outcome !== 'string' && outcome.runId === mediaSkill.activeRunId()) options.youtube?.setDormant?.(true)
      } catch {
        sleepingMedia = false
        restoreMediaMicrophone()
        // A play-once keeps playing in the conversation; a loop needs the wake handoff.
        if (request.mode !== 'loop') {
          emit(telemetry, { module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason: 'media_dormant_handoff_failed' })
          return result
        }
        if (typeof outcome !== 'string' && outcome.runId === mediaSkill.activeRunId()) mediaSkill.stop('media_wake_handoff_failed')
        return { status: 'failed', code: 'media_loop_unavailable' }
      }
    }
    const reason = typeof outcome !== 'string' ? mediaSkill.failureReason(outcome.runId) : undefined
    if (reason?.includes('timeout')) failureCode = 'media_playback_timeout'
    return result === 'failed' || result === 'rejected' ? { status: result, code: failureCode } : result
  })

  ipcMain.handle(MIRROR_IPC_CHANNELS.getSceneCatalog, async (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return { configVersion: 0, stopPhrase: '', spells: [] } satisfies ScenePublicCatalog
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return { configVersion: 0, stopPhrase: '', spells: [] } satisfies ScenePublicCatalog
    }
    const config = await runtime.getPublishedSceneConfigForRuntime?.().catch(() => null)
    if (!config) return { configVersion: 0, stopPhrase: '', spells: [] }
    return {
      configVersion: config.configVersion,
      stopPhrase: config.wake.phrase,
      spells: config.spells
        .filter((spell) => spell.enabled)
        .map((spell) => ({ id: spell.id, phrase: spell.phrase })),
    } satisfies ScenePublicCatalog
  })

  ipcMain.handle(MIRROR_IPC_CHANNELS.triggerScene, async (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return unavailableSceneResult()
    }
    const request = args[0]
    if (
      args.length !== 1
      || !exactKeys(request, ['spellId', 'turnId'])
      || !SAFE_ID_PATTERN.test(readProperty(request, 'spellId') as string)
      || !SAFE_ID_PATTERN.test(readProperty(request, 'turnId') as string)
    ) {
      payloadRejected(telemetry)
      return unavailableSceneResult()
    }
    return enqueueSceneOperation(async () => {
      const loaded = await loadSceneRuntime()
      if (loaded === null) return unavailableSceneResult()
      // A spell replaces the studio as it replaces media; nothing plays under the portrait overlay.
      studio.close('studio_replaced_by_scene')
      imageSkill?.close('image_replaced_by_scene')
      mediaSkill.stop('media_replaced_by_scene')
      return loaded.value.triggerSpell({
        spellId: readProperty(request, 'spellId') as string,
        turnId: readProperty(request, 'turnId') as string,
      })
    })
  })

  ipcMain.handle(MIRROR_IPC_CHANNELS.stopScene, async (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return 'stale' as const
    }
    const request = args[0]
    if (
      args.length !== 1
      || !exactKeys(request, ['runId', 'turnId'])
      || !SAFE_ID_PATTERN.test(readProperty(request, 'runId') as string)
      || !SAFE_ID_PATTERN.test(readProperty(request, 'turnId') as string)
    ) {
      payloadRejected(telemetry)
      return 'stale' as const
    }
    return enqueueSceneOperation(async () => {
      if (cachedSceneRuntime === null) return 'stale' as const
      return cachedSceneRuntime.value.stopRun({
        runId: readProperty(request, 'runId') as string,
        turnId: readProperty(request, 'turnId') as string,
      })
    })
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.getSnapshot, (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return null
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return null
    }
    return projectAppSnapshot(runtime.snapshot())
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.simulate, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return rejectedSimulatorResult()
    }
    if (args.length !== 1) {
      payloadRejected(telemetry)
      return rejectedSimulatorResult()
    }
    const validation = validateSimulatorPayload(args[0])
    if (!validation.ok) {
      payloadRejected(telemetry)
      return rejectedSimulatorResult()
    }
    return invokeSimulator(runtime, validation.value, telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.startConversation, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeLifecycleAction('start_conversation', () => runtime.manualStart(), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.disconnect, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeLifecycleAction('disconnect', () => runtime.manualStop(), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.interrupt, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeLifecycleAction('interrupt', async () => dispatchMirrorInterrupt(windows), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.overview, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.getOverview(), telemetry)
  })

  ipcMain.handle('console:media-folders', async (event, ...args) => {
    if (!authorizeSender(event, 'console', windows).ok) return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    const value = args[0]
    if (args.length !== 1 || !value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !(readProperty(value, 'action') === 'aliases' ? ['action', 'avatarId', 'assetId', 'aliases'] : ['action', 'avatarId', 'scope']).includes(key))
      || !['get', 'refresh', 'save', 'choose', 'unlink', 'aliases'].includes(readProperty(value, 'action') as string)
      || readProperty(value, 'action') === 'aliases' && (typeof readProperty(value, 'assetId') !== 'string'
        || !isFolderMediaId(readProperty(value, 'assetId') as string) || !validMediaAliases(readProperty(value, 'aliases')))
      || ('avatarId' in value && (typeof value.avatarId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,95}$/.test(value.avatarId)))
      || ('scope' in value && !['own', 'shared'].includes(value.scope as string))
      || ['choose', 'unlink'].includes(readProperty(value, 'action') as string) && (!readProperty(value, 'scope') || readProperty(value, 'scope') === 'own' && !readProperty(value, 'avatarId'))) {
      payloadRejected(telemetry); return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    if (!options.mediaFolders) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    try { return { ok: true, value: await options.mediaFolders(value as MediaFolderCommand) } }
    catch (error) {
      const reason = error instanceof Error && /^media_folder_[a-z_]+$/.test(error.message) ? error.message : 'media_folder_unavailable'
      emit(telemetry, { module: 'avatar', event: 'media_folders', source: 'runtime', status: 'degraded', reason })
      return { ok: false, error: 'console_request_rejected', reason: 'cause=runtime_action_failed', fields: [{ path: 'mediaFolder', message: reason }] }
    }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.avatarRuntime, (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    const wakeInput = options.getWakeInput?.()
    return { ok: true, value: { ...avatarRuntime,
      ...(avatarRuntime.audioDevices ? { audioDevices: { ...avatarRuntime.audioDevices, preferences: getAudioPreferences().preferences } } : {}),
      ...(wakeInput ? { wakeInput } : {}) } }
  })

  ipcMain.handle('console:wake-calibration', async (event, ...args) => {
    if (!authorizeSender(event, 'console', windows).ok) {
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    const parsed = args.length === 1 ? wakeCalibrationCommandSchema.safeParse(args[0]) : null
    if (!parsed?.success) return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    if (!options.wakeCalibration) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    try { return { ok: true, value: await options.wakeCalibration(parsed.data) } }
    catch { return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable') }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.avatarControl, (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length !== 1 || !validateAvatarControl(args[0])) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    if (isWebConsoleEvent(event) && !REMOTE_AVATAR_CONTROLS.has(args[0].type)) {
      emit(telemetry, { module: 'app', event: 'console_remote_action_rejected', status: 'failed',
        error_code: 'console_request_rejected', reason: 'mac_local_only;command=' + args[0].type, source: 'runtime' })
      return consoleFailure('console_request_rejected', 'cause=mac_local_only')
    }
    if (args[0].type === 'audio_devices') {
      try { saveAudioPreferences(args[0].preferences) } catch {
        emit(telemetry, { module: 'audio', event: 'audio_preferences_save_failed', status: 'failed', reason: 'audio_preferences_save_failed', source: 'runtime' })
        return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
      }
    }
    if (!dispatchMirrorAvatarControl(args[0], windows)) {
      emit(telemetry, {
        module: 'avatar',
        event: 'avatar_control_dispatch_failed',
        status: 'failed',
        reason: 'mirror_window_unavailable',
        source: 'runtime',
      })
      return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    }
    const wakeInput = options.getWakeInput?.()
    return { ok: true, value: { ...avatarRuntime,
      ...(avatarRuntime.audioDevices ? { audioDevices: { ...avatarRuntime.audioDevices, preferences: getAudioPreferences().preferences } } : {}),
      ...(wakeInput ? { wakeInput } : {}) } }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.runScene, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    const isDraft = args.length === 3 && args[2] === 'draft'
    const scope = args.length >= 2 ? parseSceneTestScope(args[1]) : undefined
    if (args.length < 1 || args.length > 3 || args.length === 3 && !isDraft
      || typeof args[0] !== 'string' || !SAFE_ID_PATTERN.test(args[0])
      || args.length >= 2 && !scope && !(isDraft && args[1] === null)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    const generation = consoleSceneGeneration
    return enqueueSceneOperation(async () => {
      if (generation !== consoleSceneGeneration) return consoleFailure('console_request_rejected', 'cause=scene_test_aborted')
      const loaded = await loadSceneRuntime(isDraft ? 'draft' : 'published')
      if (generation !== consoleSceneGeneration) return consoleFailure('console_request_rejected', 'cause=scene_test_aborted')
      if (loaded === null) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
      studio.close('studio_replaced_by_scene')
      imageSkill?.close('image_replaced_by_scene')
      mediaSkill.stop('media_replaced_by_scene')
      const result = await loaded.value.runScene(args[0] as string, scope ?? undefined)
      return { ok: true, value: result }
    })
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.stopScenes, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    consoleSceneGeneration += 1
    mediaSkill.stop()
    dispatchMirrorAvatarControl({ type: 'stop_avatar_test' }, windows)
    const stopping = cachedSceneRuntime?.value.stopAll()
    return enqueueSceneOperation(async () => {
      await stopping
      mediaSkill.stop()
      await cachedSceneRuntime?.value.stopAll()
      return { ok: true, value: { status: 'stopped' as const } }
    })
  })

  ipcMain.handle('console:import-media', async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return consoleFailure('console_request_rejected', 'cause=sender_rejected') }
    const request = args[0]
    if (args.length !== 1 || !exactKeys(request, ['kind', 'multiple'])
      || !['all', 'visual', 'music'].includes(readProperty(request, 'kind') as string)
      || typeof readProperty(request, 'multiple') !== 'boolean') {
      payloadRejected(telemetry); return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    if (!options.importMedia) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    try { return { ok: true, value: await options.importMedia(request as import('../shared/media-import').MediaImportRequest) } }
    catch { return consoleFailure('console_request_rejected', 'cause=runtime_action_failed') }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.uploadMusic, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    const importer = options.importMusicAsset
    if (importer === undefined) {
      return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    }
    try {
      return { ok: true, value: await importer() }
    } catch {
      emit(telemetry, {
        module: 'music',
        event: 'music_asset_import_failed',
        status: 'failed',
        error_code: 'music_asset_import_failed',
        reason: 'cause=import_failed',
        source: 'runtime',
      })
      return consoleFailure('console_request_rejected', 'cause=runtime_action_failed')
    }
  })

  ipcMain.handle('console:save-avatar-model-label', async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return consoleFailure('console_request_rejected', 'cause=sender_rejected') }
    const request = args.length === 1 ? parseAvatarLibraryLabelRequest(args[0]) : null
    if (!request) { payloadRejected(telemetry); return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid') }
    if (!options.saveAvatarModelLabel) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    try { return { ok: true, value: await options.saveAvatarModelLabel(request) } }
    catch {
      emit(telemetry, { module: 'avatar', event: 'avatar_label_failed', status: 'failed', reason: 'avatar_label_save_failed', source: 'runtime' })
      return consoleFailure('console_request_rejected', 'cause=runtime_action_failed')
    }
  })

  ipcMain.handle('console:list-avatar-models', async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return consoleFailure('console_request_rejected', 'cause=sender_rejected') }
    if (!eventArgsAreEmpty(args)) { payloadRejected(telemetry); return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid') }
    if (!options.listAvatarModels) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    try { return { ok: true, value: await options.listAvatarModels() } }
    catch {
      emit(telemetry, { module: 'avatar', event: 'avatar_library_failed', status: 'failed', reason: 'avatar_library_unavailable', source: 'runtime' })
      return consoleFailure('console_request_rejected', 'cause=runtime_action_failed')
    }
  })

  ipcMain.handle('console:import-avatar-model', async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return consoleFailure('console_request_rejected', 'cause=sender_rejected') }
    if (!eventArgsAreEmpty(args)) { payloadRejected(telemetry); return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid') }
    if (!options.importAvatarModel) return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    try { return { ok: true, value: await options.importAvatarModel() } }
    catch (error) {
      const reason = error instanceof Error && /^avatar_[a-z_]{1,80}$/.test(error.message) ? error.message : 'avatar_import_failed'
      emit(telemetry, { module: 'avatar', event: 'avatar_import_failed', status: 'failed', reason, source: 'runtime' })
      return { ...consoleFailure('console_request_rejected', 'cause=runtime_action_failed'), fields: [{ path: 'avatarCatalog.models', message: reason }] }
    }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.uploadVisual, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    if (options.importVisualAsset === undefined) {
      return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    }
    try {
      return { ok: true, value: await options.importVisualAsset() }
    } catch {
      emit(telemetry, {
        module: 'avatar',
        event: 'visual_asset_import_failed',
        status: 'failed',
        error_code: 'visual_asset_import_failed',
        reason: 'cause=import_failed',
        source: 'runtime',
      })
      return consoleFailure('console_request_rejected', 'cause=runtime_action_failed')
    }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.finalizeVisual, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    const request = args[0]
    if (
      args.length !== 1
      || !exactKeys(request, ['token', 'probe'])
      || !VISUAL_PENDING_TOKEN_PATTERN.test(readProperty(request, 'token') as string)
      || !isValidVisualAssetProbe(readProperty(request, 'probe'))
    ) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    if (options.finalizeVisualAsset === undefined) {
      return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    }
    try {
      return {
        ok: true,
        value: await options.finalizeVisualAsset({
          token: readProperty(request, 'token') as string,
          probe: structuredClone(readProperty(request, 'probe')) as VisualAssetProbe,
        }),
      }
    } catch {
      emit(telemetry, {
        module: 'avatar',
        event: 'visual_asset_finalize_failed',
        status: 'failed',
        error_code: 'visual_asset_finalize_failed',
        reason: 'cause=probe_or_storage_failed',
        source: 'runtime',
      })
      return consoleFailure('console_request_rejected', 'cause=runtime_action_failed')
    }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.cancelVisual, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    const request = args[0]
    if (
      args.length !== 1
      || !exactKeys(request, ['token'])
      || !VISUAL_PENDING_TOKEN_PATTERN.test(readProperty(request, 'token') as string)
    ) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    if (options.cancelVisualAsset === undefined) {
      return consoleFailure('console_not_ready', 'cause=console_data_plane_unavailable')
    }
    try {
      await options.cancelVisualAsset(readProperty(request, 'token') as string)
      return { ok: true, value: { status: 'cancelled' as const } }
    } catch {
      return consoleFailure('console_request_rejected', 'cause=runtime_action_failed')
    }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.events, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length > 1) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    const request = args.length === 0 ? undefined : args[0]
    return invokeConsole(consoleFacade(options), (facade) => facade.getEvents(request), telemetry)
  })

  ipcMain.handle('mirror:get-presentation', async (event, ...args) => {
    const authorization = authorizeSender(event, 'mirror', windows)
    if (!authorization.ok) { senderRejected(telemetry, authorization.reason); return null }
    if (!eventArgsAreEmpty(args)) { payloadRejected(telemetry); return null }
    const response = await invokeConsole(consoleFacade(options), facade => facade.getConfig(), telemetry)
    if (!response.ok) return null
    const config = parsePresentation(response.value.active.presentation)
    if (!config) return null
    const asset = response.value.active.visualAssets.find(asset => asset.id === config.backgroundId)
    const catalog = response.value.active.avatarCatalog
    const avatar = catalog?.avatars.find(a => a.id === catalog.activeAvatarId)
    const ritualVideo = (id: string | undefined) => {
      if (!id || catalog && (!avatar || !canUseAvatarResource(catalog, avatar.id, 'visual', id))) return null
      const video = response.value.active.visualAssets.find(asset => asset.id === id && asset.kind === 'video')
      return video ? { id: video.id, kind: 'video' as const } : null
    }
    const source = catalog?.models.find(m => m.id === avatar?.modelId)
    const model = source ? parseAvatarModelReference({ id: source.id, manifestFileName: source.manifestFileName }) : null
    return { config: structuredClone(config), background: asset ? { id: asset.id, kind: asset.kind } : null,
      entranceVideo: ritualVideo(config.entranceVideoId), exitVideo: ritualVideo(config.exitVideoId), ...(model ? { model } : {}) }
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.config, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.getConfig(), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.models, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.getModels(), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.saveModelDraft, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length !== 1) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.saveModelDraft(args[0]), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.saveDraft, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    // Every Console save names the saved draft it edited, so a stale editor cannot overwrite another save.
    if (args.length !== 2 || !isConsoleDraftRevision(args[1])) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.saveDraft(args[0], args[1]), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.testDraft, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.testDraft(), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.publish, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length !== 1) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.publish(args[0]), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.rollback, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length !== 1) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.rollback(args[0]), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.nextRuntime, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (!eventArgsAreEmpty(args)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.createNextRuntimeSnapshots(), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.phaseTests, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    const phase = args[0]
    if (args.length === 0) {
      return invokeConsole(consoleFacade(options), (facade) => facade.getPhaseTests(), telemetry)
    }
    if (args.length !== 1 || !isPhaseTestPhase(phase)) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), (facade) => facade.getPhaseTests(phase), telemetry)
  })

  ipcMain.on(CONSOLE_IPC_CHANNELS.ready, (event, ...args) => {
    const mirrorAuthorization = authorizeSender(event, 'mirror', windows)
    if (mirrorAuthorization.ok) {
      if (!eventArgsAreEmpty(args)) {
        payloadRejected(telemetry)
        return
      }
      options.onReady?.('mirror')
      void publishSnapshot('mirror', runtime.snapshot(), windows, telemetry, options.isShuttingDown)
      return
    }

    const consoleAuthorization = authorizeSender(event, 'console', windows)
    if (consoleAuthorization.ok) {
      if (!eventArgsAreEmpty(args)) {
        payloadRejected(telemetry)
        return
      }
      options.onReady?.('console')
      void publishSnapshot('console', runtime.snapshot(), windows, telemetry, options.isShuttingDown)
      return
    }

    senderRejected(telemetry, mirrorAuthorization.reason === 'unknown_sender'
      ? consoleAuthorization.reason
      : mirrorAuthorization.reason)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.loadAvatar, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length !== 1) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), facade => facade.loadAvatar(args[0]), telemetry)
  })

  ipcMain.handle(CONSOLE_IPC_CHANNELS.deleteAvatar, async (event, ...args) => {
    const authorization = authorizeSender(event, 'console', windows)
    if (!authorization.ok) {
      senderRejected(telemetry, authorization.reason)
      return consoleFailure('console_request_rejected', 'cause=sender_rejected')
    }
    if (args.length !== 1) {
      payloadRejected(telemetry)
      return consoleFailure('console_request_invalid', 'cause=payload_schema_invalid')
    }
    return invokeConsole(consoleFacade(options), facade => facade.deleteAvatar(args[0]), telemetry)
  })

  return Object.freeze({
    studioImage: (id: string) => studio.image(id),
    skillImage: (id: string) => imageSkill?.image(id),
    async stopAll(options?: { preserveSleepingMedia?: boolean }): Promise<void> {
      studio.close('studio_session_ended')
      imageSkill?.close('image_session_ended')
      await enqueueSceneOperation(async () => {
        if (!options?.preserveSleepingMedia || !sleepingMedia) {
          sleepingMedia = false
          mediaSkill.stop()
          restoreMediaMicrophone()
        }
        await cachedSceneRuntime?.value.stopAll()
      })
    },
  })
}
