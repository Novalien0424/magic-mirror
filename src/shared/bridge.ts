import type {
  AppSnapshot,
  ManagedMusicAsset,
  ManagedVisualAsset,
  PendingVisualAsset,
  ScenePublicCatalog,
  SceneActionCommandContext,
  SceneActionRendererReport,
  SceneStartResult,
  SceneStatusEvent,
  SceneVisualPlaybackReport,
  SessionModelSnapshot,
  SimulatorCommand,
  SimulatorResult,
  VisualAssetProbe,
} from './types'
import type {
  ConsoleConfigDraftInput,
  ConsoleConfigPayload,
  ConsoleDiffConfirmation,
  ConsoleEventsPage,
  ConsoleEventsQuery,
  ConsoleDraftTestResult,
  ConsoleLifecycleActionResult,
  ConsoleModelDraftInput,
  ConsoleModelsPayload,
  ConsoleOverviewPayload,
  ConsolePhaseTestsPayload,
  ConsoleResponse,
  ConsoleRuntimeSnapshotResult,
  PhaseTestPhase,
} from './console-types'
import type { RealtimeFailureInput } from './realtime-recovery'
import type { AvatarSessionSettings } from './avatar-prompt'

declare const transientRealtimeSecretBrand: unique symbol

export type TransientRealtimeSecretInput = string & {
  readonly [transientRealtimeSecretBrand]: true
}

export interface RealtimeSessionIdentity {
  readonly realtimeSessionId: string
  readonly sessionGeneration: number
}

export interface LiveSessionOffer {
  /** A distinct Live conversation scoped to the current Main-owned Studio visit. */
  readonly studio?: true
  readonly identity: Readonly<RealtimeSessionIdentity>
  readonly sdp: string
  readonly instructions: string
  readonly backendInstructions: string
  readonly voice: string
  readonly tools: readonly { name: string; description: string; parameters: Record<string, unknown> }[]
}
export type LiveSessionAnswer = { ok: true; sdp: string } | { ok: false; reason: string }

/** The single atomic value crossing the existing Mirror IPC channel. */
export interface RealtimeSessionStartBundleValue {
  readonly avatar?: Readonly<AvatarSessionSettings>
  readonly snapshot: Readonly<SessionModelSnapshot>
  readonly identity: Readonly<RealtimeSessionIdentity>
  readonly clientSecret: TransientRealtimeSecretInput
  readonly expiresAt?: number
}

export type TransientRealtimeSecretResult =
  | {
    readonly status: 'accepted'
    readonly reason: 'mirror_authorized'
    readonly value: RealtimeSessionStartBundleValue
  }
  | {
    readonly status: 'rejected'
    readonly reason:
      | 'unauthorized_sender'
      | 'broker_unavailable'
      | 'broker_failed'
      | 'session_unavailable'
      | 'invalid_payload'
  }

export type MirrorWindowKind = 'mirror' | 'console'

export type RealtimeFailureReport = RealtimeFailureInput

export type RealtimeRendererMetadataKind =
  | 'session'
  | 'mic'
  | 'playback'
  | 'transcript'
  | 'cleanup'
  | 'avatar'

export type RealtimeRendererMetadataStatus = 'success' | 'degraded' | 'failed' | 'info'

export interface RealtimeRendererMetadataReport {
  readonly kind: RealtimeRendererMetadataKind
  readonly status: RealtimeRendererMetadataStatus
  readonly reason: string
  readonly durationMs?: number
  readonly sessionId?: string
}

export const AVATAR_RUNTIME_STATES = [
  'Dormant',
  'Waking',
  'Listening',
  'Thinking',
  'Speaking',
  'Scene',
  'Suspending',
  'OfflineLoop',
] as const

export type AvatarRuntimeState = (typeof AVATAR_RUNTIME_STATES)[number]

export type AvatarControlCommand =
  | Readonly<{ type: 'image_view'; view: import('./image-skill').ImageSkillView | null }>
  | Readonly<{ type: 'image_event'; event: import('./image-skill').ImageSkillEvent; identity: RealtimeSessionIdentity }>
  | Readonly<{ type: 'media_skill_state'; active: boolean; hideAvatar: boolean; fadeMs: number }>
  | Readonly<{ type: 'studio_view'; view: import('./portrait-studio').StudioView | null }>
  | Readonly<{ type: 'studio_event'; event: import('./portrait-studio').StudioSessionEvent; identity: import('./portrait-studio').StudioEventIdentity }>
  | Readonly<{ type: 'stop_avatar_test' }>
  | Readonly<{ type: 'audio_devices'; preferences: import('./audio-devices').AudioPreferences }>
  | Readonly<{ type: 'refresh_audio_devices' }>
  | Readonly<{ type: 'state'; state: AvatarRuntimeState }>
  | Readonly<{ type: 'asset_failure'; action: 'inject' | 'clear' }>
  | Readonly<{ type: 'expression'; name: string; context?: SceneActionCommandContext }>
  | Readonly<{ type: 'motion'; group: string; context?: SceneActionCommandContext }>
  | Readonly<{ type: 'scene_dialogue'; text: string; context: SceneActionCommandContext }>
  | Readonly<{
      type: 'scene_music'
      action: 'play'
      assetId: string
      preview?: true
      gain: number
      loop: boolean
      context?: SceneActionCommandContext
    }>
  | Readonly<{ type: 'scene_music'; action: 'stop'; fadeDurationMs: number; context?: SceneActionCommandContext }>
  | Readonly<{
      type: 'scene_music'
      action: 'fade'
      targetGain: number
      durationMs: number
      context?: SceneActionCommandContext
    }>
  | Readonly<{
      type: 'scene_visual'
      action: 'start'
      assetId: string
      preview?: true
      fit: 'contain' | 'cover'
      playback: 'still' | 'once' | 'loop'
      audio: 'muted' | 'embedded'
      gain: number
      fadeInMs?: number
      fadeOutMs?: number
      context: SceneActionCommandContext
    }>
  | Readonly<{ type: 'scene_visual'; action: 'stop'; runId: string; sceneId: string }>
  | Readonly<{ type: 'recorded_audio'; action: 'play' | 'stop' }>
  | Readonly<{ type: 'music'; action: 'play' | 'stop' }>
  | Readonly<{ type: 'voice_gain'; value: number }>
  | Readonly<{ type: 'music_gain'; value: number }>

export interface AvatarRuntimeSnapshot {
  readonly wakeInput?: import('./wake-input').WakeInputSnapshot
  readonly audioDevices?: import('./audio-devices').AudioDeviceState
  readonly status: 'not_ready' | 'ready' | 'degraded' | 'failed'
  readonly reason: string
  readonly state: AvatarRuntimeState
  readonly fps: number
  readonly waveform: number
  readonly mouthOpen: number
  readonly audioUnderruns: number
  readonly voiceGain: number
  readonly musicGain: number
}

export type BootChannel = 'boot:renderer-ready'
export const BOOT_RENDERER_READY_CHANNEL: BootChannel = 'boot:renderer-ready'

export interface MirrorChannelMap {
  readonly getSnapshot: 'mirror:get-snapshot'
  readonly snapshot: 'mirror:snapshot'
  readonly requestRealtimeClientSecret: 'mirror:request-realtime-client-secret'
  readonly openLiveSession: 'mirror:open-live-session'
  readonly realtimeRuntimeCommand: 'mirror:realtime-runtime-command'
  readonly interrupt: 'mirror:interrupt'
  readonly reportRealtimeRuntimeOutcome: 'mirror:report-realtime-runtime-outcome'
  readonly reportRealtimeFailure: 'mirror:report-realtime-failure'
  readonly reportRealtimeMetadata: 'mirror:report-realtime-metadata'
  readonly sleepRequest: 'mirror:sleep-request'
  readonly mediaSkill: 'mirror:media-skill'
  readonly findMedia: 'mirror:find-media'
  readonly searchYoutube: 'mirror:search-youtube'
  readonly setDeveloperMode: 'mirror:set-developer-mode'
  readonly readDeveloperFrame: 'mirror:read-developer-frame'
  readonly avatarControl: 'mirror:avatar-control'
  readonly reportAvatarRuntime: 'mirror:report-avatar-runtime'
  readonly reportSceneAction: 'mirror:report-scene-action'
  readonly reportSceneVisual: 'mirror:report-scene-visual'
  readonly getSceneCatalog: 'mirror:get-scene-catalog'
  readonly triggerScene: 'mirror:trigger-scene'
  readonly stopScene: 'mirror:stop-scene'
  readonly sceneStatus: 'mirror:scene-status'
  readonly ready: BootChannel
}

export interface ConsoleChannelMap {
  readonly getSnapshot: 'console:get-snapshot'
  readonly snapshot: 'console:snapshot'
  readonly simulate: 'console:simulate'
  readonly startConversation: 'console:start-conversation'
  readonly disconnect: 'console:disconnect'
  readonly interrupt: 'console:interrupt'
  readonly overview: 'console:get-overview'
  readonly events: 'console:get-events'
  readonly config: 'console:get-config'
  readonly models: 'console:get-models'
  readonly saveModelDraft: 'console:save-model-draft'
  readonly saveDraft: 'console:save-draft'
  readonly loadAvatar: 'console:load-avatar'
  readonly deleteAvatar: 'console:delete-avatar'
  readonly testDraft: 'console:test-draft'
  readonly publish: 'console:publish'
  readonly rollback: 'console:rollback'
  readonly nextRuntime: 'console:create-next-runtime'
  readonly phaseTests: 'console:get-phase-tests'
  readonly avatarRuntime: 'console:get-avatar-runtime'
  readonly avatarControl: 'console:avatar-control'
  readonly runScene: 'console:run-scene'
  readonly stopScenes: 'console:stop-scenes'
  readonly sceneStatus: 'console:scene-status'
  readonly uploadMusic: 'console:upload-music'
  readonly uploadVisual: 'console:upload-visual'
  readonly finalizeVisual: 'console:finalize-visual'
  readonly cancelVisual: 'console:cancel-visual'
  readonly ready: BootChannel
}

export type SnapshotListener = (snapshot: AppSnapshot) => void

export type RealtimeRuntimeCommand =
  | Readonly<{ operation: 'start'; reason: 'manual_start' }>
  | Readonly<{ operation: 'stop'; reason: 'manual_stop' }>
  | Readonly<{ operation: 'rollover'; reason: 'session_limit' }>

export type RealtimeRuntimeCommandListener = (command: RealtimeRuntimeCommand) => void
export type AvatarControlCommandListener = (command: AvatarControlCommand) => void
export type SceneStatusListener = (event: SceneStatusEvent) => void

interface SharedRendererBridge {
  notifyReady(): void
  getSnapshot(): Promise<AppSnapshot>
  onSnapshot(listener: SnapshotListener): () => void
}

export interface MirrorBridge extends SharedRendererBridge {
  getDanceFrame?(): Promise<import('./dance-floor').DanceFrame>
  onDanceFrame?(listener: (frame: import('./dance-floor').DanceFrame) => void): () => void
  danceWelcome?(generation: number): Promise<import('./dance-floor').DanceWelcomeBundle | null>
  /** A newly recorded welcome clip (shared/dance-welcome-clip) for Main to keep. */
  saveDanceWelcomeClip?(generation: number, clip: Uint8Array): void
  finishDanceWelcome?(generation: number, completed: boolean): void
  getOperatorLoop?(): Promise<import('./operator-loop').OperatorLoopSnapshot>
  onOperatorLoop?(listener: (snapshot: import('./operator-loop').OperatorLoopSnapshot) => void): () => void
  reportOperatorLoop?(report: import('./operator-loop').OperatorLoopReport): void
  /** `language` is the session's selected reply language; the identity question uses it. */
  memory?(request: import('./memory').MemoryRequest, identity: RealtimeSessionIdentity, language?: import('./memory').MemoryLanguage): Promise<import('./memory').MemoryReply>
  memoryInput?(phase: import('./memory').MemoryInputPhase, itemId: string, transcript: string, identity: RealtimeSessionIdentity): Promise<import('./memory').MemoryReply>
  resetMemorySession?(identity: RealtimeSessionIdentity): Promise<import('./memory').MemoryReply>
  onCameraTarget?(listener: (target: import('./camera-tracking').CameraTarget | null) => void): () => void
  getPresentation?(): Promise<import('./presentation').PresentationPayload | null>
  getAudioPreferences?(): Promise<{ preferences: import('./audio-devices').AudioPreferences; reason: string }>
  requestRealtimeClientSecret(): Promise<TransientRealtimeSecretResult>
  openLiveSession?(input: LiveSessionOffer): Promise<LiveSessionAnswer>
  reportRealtimeRuntimeOutcome(report: RealtimeRuntimeOutcomeReport): void
  reportRealtimeFailure(report: RealtimeFailureReport): void
  reportRealtimeMetadata(report: RealtimeRendererMetadataReport): void
  requestSleep(): void
  /** The mirror's error boundary latched; Main recreates the renderer (its heartbeat still beats). */
  reportBoundaryFailure?(): void
  requestMedia(request: import('./media-skill').MediaSkillRequest, identity: RealtimeSessionIdentity): Promise<import('./media-skill').MediaSkillResult>
  studio?(request: import('./portrait-studio').StudioRequest, identity: RealtimeSessionIdentity): Promise<import('./portrait-studio').StudioReply>
  imageSkill?(request: import('./image-skill').ImageSkillRequest, identity: RealtimeSessionIdentity): Promise<import('./image-skill').ImageSkillReply>
  findMedia?(request: import('./media-discovery').MediaDiscoveryRequest, identity: RealtimeSessionIdentity): Promise<import('./media-discovery').MediaDiscoveryReply>
  searchYoutube?(request: import('./youtube-search').YoutubeSearchRequest, identity: RealtimeSessionIdentity): Promise<import('./youtube-search').YoutubeSearchReply>
  captureCamera(identity: RealtimeSessionIdentity, runId: string): Promise<import('./camera-tracking').CameraSnapshot | null>
  setDeveloperMode(identity: RealtimeSessionIdentity, transcript: string): Promise<boolean>
  readDeveloperFrame(identity: RealtimeSessionIdentity): Promise<import('./camera-tracking').CameraSnapshot | null>
  reportAvatarRuntime(snapshot: AvatarRuntimeSnapshot): void
  reportSceneAction(report: SceneActionRendererReport): void
  reportSceneVisual(report: SceneVisualPlaybackReport): void
  getSceneCatalog(): Promise<ScenePublicCatalog>
  triggerScene(request: Readonly<{ spellId: string; turnId: string }>): Promise<SceneStartResult>
  stopScene(request: Readonly<{ runId: string; turnId: string }>): Promise<'stopped' | 'stale'>
  onSceneStatus(listener: SceneStatusListener): () => void
  onAvatarControl(listener: AvatarControlCommandListener): () => void
  onRealtimeRuntimeCommand(listener: RealtimeRuntimeCommandListener): () => void
  onInterrupt(listener: () => void): () => void
}

export interface ConsoleBridge extends SharedRendererBridge {
  danceFloor?(command: import('./dance-floor').DanceCommand): Promise<ConsoleResponse<import('./dance-floor').DanceView>>
  loopVideo?(command: import('./operator-loop').LoopVideoCommand): Promise<ConsoleResponse<import('./operator-loop').LoopVideoView>>
  memory?(request: import('./memory').MemoryConsoleRequest): Promise<import('./memory').MemoryConsoleReply>
  memoryImport?(request: import('./memory').MemoryImportRequest): Promise<import('./memory').MemoryImportStatus>
  wakeCalibration?(command: import('./wake-calibration').WakeCalibrationCommand): Promise<ConsoleResponse<import('./wake-calibration').WakeCalibrationSnapshot>>
  acquireVoicePreview?(request: import('./voice-preview').VoicePreviewRequest): Promise<import('./voice-preview').VoicePreviewResult>
  releaseVoicePreview?(token: string): Promise<boolean>
  cancelPendingVoicePreview?(): Promise<boolean>
  onVoicePreviewCancelled?(listener: (reason: string) => void): () => void
  simulate(command: SimulatorCommand): Promise<SimulatorResult>
  startConversation(): Promise<ConsoleResponse<ConsoleLifecycleActionResult>>
  disconnect(): Promise<ConsoleResponse<ConsoleLifecycleActionResult>>
  interrupt(): Promise<ConsoleResponse<ConsoleLifecycleActionResult>>
  getOverview(): Promise<ConsoleResponse<ConsoleOverviewPayload>>
  getEvents(request?: ConsoleEventsQuery): Promise<ConsoleResponse<ConsoleEventsPage>>
  getConfig(): Promise<ConsoleResponse<ConsoleConfigPayload>>
  getModels(): Promise<ConsoleResponse<ConsoleModelsPayload>>
  saveModelDraft(input: ConsoleModelDraftInput): Promise<ConsoleResponse<ConsoleModelsPayload>>
  /** baseRevision is the ConsoleConfigPayload.draftRevision the edits started from. */
  saveDraft(input: ConsoleConfigDraftInput, baseRevision: string): Promise<ConsoleResponse<ConsoleConfigPayload>>
  loadAvatar(id: string): Promise<ConsoleResponse<ConsoleConfigPayload>>
  deleteAvatar?(id: string): Promise<ConsoleResponse<ConsoleConfigPayload>>
  importAvatarModel(): Promise<ConsoleResponse<import('./avatar-profiles').AvatarModel | null>>
  listAvatarModels(): Promise<ConsoleResponse<import('./avatar-library').AvatarLibrary>>
  saveAvatarModelLabel(request: import('./avatar-library').AvatarLibraryLabelRequest): Promise<ConsoleResponse<import('./avatar-profiles').AvatarModel>>
  testDraft(): Promise<ConsoleResponse<ConsoleDraftTestResult>>
  publish(confirmation: ConsoleDiffConfirmation): Promise<ConsoleResponse<ConsoleConfigPayload>>
  rollback(confirmation: ConsoleDiffConfirmation): Promise<ConsoleResponse<ConsoleConfigPayload>>
  createNextRuntimeSnapshots(): Promise<ConsoleResponse<ConsoleRuntimeSnapshotResult>>
  getPhaseTests(phase?: PhaseTestPhase): Promise<ConsoleResponse<ConsolePhaseTestsPayload>>
  getAvatarRuntime(): Promise<ConsoleResponse<AvatarRuntimeSnapshot>>
  checkCamera?(): Promise<ConsoleResponse<{ status: 'ready' | 'unavailable'; width?: number; height?: number }>>
  controlAvatar(command: AvatarControlCommand): Promise<ConsoleResponse<AvatarRuntimeSnapshot>>
  runScene(sceneId: string, scope?: import('./scene-test-scope').SceneTestScope, source?: 'draft'): Promise<ConsoleResponse<SceneStartResult>>
  stopScenes(): Promise<ConsoleResponse<{ readonly status: 'stopped' }>>
  onSceneStatus(listener: SceneStatusListener): () => void
  uploadMusic(): Promise<ConsoleResponse<ManagedMusicAsset | null>>
  importMedia?(request: import('./media-import').MediaImportRequest): Promise<ConsoleResponse<import('./media-import').MediaImportEntry[]>>
  mediaFolders?(request: import('./media-folders').MediaFolderCommand): Promise<ConsoleResponse<import('./media-folders').MediaFoldersView>>
  uploadVisual(): Promise<ConsoleResponse<PendingVisualAsset | null>>
  finalizeVisual(input: Readonly<{ token: string; probe: VisualAssetProbe }>): Promise<ConsoleResponse<ManagedVisualAsset>>
  cancelVisual(token: string): Promise<ConsoleResponse<{ readonly status: 'cancelled' }>>
  studio?(command: import('./portrait-studio').StudioConsoleCommand): Promise<ConsoleResponse<import('./portrait-studio').StudioConsoleResult>>
}

/** Compatibility alias for code that only needs the shared renderer surface. */
export type BootBridge = MirrorBridge | ConsoleBridge

declare global {
  interface Window {
    /** Absent when the preload failed; renderers must keep a visible fallback. */
    readonly magicMirror?: BootBridge
  }
}
export const REALTIME_RUNTIME_OUTCOME_STATUSES = [
  'success',
  'degraded',
  'failed',
  'ignored',
] as const

export type RealtimeRuntimeOutcomeStatus =
  (typeof REALTIME_RUNTIME_OUTCOME_STATUSES)[number]

export const REALTIME_RUNTIME_OUTCOME_OPERATIONS = [
  'start',
  'stop',
  'dispose',
  'interrupt',
  'rollover',
] as const

export type RealtimeRuntimeOutcomeOperation =
  (typeof REALTIME_RUNTIME_OUTCOME_OPERATIONS)[number]

export type RealtimeRuntimeOutcomeReport = {
  readonly status: RealtimeRuntimeOutcomeStatus
  readonly operation: RealtimeRuntimeOutcomeOperation
  readonly reason: string
}
