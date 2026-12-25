import { PromptInspector } from './PromptInspector'
import { isWebConsole } from '../shared/media-url'
import { WebConsoleNotice } from './WebConsoleNotice'
import { HelpField } from './HelpField'
import { WakeRecoveryStatus } from './WakeRecoveryStatus'
import { FIELD_HELP } from './field-help-text'
import * as React from 'react'
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { createConsoleRuntimeStore, type ConsoleRuntimeStore } from './runtime-store'
import { getAvatarRuntimeWithTimeout } from './runtime-poll'
import { RuntimeStatusStrip } from './RuntimeStatusStrip'
import { NumberInput } from './NumberInput'
import { FieldErrorsContext, focusInvalidField, normalizeFieldPath, resolveFieldErrors, type FieldErrorTarget } from './field-errors'
import { OperatorMessage, ReasonDetail, operatorMessageText, reasonCopy } from './reason-copy'
import { getAudioDeviceRouter } from '../audio-devices'

import {
  AVATAR_RUNTIME_STATES,
  type AvatarControlCommand,
  type ConsoleBridge,
} from '../../shared/bridge'
import type {
  ConsoleConfigDraftInput,
  ConsoleConfigPayload,
  ConsoleDiffConfirmation,
  ConsoleEventSummary,
  ConsoleFieldError,
  ConsoleEventsQuery,
  ConsoleLifecycleActionResult,
  ConsoleModuleObservation,
  ConsoleOverviewPayload,
  ConsoleModelsPayload,
  ConsoleModelDraftInput,
  ConsolePhaseTestsPayload,
  ConsoleResponse,
  PhaseTestPhase,
  PhaseTestRecord,
} from '../../shared/console-types'
import type {
  MirrorEvent,
  ModuleId,
  SceneActionDefinition,
  SimulatorCommand,
  SimulatorResult,
} from '../../shared/types'
import { REN_EXPRESSION_NAMES } from '../../shared/types'
import type { ManagedVisualAsset } from '../../shared/types'
import { importMediaBatch } from './media-import'
import { MediaLibrary } from './MediaLibrary'
import type { ImportedMedia, MediaImportRequest } from '../../shared/media-import'
import { probeDraftVisualAsset } from './visual-asset-probe'
import { SceneComposer } from './SceneComposer'
import { buildSceneDraftSave, draftFingerprint, isSceneDraftSaved } from './scene-editor-model'
import { HelpButton, InfoTip } from './HelpButton'
import { SceneActionFields } from './SceneActionFields'
import { PresentationEditor } from './PresentationEditor'
import { MediaSkillEditor } from './MediaSkillEditor'
import { ExperiencesEditor } from './ExperiencesEditor'
import { StudioLiveControls, StudioServiceSummary, StudioStatusPanel, type LiveMessage } from './StudioStatusPanel'
import { MediaFoldersPanel } from './MediaFoldersPanel'
import { LoopVideoPanel } from './LoopVideoPanel'
import { DanceFloorPanel } from './DanceFloorPanel'
import type { OperatorLoopSnapshot } from '../../shared/operator-loop'
import type { MirrorMode } from '../../shared/portrait-studio'
import { addAvatarMedia } from './media-selection'
import { DEFAULT_AUDIO_PREFERENCES, DEFAULT_AUDIO_VOLUMES, type AudioPreferences } from '../../shared/audio-devices'
import { DEFAULT_PRESENTATION, parsePresentation } from '../../shared/presentation'
import { AvatarCharacterEditor } from './AvatarCharacterEditor'
import { projectAvatarDraft, mergeAvatarDraft } from './avatar-editor'
import { canUseAvatarAction, canUseAvatarResource, type AvatarCatalog, type AvatarProfile } from '../../shared/avatar-profiles'
import { ResourceAccess } from './ResourceAccess'
import { CubismStudio } from './CubismStudio'
import { VoiceStudio } from './VoiceStudio'
import { SkillsEditor } from './SkillsEditor'
import { imageGenerationEnabled } from '../../shared/avatar-skills'
import { PROFILE_SECTIONS, LIBRARY_SECTIONS, newAvatar, workspaceChanges, avatarActivationReason, draftRefreshDecision, safeDraftFromConfig,
  DRAFT_CONFLICT_MESSAGE, isStaleConfigFailure, consoleFailureText, acceptsEditorRefresh, saveApplyDecision, type ProfileSection, type SavedDraftRefresh } from './profile-workspace'
import { ActiveAvatarPanel } from './ActiveAvatarPanel'
import { MemoryPanel } from './MemoryPanel'
import { DeleteAvatarDialog } from './DeleteAvatarDialog'
import { avatarDeletionReason, removeAvatarFromDraft } from './avatar-management'

const PAGES = ['Mirror', 'Avatars', 'Loop Video', 'Dance Floor', 'System'] as const
/** Avatar settings sections, including the Interactive Studio content. */
type AvatarSection = ProfileSection
const AVATAR_SECTIONS: readonly AvatarSection[] = PROFILE_SECTIONS
const SYSTEM_PAGES = ['Devices', 'Media folders', 'Studio service', 'Models', 'Config', 'Events', 'Simulator', 'Phase Tests'] as const
/** Everyday System pages; the rest sit after an Advanced divider. */
const SYSTEM_EVERYDAY = 3
type LiveLine = { readonly tone: 'success' | 'degraded' | 'failed' | 'loading'; readonly content: React.ReactNode
  /** The state a result describes; the line clears when the Mirror leaves it (for example a Stream Deck key). */
  readonly about?: { readonly loopMode?: OperatorLoopSnapshot['mode']; readonly mirrorMode?: MirrorMode } }
const LIVE_ICONS: Readonly<Record<LiveLine['tone'], string>> = { success: '✓', degraded: '⚠', failed: '✕', loading: '◷' }
const MODULES = [
  'app',
  'openai',
  'wake',
  'audio',
  'camera',
  'identity',
  'memory',
  'avatar',
  'lighting',
  'fog',
  'music',
  'sqlite',
  'config',
  'telemetry',
] as const satisfies readonly ModuleId[]
const SIMULATOR_COMMANDS = [
  'wake',
  'cloud_failure',
  'cloud_recovery',
  'camera_result',
  'avatar_state',
  'scene_result',
  'sqlite_failure',
  'sleep',
] as const
const EVENT_COLUMNS = [
  'time',
  'module',
  'event',
  'status',
  'duration',
  'error code',
  'session',
  'reason',
  'source',
] as const
const EVENT_STATUSES = ['success', 'degraded', 'failed', 'info'] as const
const EVENT_SOURCES = ['runtime', 'simulator', 'contract_test'] as const
const EVENT_PAGE_LIMIT = 50

type SimulatorCommandName = (typeof SIMULATOR_COMMANDS)[number]
type EventModuleFilter = 'all' | ModuleId
type EventStatusFilter = 'all' | (typeof EVENT_STATUSES)[number]
type EventSourceFilter = 'all' | (typeof EVENT_SOURCES)[number]

const SIMULATOR_COMMAND_VALUES: Readonly<Record<SimulatorCommandName, SimulatorCommand>> = {
  wake: { type: 'wake' },
  cloud_failure: { type: 'cloud_failure' },
  cloud_recovery: { type: 'cloud_recovery' },
  camera_result: { type: 'camera_result', faces: 0 },
  avatar_state: { type: 'avatar_state', state: 'idle' },
  scene_result: { type: 'scene_result', sceneId: 'demo_scene', status: 'success' },
  sqlite_failure: { type: 'sqlite_failure' },
  sleep: { type: 'sleep' },
}

export const CONSOLE_UI_CONTRACT = {
  tabs: PAGES,
  overview: {
    readinessLabel: 'Mock / simulator',
    tccLabel: 'TCC: not_checked',
  },
  lifecycle: {
    controls: ['Start Conversation', 'Interrupt', 'Disconnect'] as const,
    outcomeCopy: 'Lifecycle action outcomes contain metadata only: action, status, and reason.',
  },
  simulator: {
    disabledCopy: 'Developer Mode is disabled for simulator controls until Main authorizes them.',
    commands: SIMULATOR_COMMANDS,
  },
  events: {
    columns: EVENT_COLUMNS,
    filters: ['module', 'status', 'source'] as const,
    pagination: ['beforeSequence', 'nextBeforeSequence'] as const,
  },
  phaseTests: {
    emptyCopy: 'No records yet for the selected phase.',
    ownershipCopy: 'Phase exit owns demo execution and record production.',
    resultLabels: {
      passed: 'Passed (real evidence)',
      failed: 'Failed',
      mock_passed: 'Mock passed',
      not_executed: 'Not executed',
    },
  },
  config: {
    safeFields: [
      'personaName',
      'voice',
      'idleSeconds',
      'wake.phrase',
      'wake.modelVersion',
      'faceModel.detectorId',
      'faceModel.recognizerId',
      'assets.offlineLoopVideo',
      'assets.avatarDir',
      'assets.musicDir',
      'adapters.lighting',
      'adapters.fog',
      'adapters.music',
    ] as const,
    actions: ['saveDraft', 'testDraft', 'publish', 'rollback'] as const,
  },
  models: {
    roles: ['realtimeDialogue', 'inputTranscription', 'memoryExtractor'] as const,
    cardLabels: ['Realtime Dialogue', 'Input Transcription', 'Memory Extractor'] as const,
    sections: ['Draft', 'Published Active', 'Runtime loaded', 'Previous'] as const,
    draftInputs: ['realtimeDialogue', 'inputTranscription', 'memoryExtractor'] as const,
  },
} as const

interface ConsoleFailure {
  readonly error: string
  readonly reason: string
}

type OverviewState =
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly value: ConsoleOverviewPayload }
  | ({ readonly status: 'failure' } & ConsoleFailure)

interface EventsStatePage {
  readonly events: readonly ConsoleEventSummary[]
  readonly nextBeforeSequence: number | null
}

type EventsState =
  | ({ readonly status: 'loading' } & EventsStatePage)
  | ({ readonly status: 'success' } & EventsStatePage)
  | ({ readonly status: 'failure' } & EventsStatePage & ConsoleFailure)

type LifecycleActionName = 'startConversation' | 'interrupt' | 'disconnect'

type LifecycleActionState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly action: LifecycleActionName }
  | {
      readonly status: 'success'
      readonly action: LifecycleActionName
      readonly result: ConsoleLifecycleActionResult
    }
  | ({ readonly status: 'failure'; readonly action: LifecycleActionName } & ConsoleFailure)

export type PhaseTestsViewState =
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly value: ConsolePhaseTestsPayload }
  | ({ readonly status: 'failure' } & ConsoleFailure)

type SimulatorState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading'; readonly command: SimulatorCommandName }
  | {
      readonly status: 'success'
      readonly command: SimulatorCommandName
      readonly result: SimulatorResult
    }
  | ({ readonly status: 'failure'; readonly command: SimulatorCommandName } & ConsoleFailure)

type ConfigState =
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly value: ConsoleConfigPayload }
  | ({ readonly status: 'failure' } & ConsoleFailure)

type ModelsState =
  | { readonly status: 'loading' }
  | { readonly status: 'success'; readonly value: ConsoleModelsPayload }
  | ({ readonly status: 'failure' } & ConsoleFailure)

const BRIDGE_FAILURE: ConsoleFailure = {
  error: 'console_request_rejected',
  reason: 'cause=console_data_plane_unavailable',
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isConsoleBridge(value: unknown): value is ConsoleBridge {
  if (!isRecord(value)) return false
  return typeof value.notifyReady === 'function'
    && typeof value.getSnapshot === 'function'
    && typeof value.onSnapshot === 'function'
    && typeof value.simulate === 'function'
    && typeof value.startConversation === 'function'
    && typeof value.disconnect === 'function'
    && typeof value.getOverview === 'function'
    && typeof value.getEvents === 'function'
    && typeof value.getConfig === 'function'
    && typeof value.runScene === 'function'
    && typeof value.stopScenes === 'function'
    && typeof value.uploadMusic === 'function'
    && typeof value.getModels === 'function'
    && typeof value.saveModelDraft === 'function'
    && typeof value.saveDraft === 'function'
    && typeof value.testDraft === 'function'
    && typeof value.publish === 'function'
    && typeof value.rollback === 'function'
    && typeof value.createNextRuntimeSnapshots === 'function'
    && typeof value.getPhaseTests === 'function'
    && typeof value.getAvatarRuntime === 'function'
    && typeof value.controlAvatar === 'function'
}

function readConsoleBridge(): ConsoleBridge | null {
  const candidate = window.magicMirror
  return isConsoleBridge(candidate) ? candidate : null
}

function displayValue(value: string | number | null | undefined): string {
  return value === null || value === undefined || value === '' ? '—' : String(value)
}

function statusClass(status: string): string {
  if (status === 'success' || status === 'ready') return 'console__status console__status--success'
  if (status === 'degraded') return 'console__status console__status--degraded'
  if (status === 'failed') return 'console__status console__status--failed'
  if (status === 'loading') return 'console__status console__status--loading'
  if (status === 'not_implemented') return 'console__status console__status--muted'
  return 'console__status'
}

function buildEventsQuery(
  module: EventModuleFilter,
  status: EventStatusFilter,
  source: EventSourceFilter,
  beforeSequence?: number,
): ConsoleEventsQuery {
  const query: {
    limit: number
    beforeSequence?: number
    module?: ModuleId
    status?: MirrorEvent['status']
    source?: NonNullable<MirrorEvent['source']>
  } = { limit: EVENT_PAGE_LIMIT }

  if (beforeSequence !== undefined) query.beforeSequence = beforeSequence
  if (module !== 'all') query.module = module
  if (status !== 'all') query.status = status
  if (source !== 'all') query.source = source
  return query
}

function eventSummaryKey(event: ConsoleEventSummary): string {
  return [
    event.time,
    event.module,
    event.event,
    event.status,
    event.duration_ms,
    event.error_code,
    event.session_id,
    event.scene_id,
    event.reason,
    event.source,
  ].map((value) => String(value ?? '')).join('\u001f')
}

function appendUniqueEvents(
  existing: readonly ConsoleEventSummary[],
  incoming: readonly ConsoleEventSummary[],
): readonly ConsoleEventSummary[] {
  const seen = new Set(existing.map(eventSummaryKey))
  const appended = incoming.filter((event) => {
    const key = eventSummaryKey(event)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  return [...existing, ...appended]
}

function requestFailure(response: ConsoleResponse<unknown>): ConsoleFailure | null {
  return response.ok ? null : { error: response.error, reason: response.reason }
}

function OverviewField({
  label,
  value,
  detail,
}: {
  readonly label: string
  readonly value: string
  readonly detail?: string
}): React.JSX.Element {
  return (
    <div className="console__overview-field">
      <span className="console__label">{label}</span>
      <strong>{value}</strong>
      {detail ? <small>{detail}</small> : null}
    </div>
  )
}

function MetadataEntry({
  name,
  value,
  valueClassName,
}: {
  readonly name: string
  readonly value: string | number | undefined
  readonly valueClassName?: string
}): React.JSX.Element | null {
  if (value === undefined) return null
  return (
    <div>
      <dt>{name}</dt>
      <dd className={valueClassName}>{String(value)}</dd>
    </div>
  )
}

function phaseTestResultClass(result: PhaseTestRecord['result']): string {
  if (result === 'passed') return 'console__success'
  if (result === 'failed') return 'console__status console__status--failed'
  if (result === 'mock_passed') return 'console__status console__status--mock'
  return 'console__muted console__status--not-executed'
}

function BoundedSummary({ summary }: { readonly summary: ConsoleEventSummary }): React.JSX.Element {
  return (
    <dl className="console__summary-fields">
      <MetadataEntry name="time" value={summary.time} />
      <MetadataEntry name="event" value={summary.event} />
      <MetadataEntry name="status" value={summary.status} />
      <MetadataEntry name="duration_ms" value={summary.duration_ms} />
      <MetadataEntry name="error_code" value={summary.error_code} />
      <MetadataEntry name="session_id" value={summary.session_id} />
      <MetadataEntry name="scene_id" value={summary.scene_id} />
      <MetadataEntry name="reason" value={summary.reason} />
      <MetadataEntry name="source" value={summary.source} />
    </dl>
  )
}

function ModuleSummary({
  label,
  summary,
}: {
  readonly label: string
  readonly summary: ConsoleEventSummary | null
}): React.JSX.Element {
  return (
    <div className="console__module-summary">
      <span className="console__label">{label}</span>
      {summary ? <><span>{reasonCopy(summary.reason ?? summary.error_code ?? summary.event).message}</span>
        <span> {reasonCopy(summary.reason ?? summary.error_code ?? summary.event).recovery}</span>
        <details><summary>Technical detail</summary><BoundedSummary summary={summary} /></details></> : <span className="console__muted">—</span>}
    </div>
  )
}

function ModuleCard({
  module,
  observation,
}: {
  readonly module: ModuleId
  readonly observation?: ConsoleModuleObservation
}): React.JSX.Element {
  const moduleStatus = observation?.status ?? 'not_implemented'
  const readinessLabel = observation?.readiness === 'not_checked'
    ? 'Not checked'
    : CONSOLE_UI_CONTRACT.overview.readinessLabel

  return (
    <li className="console__module-card">
      <div className="console__module-heading">
        <strong>{module}</strong>
        <span className={statusClass(moduleStatus)}>{moduleStatus}</span>
      </div>
      <span className="console__module-readiness">{readinessLabel}</span>
      <div className="console__module-summaries">
        <ModuleSummary label="last success" summary={observation?.lastSuccess ?? null} />
        <ModuleSummary label="last error" summary={observation?.lastError ?? null} />
        <ModuleSummary label="last fallback" summary={observation?.lastFallback ?? null} />
      </div>
    </li>
  )
}

function OverviewPanel({
  state,
  configState,
  bridge,
  editing,
  visible,
  operatorLoop,
  onChanged,
  onEdit,
  onLoopVideo,
  onPortraitImages,
}: {
  readonly state: OverviewState
  readonly configState: ConfigState
  readonly bridge: ConsoleBridge | null
  readonly editing: boolean
  readonly visible: boolean
  readonly operatorLoop: OperatorLoopSnapshot | null
  readonly onChanged: () => void
  readonly onEdit: () => void
  readonly onLoopVideo: () => void
  readonly onPortraitImages: () => void
}): React.JSX.Element {
  const overview = state.status === 'success' ? state.value : null
  const activeConfig = configState.status === 'success' ? configState.value.active : null
  const audioTcc = overview?.audioTcc ?? 'not_checked'
  const cameraTcc = overview?.cameraTcc ?? 'not_checked'

  const attention = overview ? MODULES.filter(module => ['failed', 'degraded'].includes(overview.modules[module].status)) : []

  return (
    <section className="console__panel mirror-overview" aria-labelledby="console-overview">
      <h2 id="console-overview" className="console__sr-only">Overview</h2>
      <ActiveAvatarPanel payload={configState.status === 'success' ? configState.value : null}
        bridge={bridge} lifecycle={overview?.lifecycle} editing={editing} onChanged={onChanged} onEdit={onEdit} />
      <p className="mirror-overview__summary">
        <span>Published {activeConfig ? `version ${activeConfig.configVersion}` : 'configuration loading'} <InfoTip label="Published configuration" help="The settings visitors get now. Publish all changes in Avatars creates the next version." /></span>
        <span className={overview && attention.length ? 'mirror-overview__attention' : undefined}>{overview ? attention.length
          ? '⚠ Some modules need attention.' : '✓ All modules normal.' : 'Module status unavailable.'}</span>
      </p>
      <div className="mirror-modes">
        <p className="studio-service-summary"><span>Loop video</span>
          <span className={`loop-video-status loop-video-status--${operatorLoop?.mode === 'loop' ? operatorLoop.status : 'idle'}`}>{loopModeLabel(operatorLoop)}</span>
          <HelpButton className="console__link" onClick={onLoopVideo}
            help="Choose the shared video and music that play on the Mirror instead of the avatar, then play or check them.">Loop video settings</HelpButton></p>
        <StudioServiceSummary bridge={bridge} visible={visible} onOpen={onPortraitImages} />
      </div>
      {state.status === 'failure' ? <ReasonDetail code={state.reason} /> : null}
      {attention.length > 0 && <ul className="console__modules" aria-label="Needs attention">
        {attention.map(module =>
          <li key={module} className="console__module-card">
            <div className="console__module-heading"><strong>{module}</strong><span className={statusClass(overview!.modules[module].status)}>{overview!.modules[module].status}</span></div>
            <ModuleSummary label="Reason" summary={overview!.modules[module].lastError ?? overview!.modules[module].lastFallback} />
          </li>)}
      </ul>}
      <details className="console__technical"><summary>Technical health and runtime details</summary>
      <article className="console__module-card" aria-label="Wake lifecycle">
        <div className="console__module-heading">
          <strong>Wake lifecycle</strong>
          <span className={statusClass(overview?.modules.wake.status ?? 'not_implemented')}>
            {overview?.modules.wake.status ?? 'not_implemented'}
          </span>
        </div>
        <dl className="console__summary-fields">
          <MetadataEntry name="phrase" value={activeConfig?.wake.phrase} />
          <MetadataEntry name="package" value={activeConfig?.wake.packageId} />
          <MetadataEntry name="model version" value={activeConfig?.wake.modelVersion} />
          <MetadataEntry
            name="expected mic owner (from lifecycle)"
            value={overview === null ? undefined : overview.lifecycle === 'active' ? 'realtime' : overview.lifecycle === 'dormant' || overview.lifecycle === 'offlineLoop' ? 'wake' : 'handoff'}
          />
          <MetadataEntry name="idle policy" value="Resets after user input and avatar playback; paused during speech" />
          <MetadataEntry name="idle seconds" value={activeConfig?.idleSeconds} />
        </dl>
      </article>

      {state.status === 'loading' ? (
        <p className="console__request-state" aria-live="polite">Loading Overview…</p>
      ) : null}
      {state.status === 'failure' ? (
        <div className="console__fault"><ReasonDetail code={state.reason} /></div>
      ) : null}

      <div className="console__overview-grid">
        <OverviewField label="lifecycle" value={displayValue(overview?.lifecycle)} />
        <OverviewField label="appVersion" value={displayValue(overview?.appVersion)} />
        <OverviewField label="buildCommit" value={displayValue(overview?.buildCommit)} />
        <OverviewField label="configVersion" value={displayValue(overview?.configVersion)} />
        <OverviewField label="identityStatus" value={displayValue(overview?.identityStatus)} />
        <OverviewField label="realtimeSessionId" value={displayValue(overview?.realtimeSessionId)} />
        <OverviewField label="sessionGeneration" value={displayValue(overview?.sessionGeneration)} />
        <OverviewField
          label="uptime"
          value={overview ? `${overview.uptimeSeconds}s` : '—'}
        />
        <OverviewField
          label="developerMode"
          value={overview ? (overview.developerMode ? 'enabled' : 'disabled') : '—'}
          detail={overview?.developerModeSource}
        />
        <OverviewField label="audioTcc" value={`TCC: ${audioTcc}`} />
        <OverviewField label="cameraTcc" value={`TCC: ${cameraTcc}`} />
      </div>

      <p className="console__muted">Module health is informational and never gates conversation.</p>
      <ul className="console__modules" aria-label="Module health">
        {MODULES.map((module) => (
          <ModuleCard key={module} module={module} observation={overview?.modules[module]} />
        ))}
      </ul>
      </details>
    </section>
  )
}

function loopModeLabel(snapshot: OperatorLoopSnapshot | null): string {
  if (!snapshot) return 'Checking…'
  if (snapshot.mode === 'avatar') return 'Not playing'
  if (snapshot.mode === 'desktop') return 'macOS desktop'
  if (snapshot.mode === 'music') return snapshot.status === 'failed' ? 'MusicLoop · failed' : snapshot.status === 'playing'
    ? snapshot.reason === 'operator_loop_music_playing_downloading' ? 'MusicLoop · playing on all outputs · downloading remaining tracks'
      : snapshot.reason === 'operator_loop_music_playing_oversize_skipped' ? 'MusicLoop · playing on all outputs · abnormal files over 200 MB skipped' : 'MusicLoop · playing on all outputs'
    : 'MusicLoop · downloading / preparing · playback starts automatically'
  return { idle: 'Starting', preparing: 'Preparing', playing: 'Playing', recovering: 'Recovering', failed: 'Failed · Mirror black' }[snapshot.status]
}

/** The latest lifecycle action outcome for the control bar's result line. */
function lifecycleLine(state: LifecycleActionState): LiveLine | null {
  if (state.status === 'loading') return { tone: 'loading', content: `Running ${state.action}…` }
  if (state.status === 'success') return { tone: state.result.status === 'failed' ? 'failed' : 'success', content: <>
    <strong>Lifecycle action {state.result.action}: {state.result.status}</strong> <OperatorMessage text={state.result.reason} /></> }
  if (state.status === 'failure') return { tone: 'failed', content: <ReasonDetail code={state.reason} /> }
  return null
}

/** Conversation group of the control bar; disabled reasons are hover and focus help. */
function LifecycleControls({
  lifecycle,
  bridgeAvailable,
  state,
  onStartConversation,
  onInterrupt,
  onDisconnect,
}: {
  readonly lifecycle?: string
  readonly bridgeAvailable: boolean
  readonly state: LifecycleActionState
  readonly onStartConversation: () => void
  readonly onInterrupt: () => void
  readonly onDisconnect: () => void
}): React.JSX.Element {
  const controlsDisabled = !bridgeAvailable || state.status === 'loading'
  const unavailable = !bridgeAvailable ? 'The Console is not connected to the app. Restart the app if this persists.' : 'Wait for the current action to finish.'
  const startBlocked = lifecycle === 'active' || lifecycle === 'activating' || lifecycle === 'suspending'
  const sleeping = lifecycle === 'dormant' || lifecycle === 'starting'

  return (
    <div className="live-bar__group" role="group" aria-labelledby="console-lifecycle">
      <h2 id="console-lifecycle" className="live-bar__label">Conversation</h2>
      <HelpButton placement="below" className={lifecycle === 'dormant' ? 'console__primary' : undefined}
        disabled={controlsDisabled || startBlocked} onClick={onStartConversation}
        help={controlsDisabled ? unavailable : startBlocked ? 'A conversation is already running or changing state.'
          : 'Wakes the avatar now and starts a conversation, as if the wake phrase was heard.'}>Start Conversation</HelpButton>
      <HelpButton placement="below" disabled={controlsDisabled || lifecycle !== 'active'} onClick={onInterrupt}
        help={controlsDisabled ? unavailable : lifecycle !== 'active' ? 'Available during a conversation.'
          : 'Stops the avatar mid-sentence. The conversation stays open.'}>Interrupt</HelpButton>
      <HelpButton placement="below" className="console__danger" disabled={controlsDisabled || sleeping} onClick={onDisconnect}
        help={controlsDisabled ? unavailable : sleeping ? 'The Mirror is already asleep.'
          : 'Ends the conversation now and puts the Mirror back to sleep.'}>Disconnect</HelpButton>
    </div>
  )
}

function SimulatorPanel({
  developerMode,
  bridgeAvailable,
  state,
  onSimulate,
}: {
  readonly developerMode: boolean
  readonly bridgeAvailable: boolean
  readonly state: SimulatorState
  readonly onSimulate: (command: SimulatorCommand) => void
}): React.JSX.Element {
  const developerModeDisabled = !developerMode
  const controlsDisabled = developerModeDisabled || !bridgeAvailable || state.status === 'loading'

  return (
    <section className="console__panel" aria-labelledby="console-simulator">
      <div className="console__panel-heading">
        <div>
          <p className="console__eyebrow">Main-owned controls</p>
          <h2 id="console-simulator">Simulator</h2>
        </div>
        <span className={developerMode && bridgeAvailable ? 'console__status console__status--success' : 'console__status console__status--disabled'}>
          {developerMode && bridgeAvailable ? 'Enabled' : 'Disabled'}
        </span>
      </div>

      {developerModeDisabled ? (
        <p className="console__notice">{CONSOLE_UI_CONTRACT.simulator.disabledCopy}</p>
      ) : null}
      {!developerModeDisabled && !bridgeAvailable ? (
        <p className="console__fault" role="status">Simulator unavailable: {BRIDGE_FAILURE.error}; {BRIDGE_FAILURE.reason}</p>
      ) : null}
      {developerMode && bridgeAvailable ? (
        <p className="console__muted">Commands use fixed metadata-only defaults and remain non-production controls.</p>
      ) : null}

      <div className="console__command-list" aria-label="Simulator commands">
        {CONSOLE_UI_CONTRACT.simulator.commands.map((commandName) => (
          <button
            key={commandName}
            type="button"
            disabled={controlsDisabled}
            onClick={() => onSimulate(SIMULATOR_COMMAND_VALUES[commandName])}
          >
            {commandName}
          </button>
        ))}
      </div>

      {state.status === 'loading' ? (
        <p className="console__result console__result--loading" role="status" aria-live="polite">
          Running {state.command}…
        </p>
      ) : null}
      {state.status === 'success' ? (
        <div className="console__result console__result--success" role="status" aria-live="polite">
          <strong>Simulator result: {state.result.op}</strong>
          {state.result.lifecycleEvent ? <span>Lifecycle event: {state.result.lifecycleEvent}</span> : null}
        </div>
      ) : null}
      {state.status === 'failure' ? (
        <div className="console__result console__result--failed"><ReasonDetail code={state.reason} /></div>
      ) : null}
    </section>
  )
}

const DEVICE_STATUS_LABELS: Readonly<Record<string, string>> = { ready: 'OK', loading: 'Loading…', failure: 'Unavailable', degraded: 'Needs attention', failed: 'Failed' }
const deviceStatusLabel = (status: string): string => DEVICE_STATUS_LABELS[status] ?? status.replaceAll('_', ' ')

function AvatarAudioPanel({
  store,
  disabled,
  developerMode,
  onCommand,
  onSave,
  bridge,
}: {
  readonly store: ConsoleRuntimeStore
  readonly disabled: boolean
  readonly developerMode: boolean
  readonly onCommand: (command: AvatarControlCommand) => void
  readonly onSave: (preferences: AudioPreferences) => Promise<boolean>
  readonly bridge: ConsoleBridge | null
}): React.JSX.Element {
  const state = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot)
  const value = state.status === 'success' ? state.value : null
  const audioDevices = value?.audioDevices
  const [draftPreferences, setDraftPreferences] = useState<AudioPreferences | null>(null)
  const [saving, setSaving] = useState(false)
  const [saveResult, setSaveResult] = useState('')
  const [cameraCheck, setCameraCheck] = useState('')
  const [checkingCamera, setCheckingCamera] = useState(false)
  const checkCamera = async () => {
    if (!bridge?.checkCamera || checkingCamera) return
    setCheckingCamera(true)
    try {
      const result = await bridge.checkCamera()
      setCameraCheck(result.ok && result.value.status === 'ready'
        ? 'Camera ready.'
        : 'Camera unavailable. Check its connection and Camera permission in macOS System Settings.')
    } catch { setCameraCheck('Camera check failed. Try again.') }
    finally { setCheckingCamera(false) }
  }
  const preferences = draftPreferences ?? audioDevices?.preferences ?? DEFAULT_AUDIO_PREFERENCES
  const editPreferences = (next: AudioPreferences) => { setDraftPreferences(next); setSaveResult('') }
  const save = async () => {
    if (saving || disabled || !audioDevices) return
    setSaving(true)
    try {
      if (await onSave(preferences)) { setDraftPreferences(null); setSaveResult('Device settings saved.') }
      else setSaveResult('Could not save device settings. Your changes are retained; try again.')
    } finally { setSaving(false) }
  }
  return (
    <section className="console__panel" aria-labelledby="console-avatar-audio">
      <div className="console__panel-heading">
        <div>
          <h2 id="console-avatar-audio">Devices</h2>
        </div>
        <span className={statusClass(value?.status ?? state.status)}>{deviceStatusLabel(value?.status ?? state.status)}</span>
      </div>

      {state.status === 'failure' ? <ReasonDetail code={state.reason} /> : null}
      <fieldset className="console__volume-controls"><legend>Volume</legend>
        <div className="console__gain-controls">
          {([
            ['bgm', 'BGM'],
            ['avatar', 'Avatar audio'],
            ['effects', 'Sound effects'],
          ] as const).map(([channel, label]) => {
            const volume = (preferences.volumes ?? DEFAULT_AUDIO_VOLUMES)[channel]
            return <HelpField help={FIELD_HELP[channel === 'bgm' ? 'bgmVolume' : channel === 'avatar' ? 'avatarVolume' : 'effectsVolume']} key={channel}>{label} · {Math.round(volume * 100)}%{volume === 0 ? ' · Muted' : ''}
              <input aria-label={`${label} volume`} type="range" min="0" max="100" step="1"
                value={Math.round(volume * 100)} disabled={disabled || saving || !audioDevices}
                onChange={event => editPreferences({ ...preferences,
                  volumes: { ...(preferences.volumes ?? DEFAULT_AUDIO_VOLUMES), [channel]: Number(event.currentTarget.value) / 100 } })} />
            </HelpField>
          })}
        </div>
      </fieldset>
      <p className="console__label">Sound devices</p>
      <div className="console__gain-controls">
        {(['audioinput', 'audiooutput'] as const).map((kind) => {
          const devices = audioDevices?.devices.filter((device) => device.kind === kind) ?? []
          const input = kind === 'audioinput'
          const selected = input ? preferences.inputId : preferences.outputId
          const systemDefault = devices.find((device) => device.deviceId === 'default')?.label.replace(/^(Default|預設)\s*-\s*/i, '')
          return <HelpField help={FIELD_HELP[input ? 'microphone' : 'speakers']} key={kind}>{input ? 'Microphone' : 'Speakers'}
            <select aria-label={input ? 'Microphone device' : 'Speaker device'} value={selected} disabled={disabled || saving || !audioDevices}
              onChange={(event) => {
                const id = event.currentTarget.value
                const device = devices.find((entry) => entry.deviceId === id)
                editPreferences(input
                  ? { ...preferences, inputId: id, inputLabel: id ? device?.label ?? '' : '' }
                  : { ...preferences, outputId: id })
              }}>
              <option value="">System default{systemDefault ? ` — ${systemDefault}` : ''}</option>
              {selected && !devices.some((device) => device.deviceId === selected) ? <option value={selected}>Selected device unavailable</option> : null}
              {devices.filter((device) => device.deviceId && device.deviceId !== 'default' && device.deviceId !== 'communications').map((device) => (
                <option key={device.deviceId} value={device.deviceId} disabled={input && !device.label}>{device.label || 'Unnamed device'}</option>
              ))}
            </select>
          </HelpField>
        })}
      </div>
      {audioDevices?.reason !== 'audio_devices_ready' && <p className="console__detail" role="status">{audioDevices?.reason?.replaceAll('_', ' ') ?? 'Loading sound devices…'}</p>}
      <button type="button" disabled={disabled} onClick={() => onCommand({ type: 'refresh_audio_devices' })}>Refresh sound devices</button>
      <section aria-label="Camera vision">
        <h3>Camera</h3>
        <button type="button" disabled={disabled || checkingCamera || !bridge?.checkCamera} onClick={() => void checkCamera()}>{checkingCamera ? 'Checking camera…' : 'Check camera capture'}</button>
        {cameraCheck && <p role="status">{cameraCheck}</p>}
      </section>
      <details className="console__technical"><summary>Diagnostics</summary>
      <div className="console__overview-grid">
        <OverviewField label="state" value={displayValue(value?.state)} />
        <OverviewField label="FPS" value={value ? value.fps.toFixed(1) : '—'} />
        <OverviewField label="mouth" value={value ? value.mouthOpen.toFixed(3) : '—'} />
        <OverviewField label="underruns" value={displayValue(value?.audioUnderruns)} />
        <OverviewField label="voice gain" value={value ? value.voiceGain.toFixed(2) : '—'} />
        <OverviewField label="music gain" value={value ? value.musicGain.toFixed(2) : '—'} />
        <OverviewField label="reason" value={displayValue(value?.reason)} />
        <label className="console__overview-field"><small>waveform</small><meter min="0" max="1" value={value?.waveform ?? 0} /></label>
      </div>
      <section aria-label="Wake microphone diagnostics">
        <h3>Wake microphone — live input</h3>
        <p role="status">{value?.wakeInput ? ({
          inactive: 'Wake listener inactive — microphone released or unavailable.',
          waiting: 'Waiting for the first audio blocks…',
          stalled: 'No audio blocks for over 3 seconds — microphone stream may be stalled.',
          recovering: 'Wake microphone stopped delivering audio. Restarting the listener…',
          failed: 'Wake microphone unavailable. Check the microphone connection, save any draft edits, then close and restart Magic Mirror.',
          silent: 'Audio blocks arriving, but the signal is silent or very quiet.',
          signal: 'Sound is reaching the wake detector. Sound activity is not a wake-word match.',
        } as const)[value.wakeInput.state] : 'Wake input diagnostics unavailable.'}</p>
        <WakeRecoveryStatus recovery={value?.wakeInput?.recovery} />
        <label className="console__input-level">Input level
          <meter aria-label="Wake microphone level" min="0" max="100"
            value={value?.wakeInput?.peak ? Math.max(0, 100 + 100 * 20 * Math.log10(value.wakeInput.peak) / 60) : 0} />
        </label>
        <p className="console__detail">{value?.wakeInput ? `Peak ${value.wakeInput.state === 'silent' || value.wakeInput.state === 'signal' ? `${value.wakeInput.peak > 0 ? (20 * Math.log10(value.wakeInput.peak)).toFixed(1) : '−∞'} dBFS` : 'unavailable'} · Blocks ${value.wakeInput.blocks} · Last block ${value.wakeInput.lastBlockAgeMs === null ? 'not received' : `${value.wakeInput.lastBlockAgeMs} ms ago`} · Wake detections ${value.wakeInput.detections}` : 'Waiting for wake worker…'}</p>
        <p className="console__detail">Measures the existing wake stream only; no recording or transcription. Updates twice per second.</p>
      </section>
      <details className="console__technical"><summary>Avatar motions, expressions and test tools</summary>
      <button type="button" onClick={() => onCommand({ type: 'stop_avatar_test' })}>Stop avatar tests</button>
      <p className="console__label">States / motions</p>
      <div className="console__command-list">
        {AVATAR_RUNTIME_STATES.filter((stateName) => stateName !== 'OfflineLoop').map((stateName) => (
          <button key={stateName} type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'state', state: stateName })}>
            {stateName}
          </button>
        ))}
      </div>
      <p className="console__label">Expressions</p>
      <div className="console__command-list">
        {REN_EXPRESSION_NAMES.map((name) => (
          <button key={name} type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'expression', name })}>{name}</button>
        ))}
      </div>
      <p className="console__label">Fallback check</p>
      <div className="console__command-list">
        <button type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'asset_failure', action: 'inject' })}>Inject avatar asset failure</button>
        <button type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'asset_failure', action: 'clear' })}>Clear avatar asset failure</button>
      </div>
      <p className="console__label">Audio checks</p>
      <div className="console__command-list">
        <button type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'recorded_audio', action: 'play' })}>Play recorded AI</button>
        <button type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'recorded_audio', action: 'stop' })}>Stop recorded AI</button>
        <button type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'music', action: 'play' })}>Play music</button>
        <button type="button" disabled={disabled || !developerMode} onClick={() => onCommand({ type: 'music', action: 'stop' })}>Stop music</button>
      </div>
      </details>
      </details>

      <div className="console__device-save console__action-row">
        <button type="button" className="console__primary" disabled={disabled || saving || !audioDevices} onClick={() => void save()}>{saving ? 'Saving…' : 'Save device settings'}</button>
        {draftPreferences && <button type="button" disabled={saving} onClick={() => { setDraftPreferences(null); setSaveResult('Changes discarded.') }}>Discard changes</button>}
        <span role="status">{saveResult || (draftPreferences ? 'Unsaved device changes' : 'Device settings are saved')}</span>
      </div>
    </section>
  )
}

function toModuleFilter(value: string): EventModuleFilter {
  return value === 'all' || MODULES.includes(value as ModuleId) ? value as EventModuleFilter : 'all'
}

function toStatusFilter(value: string): EventStatusFilter {
  return value === 'all' || EVENT_STATUSES.includes(value as (typeof EVENT_STATUSES)[number])
    ? value as EventStatusFilter
    : 'all'
}

function toSourceFilter(value: string): EventSourceFilter {
  return value === 'all' || EVENT_SOURCES.includes(value as (typeof EVENT_SOURCES)[number])
    ? value as EventSourceFilter
    : 'all'
}

function EventsPanel({
  state,
  moduleFilter,
  statusFilter,
  sourceFilter,
  onModuleFilterChange,
  onStatusFilterChange,
  onSourceFilterChange,
  onLoadOlder,
  bridgeAvailable,
}: {
  readonly state: EventsState
  readonly moduleFilter: EventModuleFilter
  readonly statusFilter: EventStatusFilter
  readonly sourceFilter: EventSourceFilter
  readonly onModuleFilterChange: (value: EventModuleFilter) => void
  readonly onStatusFilterChange: (value: EventStatusFilter) => void
  readonly onSourceFilterChange: (value: EventSourceFilter) => void
  readonly onLoadOlder: () => void
  readonly bridgeAvailable: boolean
}): React.JSX.Element {
  const loading = state.status === 'loading'
  const canLoadOlder = bridgeAvailable && !loading && state.nextBeforeSequence !== null

  return (
    <section className="console__panel" aria-labelledby="console-events">
      <div className="console__panel-heading">
        <div>
          <p className="console__eyebrow">Metadata only</p>
          <h2 id="console-events">Events</h2>
        </div>
        <span className="console__status">Recent events</span>
      </div>

      {loading ? <p className="console__request-state" aria-live="polite">Loading Events…</p> : null}
      {state.status === 'success' ? (
        <p className="console__success" role="status">Loaded {state.events.length} metadata events.</p>
      ) : null}
      {state.status === 'failure' ? (
        <div className="console__fault"><ReasonDetail code={state.reason} /></div>
      ) : null}

      <div className="console__filters" aria-label="Event filters">
        <HelpField help={FIELD_HELP.eventModule}>
          <span>module</span>
          <select
            aria-label="module"
            value={moduleFilter}
            onChange={(event) => onModuleFilterChange(toModuleFilter(event.currentTarget.value))}
          >
            <option value="all">All</option>
            {MODULES.map((module) => <option key={module} value={module}>{module}</option>)}
          </select>
        </HelpField>
        <HelpField help={FIELD_HELP.eventStatus}>
          <span>status</span>
          <select
            aria-label="status"
            value={statusFilter}
            onChange={(event) => onStatusFilterChange(toStatusFilter(event.currentTarget.value))}
          >
            <option value="all">All</option>
            {EVENT_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
        </HelpField>
        <HelpField help={FIELD_HELP.eventSource}>
          <span>source</span>
          <select
            aria-label="source"
            value={sourceFilter}
            onChange={(event) => onSourceFilterChange(toSourceFilter(event.currentTarget.value))}
          >
            <option value="all">All</option>
            {EVENT_SOURCES.map((source) => <option key={source} value={source}>{source}</option>)}
          </select>
        </HelpField>
      </div>

      <div className="console__table-wrap">
        <table>
          <thead>
            <tr>
              {CONSOLE_UI_CONTRACT.events.columns.map((column) => <th key={column}>{column}</th>)}
            </tr>
          </thead>
          <tbody>
            {state.events.length === 0 ? (
              <tr>
                <td colSpan={CONSOLE_UI_CONTRACT.events.columns.length} className="console__empty">
                  {loading ? 'Loading events…' : 'No events loaded.'}
                </td>
              </tr>
            ) : state.events.map((event, index) => (
              <tr key={`${eventSummaryKey(event)}-${index}`}>
                <td>{event.time}</td>
                <td>{event.module}</td>
                <td>{event.event}</td>
                <td>{event.status}</td>
                <td>{event.duration_ms === undefined ? '—' : `${event.duration_ms} ms`}</td>
                <td>{displayValue(event.error_code)}</td>
                <td>{displayValue(event.session_id)}</td>
                <td>{displayValue(event.reason)}</td>
                <td>{displayValue(event.source)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="console__pagination">
        <span>{state.nextBeforeSequence === null ? 'No older events' : 'Older events available'}</span>
        <button type="button" disabled={!canLoadOlder} onClick={onLoadOlder}>Load older events</button>
      </div>
    </section>
  )
}

export function PhaseTestsPanel({
  state,
  selectedPhase,
}: {
  readonly state: PhaseTestsViewState
  readonly selectedPhase?: PhaseTestPhase
}): React.JSX.Element {
  const payload = state.status === 'success' ? state.value : null
  const latest = payload?.latest ?? null
  const phase = payload?.phase ?? selectedPhase ?? '1'

  return (
    <section className="console__panel" aria-labelledby="console-phase-tests">
      <div className="console__panel-heading">
        <div>
          <p className="console__eyebrow">Validated metadata only</p>
          <h2 id="console-phase-tests">Phase Tests</h2>
        </div>
        <span className="console__status">Read-only</span>
      </div>

      <p className="console__muted">{CONSOLE_UI_CONTRACT.phaseTests.ownershipCopy}</p>
      <p className="console__muted">Selected phase: Phase {phase}</p>
      {state.status === 'loading' ? (
        <p className="console__request-state" aria-live="polite">Loading Phase Tests…</p>
      ) : null}
      {state.status === 'failure' ? (
        <div className="console__fault" role="alert"><OperatorMessage text={`Phase Tests failed: ${state.error}; ${state.reason}`} /></div>
      ) : null}
      {state.status === 'success' && latest === null ? (
        <p className="console__notice" role="status">No Phase {phase} records yet.</p>
      ) : null}
      {latest !== null ? (
        <div className="console__phase-test-record" role="status">
          <p className="console__muted">Latest validated Phase {phase} record</p>
          <dl className="console__summary-fields">
            <MetadataEntry name="phase" value={latest.phase} />
            <MetadataEntry name="demoId" value={latest.demoId} />
            <MetadataEntry name="build" value={latest.build} />
            <MetadataEntry name="time" value={latest.time} />
            <MetadataEntry
              name="result"
              value={CONSOLE_UI_CONTRACT.phaseTests.resultLabels[latest.result]}
              valueClassName={phaseTestResultClass(latest.result)}
            />
            <MetadataEntry name="note" value={latest.note} />
          </dl>
        </div>
      ) : null}
    </section>
  )
}

function confirmationFromDiff(
  diff: ConsoleConfigPayload['publishDiff'],
): ConsoleDiffConfirmation {
  return {
    operation: diff.operation,
    expectedActiveVersion: diff.expectedActiveVersion,
    changedPaths: diff.changed.map((entry) => entry.path).slice().sort(),
    nonModelChanges: diff.nonModelChanges,
    confirmationDigest: diff.confirmationDigest,
  }
}

interface ConfigPanelProps {
  readonly onEditingChange?: (editing: boolean) => void
  readonly state: ConfigState
  readonly bridge: ConsoleBridge | null
  readonly bridgeAvailable: boolean
  readonly onChanged: () => void
}

export function ConfigPanel({
  state,
  bridge,
  bridgeAvailable,
  onChanged,
  onEditingChange,
}: ConfigPanelProps): React.JSX.Element {
  const config = state.status === 'success' ? state.value : null
  // The saved Config this editor loaded. A later read never replaces unsaved edits.
  const [base, setBase] = useState<ConsoleConfigPayload | null>(config)
  const [draft, setDraft] = useState<ConsoleConfigDraftInput | null>(
    config === null ? null : safeDraftFromConfig(config.draft),
  )
  const latest = useRef({ base, draft })
  latest.current = { base, draft }
  const acceptRefresh = useRef(false)
  const [conflict, setConflict] = useState(false)
  const [confirmReload, setConfirmReload] = useState(false)
  const [confirmRollback, setConfirmRollback] = useState(false)
  const [result, setResult] = useState('')
  const [fieldErrors, setFieldErrors] = useState<readonly ConsoleFieldError[]>([])
  const panel = useRef<HTMLElement>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (config === null) return
    const { base: loaded, draft: local } = latest.current
    setConfirmRollback(false)
    if (acceptsEditorRefresh(loaded && safeDraftFromConfig(loaded.draft), local && safeDraftFromConfig(local), acceptRefresh.current)) {
      acceptRefresh.current = false
      setBase(config); setDraft(safeDraftFromConfig(config.draft)); setConflict(false); setConfirmReload(false)
    } else if (config.draftRevision === loaded?.draftRevision) setBase(config)
    else setConflict(true)
  }, [config])

  const disabled = !bridgeAvailable || bridge === null || draft === null || base === null || config === null || busy
  const dirty = draft !== null && base !== null
    && JSON.stringify(safeDraftFromConfig(draft)) !== JSON.stringify(safeDraftFromConfig(base.draft))
  useEffect(() => onEditingChange?.(dirty || busy || conflict), [dirty, busy, conflict, onEditingChange])
  const loadLatest = (): void => {
    if (config !== null) { setBase(config); setDraft(safeDraftFromConfig(config.draft)) }
    acceptRefresh.current = true; setConflict(false); setConfirmReload(false); setFieldErrors([])
    setResult('Loaded the latest saved draft.')
    onChanged()
  }
  const updateDraft = (update: (current: ConsoleConfigDraftInput) => ConsoleConfigDraftInput): void => {
    // Read event-backed values while the change handler still owns currentTarget.
    if (draft !== null) setDraft(mergeAvatarDraft(draft, update(draft), draft.avatarCatalog?.activeAvatarId ?? ''))
  }
  const run = async (action: () => Promise<ConsoleResponse<unknown>>): Promise<void> => {
    setBusy(true)
    try {
      const response = await action()
      const activeIndex = draft?.avatarCatalog?.avatars.findIndex(a => a.id === draft.avatarCatalog?.activeAvatarId)
      setFieldErrors(response.ok ? [] : (response.fields ?? []).map(field => {
        const path = normalizeFieldPath(field.path)
        const avatarPath = `avatarCatalog.avatars.${activeIndex}.`
        const suffix = path.startsWith(avatarPath) ? path.slice(avatarPath.length) : path
        return { ...field, path: suffix === 'name' ? 'personaName' : suffix === 'wakePhrase' ? 'wake.phrase' : suffix }
      }))
      setResult(response.ok ? 'Operation completed.' : consoleFailureText(response))
      if (response.ok) { acceptRefresh.current = true; onChanged() }
      else if (isStaleConfigFailure(response.error)) {
        // Read the newer saved state; unsaved edits stay until the operator loads it.
        if (response.error === 'console_config_draft_conflict') setConflict(true)
        onChanged()
      }
    } catch {
      setResult('Console operation failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <FieldErrorsContext.Provider value={{ errors: fieldErrors, focus: fieldErrors[0] ?? null }}>
    <section ref={panel} className="console__panel" aria-labelledby="console-config" onChangeCapture={() => setFieldErrors([])}>
      <div className="console__panel-heading">
        <div>
          <p className="console__eyebrow">Application settings</p>
          <h2 id="console-config">Config</h2>
        </div>
        <span className="console__status">Safe Draft</span>
      </div>

      {state.status === 'loading' ? <p className="console__request-state">Loading Config…</p> : null}
      {state.status === 'failure' ? (
        <div className="console__fault"><ReasonDetail code={state.reason} /></div>
      ) : null}
      {config === null ? <p className="console__muted">Config is unavailable until Main is ready.</p> : null}
      {conflict ? <div className="console__fault" role="alert">{DRAFT_CONFLICT_MESSAGE}
        {confirmReload ? <><span>Loading the latest draft replaces your unsaved edits here.</span>
          <button type="button" onClick={loadLatest}>Discard my edits and load latest</button>
          <button type="button" onClick={() => setConfirmReload(false)}>Keep editing</button></>
          : <button type="button" onClick={() => setConfirmReload(true)}>Load the latest draft…</button>}
      </div> : null}

      <div className="console__config-grid">
        <fieldset>
          <legend>Active</legend>
          <dl className="console__summary-fields">
            <MetadataEntry name="configVersion" value={config?.active.configVersion} />
            <MetadataEntry name="personaName" value={config?.active.personaName} />
            <MetadataEntry name="voice" value={config?.active.voice} />
            <MetadataEntry name="idleSeconds" value={config?.active.idleSeconds} />
            <MetadataEntry name="wake" value={config?.active.wake.phrase} />
            <MetadataEntry name="faceModel" value={config?.active.faceModel.detectorId} />
            <MetadataEntry name="assets" value={config?.active.assets.offlineLoopVideo} />
            <MetadataEntry name="adapters" value={config?.active.adapters.lighting} />
          </dl>
        </fieldset>

        <fieldset>
          <legend>Previous</legend>
          <dl className="console__summary-fields">
            <MetadataEntry name="configVersion" value={config?.previous.configVersion} />
            <MetadataEntry name="personaName" value={config?.previous.personaName} />
            <MetadataEntry name="voice" value={config?.previous.voice} />
            <MetadataEntry name="idleSeconds" value={config?.previous.idleSeconds} />
            <MetadataEntry name="wake" value={config?.previous.wake.phrase} />
            <MetadataEntry name="faceModel" value={config?.previous.faceModel.detectorId} />
            <MetadataEntry name="assets" value={config?.previous.assets.offlineLoopVideo} />
            <MetadataEntry name="adapters" value={config?.previous.adapters.lighting} />
          </dl>
        </fieldset>

        <fieldset>
          <legend>Draft safe fields</legend>
          <HelpField fieldPath="personaName" help={FIELD_HELP.configPersona}>
            <span>Legacy persona name</span>
            <input
              type="text"
              value={draft?.personaName ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, personaName: event.currentTarget.value }))}
            />
          </HelpField>
          <HelpField fieldPath="voice" help={FIELD_HELP.configVoice}>
            <span>Base voice</span>
            <input
              type="text"
              value={draft?.voice ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, voice: event.currentTarget.value }))}
            />
          </HelpField>
          <HelpField fieldPath="idleSeconds" help={FIELD_HELP.idle}>
            <span>Sleep after inactivity (seconds)</span>
            <NumberInput min={1} max={86400}
              type="number"
              value={draft?.idleSeconds ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, idleSeconds: Number(event.currentTarget.value) }))}
            />
          </HelpField>
          <HelpField fieldPath="wake.phrase" help={FIELD_HELP.wakePhrase}>
            <span>Conversation wake phrase</span>
            <input
              type="text"
              value={draft?.wake.phrase ?? ''}
              readOnly={draft?.avatarCatalog !== undefined}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, wake: { ...current.wake, phrase: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="wake.modelVersion" help={FIELD_HELP.wakeVersion}>
            <span>Wake model version</span>
            <input
              type="text"
              value={draft?.wake.modelVersion ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, wake: { ...current.wake, modelVersion: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="wake.packageId" help={FIELD_HELP.wakePackage}>
            <span>Wake keyword package</span>
            <input
              type="text"
              value={draft?.wake.packageId ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({
                ...current,
                wake: { ...current.wake, packageId: event.currentTarget.value },
              }))}
            />
          </HelpField>
          <HelpField fieldPath="faceModel.detectorId" help={FIELD_HELP.faceDetector}>
            <span>Face detector</span>
            <input
              type="text"
              value={draft?.faceModel.detectorId ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, faceModel: { ...current.faceModel, detectorId: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="faceModel.recognizerId" help={FIELD_HELP.faceRecognizer}>
            <span>Face recognizer</span>
            <input
              type="text"
              value={draft?.faceModel.recognizerId ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, faceModel: { ...current.faceModel, recognizerId: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="assets.offlineLoopVideo" help={FIELD_HELP.offlineVideo}>
            <span>Offline loop video</span>
            <input
              type="text"
              value={draft?.assets.offlineLoopVideo ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, assets: { ...current.assets, offlineLoopVideo: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="assets.avatarDir" help={FIELD_HELP.avatarDirectory}>
            <span>Avatar asset folder</span>
            <input
              type="text"
              value={draft?.assets.avatarDir ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, assets: { ...current.assets, avatarDir: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="assets.musicDir" help={FIELD_HELP.musicDirectory}>
            <span>Music asset folder</span>
            <input
              type="text"
              value={draft?.assets.musicDir ?? ''}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, assets: { ...current.assets, musicDir: event.currentTarget.value } }))}
            />
          </HelpField>
          <HelpField fieldPath="adapters.lighting" help={FIELD_HELP.lightingAdapter}>
            <span>Lighting adapter</span>
            <select
              value={draft?.adapters.lighting ?? 'mock'}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, adapters: { ...current.adapters, lighting: event.currentTarget.value as 'mock' | 'physical' } }))}
            >
              <option value="mock">mock</option>
              <option value="physical">physical</option>
            </select>
          </HelpField>
          <HelpField fieldPath="adapters.fog" help={FIELD_HELP.fogAdapter}>
            <span>Fog adapter</span>
            <select
              value={draft?.adapters.fog ?? 'mock'}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, adapters: { ...current.adapters, fog: event.currentTarget.value as 'mock' | 'physical' } }))}
            >
              <option value="mock">mock</option>
              <option value="physical">physical</option>
            </select>
          </HelpField>
          <HelpField fieldPath="adapters.music" help={FIELD_HELP.musicAdapter}>
            <span>Music adapter</span>
            <select
              value={draft?.adapters.music ?? 'mock'}
              disabled={disabled}
              onChange={(event) => updateDraft((current) => ({ ...current, adapters: { ...current.adapters, music: event.currentTarget.value as 'mock' | 'physical' } }))}
            >
              <option value="mock">mock</option>
              <option value="physical">physical</option>
            </select>
          </HelpField>
        </fieldset>
      </div>

      <div className="console__action-row">
        <button type="button" disabled={disabled || conflict} onClick={() => {
          if (panel.current && focusInvalidField(panel.current)) { setResult('Correct the highlighted field before saving.'); return }
          if (bridge && draft && base) void run(() => bridge.saveDraft(draft, base.draftRevision))
        }}>Save configuration draft</button>
        <button type="button" disabled={disabled || dirty} onClick={() => bridge && void run(() => bridge.testDraft())}>Test Draft</button>
      </div>
      <p role="status">{result}{dirty ? ' · Unsaved edits — save changes first.' : ''}</p>

      {config?.draftTest ? (
        <p className={config.draftTest.result === 'mock_passed' ? 'console__success' : 'console__fault'} role="status">
          {config.draftTest.result === 'mock_passed' ? 'Mock passed' : 'Mock failed'} · source=simulator · {config.draftTest.reason}
        </p>
      ) : null}

      <div className="console__diff-grid">
        {([
          ['Publish', config?.publishDiff],
          ['Rollback', config?.rollbackDiff],
        ] as const).map(([label, diff]) => (
          <fieldset key={label}>
            <legend>{label}</legend>
            <strong>changed paths</strong>
            <ul className="console__path-list">
              {(diff?.changed ?? []).map((entry) => (
                <li key={`${label}-${entry.path}`}>{entry.path} · {entry.kind} · {entry.change}</li>
              ))}
            </ul>
            <span>nonModelChanges: {diff?.nonModelChanges ? 'true' : 'false'}</span>
            <span>complete confirmation required</span>
            <button
              type="button"
              disabled={disabled || dirty || conflict || diff === undefined || !diff.changed.length
                || label === 'Publish' && config?.draftTest?.result !== 'mock_passed'}
              onClick={() => {
                if (!bridge || !diff) return
                if (label === 'Rollback') setConfirmRollback(true)
                else void run(() => bridge.publish(confirmationFromDiff(diff)))
              }}
            >
              {label}
            </button>
            {label === 'Rollback' && confirmRollback && diff ? (
              <div className="profile-publish-confirmation" role="group" aria-label="Confirm rollback">
                <strong>Roll back to the previous published configuration (v{config?.previous.configVersion ?? '—'})?</strong>
                <p>The live configuration and the saved draft both become the previous version; unpublished saved changes are replaced. Changed paths: {diff.changed.length}.</p>
                <button type="button" disabled={disabled || dirty || conflict} onClick={() => {
                  setConfirmRollback(false)
                  if (bridge) void run(() => bridge.rollback(confirmationFromDiff(diff)))
                }}>Confirm rollback</button>
                <button type="button" onClick={() => setConfirmRollback(false)}>Cancel</button>
              </div>
            ) : null}
          </fieldset>
        ))}
      </div>
    </section>
    </FieldErrorsContext.Provider>
  )
}

interface ModelsPanelProps {
  readonly onEditingChange?: (editing: boolean) => void
  readonly state: ModelsState
  readonly bridge: ConsoleBridge | null
  readonly bridgeAvailable: boolean
  readonly onChanged: () => void
}


interface ScenesPanelProps {
  readonly onSharedMedia?: () => void
  /** Increments when the control bar's Stop All runs. */
  readonly stopSignal?: number
  readonly onPortraitImages?: () => void
  readonly lifecycle?: string
  readonly onEditingChange?: (editing: boolean) => void
  readonly voiceOnly?: boolean
  readonly visible?: boolean
  readonly dialogueOnly?: boolean
  readonly state: ConfigState
  readonly bridge: ConsoleBridge | null
  readonly bridgeAvailable: boolean
  readonly onChanged: () => void
}

export function ScenesPanel({
  state,
  bridge,
  bridgeAvailable,
  onChanged,
  visible = true,
  lifecycle,
  onEditingChange,
  onSharedMedia,
  stopSignal = 0,
  onPortraitImages,
}: ScenesPanelProps): React.JSX.Element {
  // Keep the editor mounted while Save/Test/Publish refresh their read model.
  const lastPayload = useRef<ConsoleConfigPayload | null>(null)
  if (state.status === 'success') lastPayload.current = state.value
  const payload = lastPayload.current
  const [rawDraft, setRawDraft] = useState<ConsoleConfigDraftInput | null>(null)
  const [fieldErrors, setFieldErrors] = useState<readonly FieldErrorTarget[]>([])
  const panel = useRef<HTMLElement>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [memoryEditing, setMemoryEditing] = useState(false)
  const retainLocalDraft = useRef(false)
  const acceptRefresh = useRef(false)
  const savedDraftRefresh = useRef<SavedDraftRefresh | null>(null)
  const baseline = useRef<ConsoleConfigDraftInput | null>(null)
  const [conflict, setConflict] = useState(false)
  const [publishReview, setPublishReview] = useState(false)
  const [previewRevision, setPreviewRevision] = useState(0)
  const sceneTestGeneration = useRef(0)
  const saveCheckController = useRef<AbortController | null>(null)
  const [savePhase, setSavePhase] = useState<'idle' | 'saving' | 'checking'>('idle')
  const latestSceneDraft = useRef(rawDraft)
  latestSceneDraft.current = rawDraft
  const [editingAvatarId, setEditingAvatarId] = useState('')
  const [deletingAvatarId, setDeletingAvatarId] = useState<string | null>(null)
  const [deleteError, setDeleteError] = useState('')
  const [nameFocusId, setNameFocusId] = useState<string | null>(null)
  const editingId = rawDraft?.avatarCatalog?.avatars.some(a => a.id === editingAvatarId)
    ? editingAvatarId : rawDraft?.avatarCatalog?.activeAvatarId ?? ''
  const draft = rawDraft ? projectAvatarDraft(rawDraft, editingId) : null
  const editingAvatar = rawDraft?.avatarCatalog?.avatars.find(a => a.id === editingId)
  const avatarFieldPath = editingAvatar ? `avatar.${editingAvatar.id}` : ''
  const [libraryModels, setLibraryModels] = useState<import('../../shared/avatar-profiles').AvatarModel[]>([])
  const editingModel = libraryModels.find(m => m.id === editingAvatar?.modelId) ?? rawDraft?.avatarCatalog?.models.find(m => m.id === editingAvatar?.modelId)
  const setDraft = (update: React.SetStateAction<ConsoleConfigDraftInput | null>): void => {
    setRawDraft(current => {
      const projected = current ? projectAvatarDraft(current, editingId) : null
      const next = typeof update === 'function' ? update(projected) : update
      return current && next ? mergeAvatarDraft(current, next, editingId) : next
    })
  }
  const updateAvatar = (avatar: AvatarProfile): void => setRawDraft(current => current?.avatarCatalog
    ? projectAvatarDraft({ ...current, avatarCatalog: { ...current.avatarCatalog,
      avatars: current.avatarCatalog.avatars.map(a => a.id === avatar.id ? avatar : a) } }) : current)
  const updateCatalog = (catalog: AvatarCatalog): void => setRawDraft(current => current ? projectAvatarDraft({ ...current, avatarCatalog: catalog }) : current)
  const resourceDraft = draft ? { ...draft,
    visualAssets: draft.visualAssets.filter(a => !draft.avatarCatalog || canUseAvatarResource(draft.avatarCatalog, editingId, 'visual', a.id)),
    musicAssets: draft.musicAssets.filter(a => !draft.avatarCatalog || canUseAvatarResource(draft.avatarCatalog, editingId, 'music', a.id)),
    sceneActions: draft.sceneActions.filter(a => canUseAvatarAction(draft.avatarCatalog, editingId, a)),
  } : null
  const mergeResourceDraft = (next: ConsoleConfigDraftInput): void => setDraft(current => current ? { ...next,
    visualAssets: [...current.visualAssets.filter(a => !resourceDraft?.visualAssets.some(b => a.id === b.id)), ...next.visualAssets],
    musicAssets: [...current.musicAssets.filter(a => !resourceDraft?.musicAssets.some(b => a.id === b.id)), ...next.musicAssets],
    sceneActions: [...current.sceneActions.filter(a => !resourceDraft?.sceneActions.some(b => a.id === b.id)), ...next.sceneActions],
  } : next)
  const [result, setResult] = useState('Edits stay in draft until you publish.')
  const [busy, setBusy] = useState(false)
  const [mediaTestFailed, setMediaTestFailed] = useState(false)
  const [section, setSection] = useState<AvatarSection>('Persona')
  const showFieldErrors = (fields: readonly ConsoleFieldError[] | undefined, submitted: ConsoleConfigDraftInput): void => {
    const errors = resolveFieldErrors(fields ?? [], submitted, editingId)
    setFieldErrors(errors)
    const first = errors[0]
    if (first?.avatarId) setEditingAvatarId(first.avatarId)
    if (first?.section) setSection(first.section)
  }
  const hasModelChanges = payload?.publishDiff.changed.some(change => change.kind === 'model') ?? false
  const applyOnSave = (section === 'Media' || section === 'Appearance') && !hasModelChanges
  const voiceOnly = section === 'Voice'
  const dialogueOnly = PROFILE_SECTIONS.includes(section as typeof PROFILE_SECTIONS[number]) && section !== 'Spells & scenes'
  const personaOnly = section === 'Persona'
  const avatarView = section === 'Appearance' ? 'appearance' : 'character'
  const editorView = section === 'Media library' ? 'media' : section === 'Action library' ? 'library' : section === 'Rig library' ? 'rigs' : 'scenes'
  const availableModels = [...new Map([...(rawDraft?.avatarCatalog?.models ?? []), ...libraryModels].map(model => [model.id, model])).values()]
  useEffect(() => {
    if (!visible || !bridge?.listAvatarModels) return
    let current = true
    void bridge.listAvatarModels().then(response => {
      if (!current) return
      if (response.ok) setLibraryModels(response.value.models)
      else setResult(`Cubism library unavailable: ${response.reason}`)
    }).catch(() => { if (current) setResult('Cubism library unavailable.') })
    return () => { current = false }
  }, [visible, section, bridge])
  const [importFailures, setImportFailures] = useState<{ name: string; reason: string }[]>([])
  const importMedia = async (request: MediaImportRequest, actionId?: string, mediaAvatarId?: string): Promise<void> => {
    if (!bridge || busy) return
    setBusy(true); setImportFailures([]); setResult('Importing media…')
    try {
      const response = await importMediaBatch(bridge, request)
      setImportFailures(response.failures)
      setRawDraft(current => {
        if (!current) return current
        const visuals = response.assets.filter((a): a is ManagedVisualAsset => 'kind' in a)
        const music = response.assets.filter((a): a is Exclude<ImportedMedia, ManagedVisualAsset> => !('kind' in a))
        const first = response.assets[0]
        return { ...current,
          avatarCatalog: current.avatarCatalog && mediaAvatarId ? { ...current.avatarCatalog,
            avatars: current.avatarCatalog.avatars.map(avatar => avatar.id === mediaAvatarId
              ? addAvatarMedia(avatar, response.assets, current.avatarCatalog) : avatar) } : current.avatarCatalog,
          visualAssets: [...current.visualAssets, ...visuals.filter(a => !current.visualAssets.some(old => old.id === a.id))].filter((a, i, all) => all.findIndex(b => b.id === a.id) === i),
          musicAssets: [...current.musicAssets, ...music.filter(a => !current.musicAssets.some(old => old.id === a.id))].filter((a, i, all) => all.findIndex(b => b.id === a.id) === i),
          sceneActions: current.sceneActions.map(a => {
            if (!first || a.id !== actionId) return a
            if (a.kind === 'visual' && 'kind' in first) return { ...a, assetId: first.id, playback: first.kind === 'video' ? 'once' as const : 'still' as const, audio: 'muted' as const, gain: 0 }
            if (a.kind === 'music' && !('kind' in first)) return { id: a.id, name: a.name, enabled: a.enabled, kind: 'music' as const, command: 'play' as const, assetId: first.id, gain: 0.5, loop: false }
            return a
          }),
        }
      })
      setResult(response.cancelled ? 'Media import cancelled.' : `Imported ${response.assets.length} file(s)${response.failures.length ? `; ${response.failures.length} failed` : ''}. ${mediaAvatarId ? 'Media selected. Save & apply below.' : `${actionId && response.assets.length ? 'Selected in this action. ' : ''}Save all changes to keep the links.`}`)
    } finally { setBusy(false) }
  }

  useEffect(() => {
    if (!payload) return
    const next = safeDraftFromConfig(payload.draft)
    const previous = baseline.current
    baseline.current = next
    setPublishReview(false)
    if (retainLocalDraft.current) { retainLocalDraft.current = false; return }
    const pendingSave = savedDraftRefresh.current
    const savedRefresh = pendingSave !== null && draftFingerprint(next) === pendingSave.savedFingerprint
    const decision = draftRefreshDecision(previous, next, latestSceneDraft.current, acceptRefresh.current, pendingSave)
    if (savedRefresh || decision === 'conflict') savedDraftRefresh.current = null
    if (savedRefresh) setConflict(false)
    if (decision !== 'accept') {
      if (decision === 'conflict') setConflict(true)
      return
    }
    acceptRefresh.current = false
    setRawDraft(current => savedRefresh && draftRefreshDecision(previous, next, current, false, pendingSave) !== 'accept' ? current : next)
    setConflict(false)
  }, [payload])

  useEffect(() => bridge?.onSceneStatus((event) => {
    const sceneId = event.type === 'finished' ? event.result.sceneId : event.sceneId
    const config = latestSceneDraft.current
    const scene = (config?.avatarCatalog?.avatars.flatMap(a => a.scenes) ?? config?.scenes)?.find(s => s.id === sceneId)
    const name = scene?.name ?? 'Playback'
    if (event.type === 'finished') {
      const reasons = [...new Set(event.result.actions.flatMap(a => a.errorCode ? [a.errorCode] : []))]
      setResult(`${name}: ${event.result.status}.${reasons.length ? ` Reason: ${reasons.join(', ')}.` : ''}`)
    } else {
      const step = scene?.stages.find(s => s.id === event.stageId)
      setResult(`${name}: ${event.type === 'started' ? 'started' : `${step?.name ?? 'Step'} started`}.`)
    }
  }), [bridge])

  const editorDisabled = !bridgeAvailable || bridge === null || draft === null || payload === null || (busy && savePhase === 'idle')
  const disabled = editorDisabled || busy || conflict || memoryEditing || state.status !== 'success'
  const invalidPresentation = !!rawDraft && (!!rawDraft.presentation && !parsePresentation(rawDraft.presentation)
    || !!rawDraft.avatarCatalog?.avatars.some(avatar => !parsePresentation(avatar.presentation)))
  const localFingerprint = useMemo(() => rawDraft ? draftFingerprint(safeDraftFromConfig(rawDraft)) : null, [rawDraft])
  const savedFingerprint = useMemo(() => payload ? draftFingerprint(safeDraftFromConfig(payload.draft)) : null, [payload])
  const dirty = localFingerprint !== null && savedFingerprint !== null && localFingerprint !== savedFingerprint
  useEffect(() => onEditingChange?.(dirty || busy || conflict || memoryEditing), [dirty, busy, conflict, memoryEditing, onEditingChange])
  useEffect(() => { setPublishReview(false) }, [dirty, editingId, section])
  const activeAvatar = payload?.active.avatarCatalog?.avatars.find(a => a.id === payload.active.avatarCatalog?.activeAvatarId)
  const deletingAvatar = rawDraft?.avatarCatalog?.avatars.find(avatar => avatar.id === deletingAvatarId)
  const deleteReason = avatarDeletionReason(rawDraft?.avatarCatalog, editingId, activeAvatar?.id ?? '')
  const changes = useMemo(() => payload ? [
    ...workspaceChanges(safeDraftFromConfig(payload.active), safeDraftFromConfig(payload.draft)),
    ...payload.publishDiff.changed.filter(change => change.kind === 'model').map(change => `AI model: ${change.path}`),
  ] : [], [payload])
  const unsavedChanges = useMemo(() => payload && rawDraft ? workspaceChanges(safeDraftFromConfig(payload.draft), rawDraft) : [], [payload, rawDraft])
  const activationReason = avatarActivationReason(payload, editingId, dirty || conflict, lifecycle)
  const replaceAction = (actionId: string, next: SceneActionDefinition): void => {
    setDraft((current) => current === null ? current : {
      ...current,
      sceneActions: current.sceneActions.map((action) => action.id === actionId ? next : action),
    })
  }
  const runResponse = async (
    operation: () => Promise<ConsoleResponse<unknown>>,
    message = 'Operation completed.',
    refresh = true,
  ): Promise<void> => {
    if (refresh) setBusy(true)
    try {
      const response = await operation()
      if (!response.ok && rawDraft && response.fields?.length) showFieldErrors(response.fields, rawDraft)
      else if (response.ok && refresh) setFieldErrors([])
      const testFailed = response.ok && typeof response.value === 'object' && response.value !== null
        && 'result' in response.value && response.value.result === 'failed'
      setResult(response.ok ? testFailed ? 'Draft test failed; check saved media and configuration.' : message : consoleFailureText(response))
      if (response.ok && refresh) { acceptRefresh.current = true; onChanged() }
      // A stale publish/load reads the newer saved state again; unsaved edits stay in the editor.
      else if (!response.ok && isStaleConfigFailure(response.error)) onChanged()
    } catch {
      setResult('Console operation failed.')
    } finally {
      if (refresh) setBusy(false)
    }
  }

  const draftConflict = (): void => {
    setConflict(true)
    setResult('Not saved: the draft was changed in another Console. Your edits are kept; load the latest draft before saving again.')
    onChanged()
  }
  const saveAndCheck = async (apply = false): Promise<void> => {
    if (!bridge || !rawDraft || !payload || busy) return
    if (panel.current && focusInvalidField(panel.current)) { setResult('Correct the highlighted field before saving.'); return }
    const savedBefore = safeDraftFromConfig(payload.draft)
    const snapshot = projectAvatarDraft(rawDraft)
    const fingerprint = draftFingerprint(safeDraftFromConfig(snapshot))
    const abort = new AbortController()
    saveCheckController.current = abort
    const current = (): boolean => !abort.signal.aborted
      && fingerprint === draftFingerprint(safeDraftFromConfig(latestSceneDraft.current!))
    setBusy(true); setSavePhase('saving'); setMediaTestFailed(true)
    setResult('Saving changes…')
    let savedFingerprint: string | null = null
    try {
      const response = await bridge.saveDraft(snapshot, payload.draftRevision)
      if (!response.ok) {
        if (response.error === 'console_config_draft_conflict') { draftConflict(); return }
        if (current()) showFieldErrors(response.fields, snapshot)
        setResult(`Cannot save (${response.error}): ${response.fields?.map(f => `${f.path}: ${f.message}`).join('; ') || response.reason}. Your edits are retained.`)
        return
      }
      setFieldErrors([])
      savedFingerprint = draftFingerprint(safeDraftFromConfig(response.value.draft))
      if (!current()) { setResult('Draft saved. Newer edits or an aborted check remain unchecked; Save again.'); return }
      setSavePhase('checking'); setResult('Saved. Checking configuration and media…')
      for (const asset of snapshot.visualAssets) {
        const probe = await probeDraftVisualAsset(asset, { signal: abort.signal })
        if (!current()) { setResult('Newer edits remain unchecked; Save again.'); return }
        if (probe.width !== asset.width || probe.height !== asset.height
          || asset.kind === 'video' && (!('durationMs' in probe)
            || Math.abs(probe.durationMs - (asset.durationMs ?? 0)) > Math.max(1000, (asset.durationMs ?? 0) * 0.02))) {
          throw new Error('visual_asset_probe_mismatch')
        }
      }
      const checked = await bridge.testDraft()
      if (!current()) { setResult('Newer edits or an aborted check remain unchecked; Save again.'); return }
      if (!checked.ok || checked.value.result !== 'mock_passed') {
        if (!checked.ok) showFieldErrors(checked.fields, snapshot)
        setResult(`Saved, but checking failed: ${checked.ok ? checked.value.reason : checked.reason}. Check the media and configuration, then Save again.`)
        return
      }
      setMediaTestFailed(false)
      if (apply) {
        const fresh = await bridge.getConfig()
        if (!current()) { setResult('Newer edits remain unapplied; Save & apply again.'); return }
        if (!fresh.ok || draftFingerprint(safeDraftFromConfig(fresh.value.draft)) !== savedFingerprint) {
          setResult('Saved, but the draft changed during checking. Review and apply again.'); return
        }
        const decision = saveApplyDecision(savedBefore, fresh.value)
        if (decision === 'models_pending') {
          setResult('Saved and checked. AI model changes need review in Publish all changes before they can go live.')
          return
        }
        if (decision === 'other_pending') {
          const scope = workspaceChanges(safeDraftFromConfig(fresh.value.active), safeDraftFromConfig(fresh.value.draft))
          setResult(`Saved and checked, but not applied: other saved changes are also waiting to publish (${scope.join(', ') || 'saved configuration'}). Use Publish all changes to review the entire saved draft before it goes live.`)
          return
        }
        if (decision === 'publish') {
          setResult('Applying checked changes…')
          const applied = await bridge.publish(confirmationFromDiff(fresh.value.publishDiff))
          if (!applied.ok) { showFieldErrors(applied.fields, snapshot); setResult(`Saved, but could not apply (${applied.error}): ${applied.reason}. Your edits are retained.`); return }
          setPreviewRevision(value => value + 1)
        }
        setResult(current() ? 'Saved and applied. Ready for the next conversation.' : 'Saved changes applied. Newer edits remain unapplied.')
        return
      }
      setResult(response.value.publishDiff.changed.length
        ? 'Saved and checked. Ready to publish.'
        : 'Saved and checked. Already up to date. No changes to publish.')
    } catch {
      setResult(abort.signal.aborted ? 'Check aborted. Saved changes are retained; Save again to check.'
        : 'Save / check failed. Your edits are retained. Check media decoding and the Console connection, then Save again.')
    } finally {
      if (savedFingerprint !== null) {
        savedDraftRefresh.current = { submittedFingerprint: fingerprint, savedFingerprint }
        onChanged()
      }
      if (saveCheckController.current === abort) {
        saveCheckController.current = null; setSavePhase('idle'); setBusy(false)
      }
    }
  }
  useEffect(() => () => { ++sceneTestGeneration.current; saveCheckController.current?.abort() }, [])

  const saveUnavailableReason = payload?.draft.avatarCatalog && !payload.draft.avatarCatalog.avatars.some(a => a.id === editingId)
    ? 'Save all changes to create this avatar, then save individual steps.' : ''
  const testUnavailableReason = saveUnavailableReason || (payload?.active.avatarCatalog && editingId !== payload.active.avatarCatalog.activeAvatarId
    ? 'Load this avatar before testing its scenes. You can still edit and save its draft.' : '')
  const isSceneSaved = (sceneId: string, stepId?: string): boolean => {
    if (!rawDraft || !payload || saveUnavailableReason) return false
    const saved = safeDraftFromConfig(payload.draft)
    return isSceneDraftSaved(saved, rawDraft, editingId, sceneId, stepId)
  }
  const saveScene = async (sceneId: string, stepId?: string, test?: import('../../shared/scene-test-scope').SceneTestScope | 'scene'): Promise<void> => {
    if (!bridge || !payload || !rawDraft || busy) return
    const generation = ++sceneTestGeneration.current
    const baseRevision = payload.draftRevision
    setBusy(true)
    setResult(`Saving ${stepId ? 'step' : 'scene'}${test ? ' for playback' : ''}…`)
    try {
      const next = buildSceneDraftSave(safeDraftFromConfig(payload.draft), rawDraft, editingId, sceneId, stepId)
      const saved = await bridge.saveDraft(next, baseRevision)
      if (!saved.ok) {
        if (saved.error === 'console_config_draft_conflict') { draftConflict(); return }
        showFieldErrors(saved.fields, next)
        setResult(`Cannot save: ${saved.fields?.map(f => `${f.path}: ${f.message}`).join('; ') || saved.reason}`)
        return
      }
      setFieldErrors([])
      retainLocalDraft.current = true
      onChanged()
      if (generation !== sceneTestGeneration.current) return
      const label = stepId ? 'Step' : 'Scene'
      setResult(`${label} saved to draft. Nothing published; other unfinished edits remain in the editor.`)
      if (test) {
        const response = await bridge.runScene(sceneId, test === 'scene' ? undefined : test, 'draft')
        if (generation !== sceneTestGeneration.current) return
        setResult(!response.ok ? `Test unavailable: ${response.reason}` : response.value.status === 'skipped'
          ? `Test did not start: ${response.value.skipReason}. Check that the scene and its actions are enabled and complete.`
          : `${label} draft test started on the Mirror. Use Stop test to end playback.`)
      }
    } catch { setResult('Could not save or test this draft. Check the Console connection and try again.') }
    finally { setBusy(false) }
  }
  const stopSceneTests = (message: string): void => {
    ++sceneTestGeneration.current
    saveCheckController.current?.abort()
    if (bridge) void runResponse(() => bridge.stopScenes(), message, false)
  }
  // The control bar stops the Mirror; this workspace drops its pending scene tests and checks.
  const handledStop = useRef(stopSignal)
  useEffect(() => {
    if (stopSignal === handledStop.current) return
    handledStop.current = stopSignal
    ++sceneTestGeneration.current
    saveCheckController.current?.abort()
    setResult('')
  }, [stopSignal])

  return (
    <FieldErrorsContext.Provider value={{ errors: fieldErrors, focus: fieldErrors[0] ?? null }}>
    <section ref={panel} className="console__panel console__scenes" aria-labelledby="console-scenes" onChangeCapture={() => setFieldErrors([])}>
      <h2 id="console-scenes" className="console__sr-only">{LIBRARY_SECTIONS.includes(section as typeof LIBRARY_SECTIONS[number]) ? 'Shared library' : 'Avatars'}</h2>

      {state.status === 'failure' ? <div className="console__fault"><ReasonDetail code={state.reason} /><button disabled={!bridgeAvailable} onClick={onChanged}>Retry loading saved configuration</button></div> : null}
      <p className="console__sr-only" aria-live="polite">{operatorMessageText(result)}</p>

      {conflict ? <div className="console__fault" role="alert">{DRAFT_CONFLICT_MESSAGE}
        {confirmDiscard ? <><span>Loading the latest draft replaces your unsaved edits with the latest saved draft.</span><button onClick={() => {
          if (payload) setRawDraft(safeDraftFromConfig(payload.draft)); setConflict(false); setConfirmDiscard(false)
          setResult('Loaded the latest saved draft.'); onChanged()
        }}>Discard my edits and load latest</button><button onClick={() => setConfirmDiscard(false)}>Keep editing</button></>
          : <button onClick={() => setConfirmDiscard(true)}>Load the latest draft…</button>}
      </div> : null}
      <div className={`profile-workspace${section === 'Media' ? ' profile-workspace--media' : ''}`}>
      <div className="profile-workspace__editor">
      {rawDraft?.avatarCatalog && editingAvatar && <header className="avatar-header" aria-label="Current avatar being edited">
        <HelpField className="avatar-header__picker" help={FIELD_HELP.editingAvatar}>Editing avatar<select aria-label="Editing avatar" disabled={busy || memoryEditing} value={editingId} onChange={e => setEditingAvatarId(e.currentTarget.value)}>
          {rawDraft.avatarCatalog.avatars.map(a => <option key={a.id} value={a.id}>{a.name || 'Unnamed avatar'}{rawDraft.avatarCatalog!.avatars.filter(b => b.name === a.name).length > 1 ? ` · ${a.id.slice(-8)}` : ''}{a.id === activeAvatar?.id ? ' · on Mirror' : ''}</option>)}
        </select></HelpField>
        {editingId === activeAvatar?.id
          ? <span className="console__status console__status--success avatar-header__on-mirror">On Mirror <InfoTip label="On Mirror" placement="below"
            help={applyOnSave ? 'Visitors see this avatar now. Save & apply all changes publishes your edits for the next conversation.' : 'Visitors see this avatar now. Edits reach the Mirror after you publish them.'} /></span>
          : <HelpButton placement="below" helpId="avatar-activation-reason" disabled={disabled || !!activationReason}
            help={activationReason || `Puts this avatar’s published settings on the Mirror instead of ${activeAvatar?.name ?? 'the current avatar'}. Editing alone does not switch the Mirror.`}
            onClick={() => { setPreviewRevision(v => v + 1); if (bridge) void runResponse(() => bridge.loadAvatar(editingId), 'Avatar loaded. The next wake starts a fresh conversation.') }}>Use on Mirror</HelpButton>}
        {editingId !== activeAvatar?.id && activeAvatar && <span className="avatar-header__live">On Mirror: {activeAvatar.name || 'Unnamed avatar'}</span>}
        <div className="avatar-header__actions">
          <HelpButton placement="below" disabled={disabled || rawDraft.avatarCatalog.avatars.length >= 32}
            help="Creates an avatar with neutral defaults. Configure, save and publish it before using it on the Mirror." onClick={() => {
          const next = newAvatar(crypto.randomUUID())
          setRawDraft({ ...rawDraft, avatarCatalog: { ...rawDraft.avatarCatalog!, avatars: [...rawDraft.avatarCatalog!.avatars, next] } }); setEditingAvatarId(next.id)
          setNameFocusId(next.id); setSection('Persona'); setResult('New avatar created with neutral defaults. Configure its persona, appearance, voice and spells.')
        }}>New avatar</HelpButton>
          <HelpButton placement="below" disabled={disabled || rawDraft.avatarCatalog.avatars.length >= 32}
            help="Copies this avatar with its scenes and links to shared media. Media locked to this avatar is not copied." onClick={() => {
          const next = { ...structuredClone(editingAvatar), id: crypto.randomUUID(), name: `${editingAvatar.name.slice(0, 70)} copy` }
          next.scenes = next.scenes.filter(s => s.stages.every(st => st.actionIds.every(id => {
            const action = rawDraft.sceneActions.find(a => a.id === id)
            return !!action && canUseAvatarAction(rawDraft.avatarCatalog, next.id, action)
          })))
          next.spells = next.spells.filter(s => next.scenes.some(scene => scene.id === s.sceneId))
          if (next.presentation.backgroundId && !canUseAvatarResource(rawDraft.avatarCatalog!, next.id, 'visual', next.presentation.backgroundId)) next.presentation.backgroundId = ''
          if (next.presentation.ambienceId && !canUseAvatarResource(rawDraft.avatarCatalog!, next.id, 'music', next.presentation.ambienceId)) next.presentation.ambienceId = ''
          for (const key of ['entranceVideoId', 'exitVideoId'] as const) {
            const resourceId = next.presentation[key]
            if (resourceId && !canUseAvatarResource(rawDraft.avatarCatalog!, next.id, 'visual', resourceId)) next.presentation[key] = ''
          }
          if (next.mediaSkill) next.mediaSkill.resources = next.mediaSkill.resources.filter(resource =>
            canUseAvatarResource(rawDraft.avatarCatalog!, next.id, resource.kind === 'music' ? 'music' : 'visual', resource.assetId))
          setRawDraft({ ...rawDraft, avatarCatalog: { ...rawDraft.avatarCatalog!, avatars: [...rawDraft.avatarCatalog!.avatars, next] } }); setEditingAvatarId(next.id)
          setNameFocusId(next.id); setSection('Persona'); setResult('Avatar duplicated. Shared links retained; owner-locked scenes/media were not copied.')
        }}>Duplicate</HelpButton>
          <HelpButton placement="below" className="console__danger" helpId="avatar-delete-reason" disabled={disabled || !!deleteReason}
            help={deleteReason || 'Deletes this avatar after a confirmation. Shared rigs and media are kept.'}
            onClick={() => { setDeleteError(''); setDeletingAvatarId(editingId) }}>Delete avatar</HelpButton>
          {payload && <PromptInspector draft={rawDraft} published={payload.active} avatarId={editingId} />}
        </div>
      </header>}
      <nav className="console__subnav profile-sections" aria-label="Avatar settings">
        {AVATAR_SECTIONS.map(label => <button key={label} type="button" disabled={memoryEditing && section !== label || isWebConsole() && label === 'Memories'} title={isWebConsole() && label === 'Memories' ? 'Private memories are managed in Console on the Mac.' : undefined} aria-pressed={section === label} onClick={() => setSection(label)}>{label}</button>)}
        {rawDraft?.avatarCatalog && editingAvatar && <>
          <span className="profile-sections__divider" aria-hidden="true">Shared</span>
          {LIBRARY_SECTIONS.map(label => <button key={label} type="button" className="profile-sections__library" disabled={memoryEditing} aria-pressed={section === label} onClick={() => setSection(label)}>{label}</button>)}
        </>}
      </nav>
      <h3 className="console__sr-only">{section}</h3>
      {LIBRARY_SECTIONS.includes(section as typeof LIBRARY_SECTIONS[number])
        ? <p className="profile-save-note">Shared resource · changes can affect every avatar that uses it.</p>
        : section === 'Memories' ? <p className="profile-save-note">Memory changes save immediately.</p>
          : section === 'Media' ? <p className="profile-save-note">Folder links save immediately. Playback settings apply after Save &amp; apply.</p> : null}

      {visible && voiceOnly && editingAvatar ? <VoiceStudio key={`${editingId}-${previewRevision}`} avatar={editingAvatar} model={editingModel} bridge={bridge} disabled={disabled} onChange={updateAvatar} /> : null}
      {visible && section === 'Media' && editingAvatar && <MediaFoldersPanel key={`folders-${editingId}`} bridge={bridge} avatarId={editingId} avatarName={editingAvatar.name} legacyCount={editingAvatar.mediaSkill?.resources.length} onSharedSettings={onSharedMedia} />}
      {section === 'Memories' && editingAvatar && <MemoryPanel key={`memory-${editingId}`} bridge={bridge} avatarId={editingId} onEditingChange={setMemoryEditing} />}
      {visible && section === 'Media' && editingAvatar && draft ? <MediaSkillEditor key={editingId} avatar={editingAvatar} draft={draft} disabled={editorDisabled} onChange={updateAvatar} /> : null}
      {visible && section === 'Skills' && editingAvatar ? <SkillsEditor avatar={editingAvatar} disabled={editorDisabled} onChange={updateAvatar} /> : null}
      {visible && section === 'Interactive Studio' && editingAvatar && !imageGenerationEnabled(editingAvatar) && <p role="status">Image generation is off for this Avatar. Enable it in Skills to use Interactive Studio. You can still edit the story below.</p>}
      {visible && section === 'Interactive Studio' && <StudioServiceSummary bridge={bridge} visible={visible} onOpen={() => onPortraitImages?.()} />}
      {visible && section === 'Interactive Studio' && editingAvatar ? <ExperiencesEditor key={editingId} avatar={editingAvatar} disabled={editorDisabled} onChange={updateAvatar}
        onEditGreeting={() => setSection('Persona')} /> : null}
      {editorView === 'rigs' ? <CubismStudio bridge={bridge} visible={visible} /> : null}
      {personaOnly && editingAvatar ? <AvatarCharacterEditor calibrationBridge={bridge} visible={visible} wakeDefaults={payload?.wakeTuningDefaults?.packageId === rawDraft?.wake.packageId ? payload?.wakeTuningDefaults : null} avatar={editingAvatar} focusName={nameFocusId === editingId} onNameFocused={() => setNameFocusId(null)} disabled={editorDisabled} onChange={updateAvatar} /> : null}
      {dialogueOnly && !voiceOnly && avatarView === 'appearance' && editingAvatar && rawDraft?.avatarCatalog ? <fieldset disabled={disabled}><legend>Cubism model</legend>
        <div className="console__action-row"><HelpField fieldPath={`${avatarFieldPath}.modelId`} help={FIELD_HELP.modelBundle}>Model bundle<select disabled={disabled} value={editingAvatar.modelId} onChange={e => {
          const modelId = e.currentTarget.value
          const model = availableModels.find(item => item.id === modelId)
          const catalog = rawDraft.avatarCatalog!
          if (model && !catalog.models.some(item => item.id === model.id) && catalog.models.length >= 32) { setResult('Avatar catalog is full (32 models).'); return }
          updateCatalog({ ...catalog, models: model && !catalog.models.some(item => item.id === model.id) ? [...catalog.models, model] : catalog.models,
            avatars: catalog.avatars.map(avatar => avatar.id === editingAvatar.id ? { ...avatar, modelId } : avatar) })
        }}>
          <option value="builtin-ren">Built-in Ren</option>{availableModels.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
        </select></HelpField><button type="button" disabled={disabled || rawDraft.avatarCatalog.models.length >= 32 || isWebConsole()} title={isWebConsole() ? 'Import files in Console on the Mac.' : undefined} onClick={() => {
          if (!bridge) return
          setBusy(true)
          void bridge.importAvatarModel().then(response => {
            if (!response.ok) { setResult(`Model import failed: ${response.fields?.[0]?.message ?? response.reason}`); return }
            const model = response.value
            if (!model) { setResult('Model import cancelled.'); return }
            updateCatalog({ ...rawDraft.avatarCatalog!, models: [...rawDraft.avatarCatalog!.models, model],
              avatars: rawDraft.avatarCatalog!.avatars.map(a => a.id === editingId ? { ...a, modelId: model.id } : a) })
            setResult('Cubism bundle imported. Open Appearance to preview, then Save / Test / Publish.')
          }).catch(() => setResult('Model import failed.')).finally(() => setBusy(false))
        }}>Browse & import Cubism…</button></div>
        <details><summary>Bundle requirements</summary><p>Select a model3.json beside its assets. Requires EyeBlink/LipSync, expressions, physics and Dormant / Waking / Listening / Thinking / Speaking / Scene / Suspending motion groups. Files are copied locally; originals stay unchanged.</p></details>
        <p className="console__muted">Import adds a shared library rig and assigns it to this avatar’s draft. Save and publish to apply.</p>
      </fieldset> : null}
      {visible && section === 'Appearance' ? <details key={`rig-${editingId}`}><summary>Advanced rig preview · local only</summary><CubismStudio key={editingAvatar?.modelId} bridge={bridge} visible={visible} assignedModel={editingModel ?? null} /></details> : null}

      {personaOnly && draft ? <fieldset disabled={disabled} className="avatar-spoken-lines"><legend>Spoken lines <InfoTip label="Spoken lines" help="Leave the greeting empty for silent wake. The sleep farewell must contain text; the mirror waits for its playback to end before sleeping. Scene and dialogue edits share the same draft." /></legend><div className="console__form-grid">
        <HelpField fieldPath={`${avatarFieldPath}.presentation.wakeGreeting`} help={FIELD_HELP.wakeGreeting}>Wake greeting<textarea maxLength={500} value={draft.presentation?.wakeGreeting ?? DEFAULT_PRESENTATION.wakeGreeting} onChange={e => setDraft({ ...draft, presentation: { ...DEFAULT_PRESENTATION, ...draft.presentation, wakeGreeting: e.currentTarget.value } })} /></HelpField>
        <HelpField fieldPath={`${avatarFieldPath}.presentation.sleepFarewell`} error={!((draft.presentation?.sleepFarewell ?? DEFAULT_PRESENTATION.sleepFarewell) ?? '').trim() ? 'Enter a sleep farewell.' : undefined} help={FIELD_HELP.sleepFarewell}>Sleep farewell (verbatim)<textarea maxLength={500} value={draft.presentation?.sleepFarewell ?? DEFAULT_PRESENTATION.sleepFarewell} onChange={e => setDraft({ ...draft, presentation: { ...DEFAULT_PRESENTATION, ...draft.presentation, sleepFarewell: e.currentTarget.value } })} /></HelpField>
      </div></fieldset> : null}
      {(!dialogueOnly || section === 'Media') && importFailures.length ? <div className="media-import-results" role="alert"><strong>Some files were not imported</strong><ul>{importFailures.map((f, i) => <li key={i}>{f.name}: {f.reason}</li>)}</ul></div> : null}
      {visible && !dialogueOnly && draft && bridge && editorView === 'media' ? <MediaLibrary draft={draft} bridge={bridge} disabled={disabled} avatarId={editingId} onCatalogChange={updateCatalog} onImport={() => void importMedia({ kind: 'all', multiple: true })} /> : null}
      {!dialogueOnly && resourceDraft && payload && editorView === 'scenes' ? <SceneComposer key={editingId} avatarId={editingAvatar?.id} draft={resourceDraft} active={editingId === payload.active.avatarCatalog?.activeAvatarId ? payload.active : { ...payload.active, scenes: [] }} disabled={disabled} onChange={mergeResourceDraft}
        onSave={(id, stepId) => void saveScene(id, stepId)} isSaved={isSceneSaved}
        onTest={(id, scope) => void saveScene(id, scope?.stageId, scope ?? 'scene')}
        onStop={() => stopSceneTests('Test stopped.')}
        saveUnavailableReason={saveUnavailableReason} testUnavailableReason={testUnavailableReason} result={result}
        onImport={(kind, actionId) => void importMedia({ kind, multiple: false }, actionId)}
        onRun={(id, scope) => bridge && void runResponse(() => bridge.runScene(id, scope), 'Published playback requested.', false)} /> : null}
      {visible && resourceDraft && section === 'Appearance' ? <PresentationEditor key={editingId} bridge={bridge} avatarId={editingId} draft={resourceDraft} model={editingModel ? { id: editingModel.id, manifestFileName: editingModel.manifestFileName } : undefined} disabled={disabled} onChange={mergeResourceDraft} onEditSpokenLines={() => setSection('Persona')} /> : null}
      {!dialogueOnly && draft && editorView === 'library' ? <fieldset disabled={disabled}><legend>Reusable actions</legend>
        <p className="console__muted">Actions are created inside steps. Editing a shared action affects every linked step.</p>
        {draft.sceneActions.map(action => <details key={action.id}><summary>{action.name} · {action.kind}</summary>
          <p>Used by: {draft.avatarCatalog?.avatars.filter(a => a.scenes.some(s => s.stages.some(st => st.actionIds.includes(action.id)))).map(a => `${a.name} · ${a.id.slice(-8)}`).join(', ') || 'No avatars yet'}</p>
          <ResourceAccess catalog={draft.avatarCatalog} avatarId={editingId} kind="action" resourceId={action.id} disabled={disabled} onChange={updateCatalog} />
          <fieldset disabled={!canUseAvatarAction(draft.avatarCatalog, editingId, action)}>
          <SceneActionFields action={action} draft={resourceDraft ?? draft} onChange={next => replaceAction(action.id, next)} onImport={kind => void importMedia({ kind, multiple: false }, action.id)} />
          <button type="button" disabled={(draft.avatarCatalog?.avatars.flatMap(a => a.scenes) ?? draft.scenes).some(s => s.stages.some(st => st.actionIds.includes(action.id))) || !!draft.avatarCatalog?.locks.some(l => l.kind === 'action' && l.resourceId === action.id)}
            onClick={() => setDraft({ ...draft, sceneActions: draft.sceneActions.filter(a => a.id !== action.id) })}>Delete unused action</button>
          </fieldset>
        </details>)}
      </fieldset> : null}
      <div className="console__action-row console__publish-bar" hidden={section === 'Memories'}>
        <div className="profile-publish-status"><span>Published v{payload?.active.configVersion ?? '—'} · {dirty ? 'Unsaved changes' : payload?.publishDiff.changed.length ? 'Awaiting publish' : 'Up to date'}</span>
        {section === 'Spells & scenes' && <span className="console__status console__status--mock">Lighting / Fog: {draft?.adapters.lighting === 'physical' || draft?.adapters.fog === 'physical' ? 'Physical not connected' : 'Mock'}</span>}
        <details className="profile-scope-details"><summary>Change scope · {dirty ? unsavedChanges.length : changes.length} areas</summary><p className="profile-change-scope">{dirty ? `Unsaved: ${unsavedChanges.join(', ') || 'Configuration'}` : `Publish scope: ${changes.join(', ') || 'No changes'}`}</p></details></div>
        <div className="profile-publish-actions">
        <HelpButton aria-label={applyOnSave ? 'Save & apply all changes' : 'Save all changes'} help={invalidPresentation ? 'Fix the presentation timing and fields in Appearance before saving or publishing.' : applyOnSave ? 'Save, check and publish all workspace edits in one action. Applies to the next conversation; does not switch avatars. If other saved changes are also waiting, it stops after checking so you can review the entire draft in Publish all changes. Expand Change scope to see affected settings.' : 'Save all workspace edits, then automatically check configuration and media. Successful checks enable Publish when there are new changes; saving does not publish or switch avatars.'} disabled={disabled} onClick={() => void saveAndCheck(applyOnSave)}>{savePhase === 'saving' ? 'Saving…' : savePhase === 'checking' ? 'Checking…' : applyOnSave ? 'Save & apply all changes' : 'Save all changes'}</HelpButton>
        {savePhase !== 'idle' && <button type="button" onClick={() => { saveCheckController.current?.abort(); setResult('Check stopped. Waiting for the pending save / check to finish safely…') }}>Stop check</button>}
        {(!applyOnSave || !dirty && !!payload?.publishDiff.changed.length) && <HelpButton help={invalidPresentation ? 'Fix the presentation timing and fields in Appearance before publishing.' : dirty ? 'Save and check changes before publishing.' : payload && !payload.publishDiff.changed.length ? 'Already up to date. No changes to publish.' : mediaTestFailed || payload?.draftTest?.result !== 'mock_passed' ? 'Check saved changes successfully before publishing.' : 'Review every affected avatar and shared setting before publishing.'} disabled={disabled || invalidPresentation || dirty || mediaTestFailed || payload?.draftTest?.result !== 'mock_passed' || payload === null || !payload.publishDiff.changed.length} onClick={() => setPublishReview(true)}>Publish all changes</HelpButton>}
        </div>
        {publishReview && <div className="profile-publish-confirmation" role="group" aria-label="Confirm publication"><strong>Publish this entire saved draft?</strong><p>{changes.join(', ') || 'Saved configuration'}. Changes apply to the next conversation. This does not switch the selected avatar.</p>
          <button disabled={disabled || invalidPresentation || dirty || payload?.draftTest?.result !== 'mock_passed'} onClick={() => { setPublishReview(false); setPreviewRevision(v => v + 1); if (bridge && payload && !invalidPresentation) void runResponse(() => bridge.publish(confirmationFromDiff(payload.publishDiff)), 'Draft published.') }}>Confirm publish</button>
          <button onClick={() => setPublishReview(false)}>Keep editing</button>
        </div>}
        {hasModelChanges && <p className="console__notice">AI model changes are included. Save, then review Publish all changes before applying.</p>}
        {!(section === 'Media' && result === 'Edits stay in draft until you publish.') && <div className="console__scene-result"><OperatorMessage text={section === 'Appearance' && result === 'Edits stay in draft until you publish.' ? 'Save & apply all changes to use this presentation on the mirror.' : result} /></div>}
      </div>
      </div></div>
      {deletingAvatar && <DeleteAvatarDialog key={deletingAvatar.id} name={deletingAvatar.name || 'Unnamed avatar'}
        lockCount={rawDraft?.avatarCatalog?.locks.filter(lock => lock.avatarId === deletingAvatar.id).length ?? 0}
        error={deleteError}
        disabled={disabled || !!avatarDeletionReason(rawDraft?.avatarCatalog, deletingAvatar.id, activeAvatar?.id ?? '')}
        onCancel={() => setDeletingAvatarId(null)} onConfirm={() => {
          if (!rawDraft || !payload || disabled || avatarDeletionReason(rawDraft.avatarCatalog, deletingAvatar.id, activeAvatar?.id ?? '')) return
          const target = deletingAvatar.id
          const persisted = [payload.active, payload.draft].some(config => config.avatarCatalog?.avatars.some(avatar => avatar.id === target))
          setBusy(true); setDeleteError('')
          void (async () => {
            try {
              if (persisted) {
                if (!bridge?.deleteAvatar) throw new Error('Avatar deletion is unavailable. Restart the Console and try again.')
                const response = await bridge.deleteAvatar(target)
                if (!response.ok) throw new Error(response.fields?.[0]?.message ?? response.reason)
              }
              setRawDraft(current => current ? removeAvatarFromDraft(current, target, activeAvatar?.id ?? '') : current)
              setEditingAvatarId(rawDraft.avatarCatalog!.activeAvatarId)
              setPreviewRevision(value => value + 1)
              setDeletingAvatarId(null); setMediaTestFailed(true); setPublishReview(false); setSection('Persona')
              setResult('Avatar deleted. Shared models and media are kept. Other unfinished edits remain in the editor.')
              if (persisted) { retainLocalDraft.current = true; onChanged() }
            } catch (error) {
              setDeleteError(`Could not delete avatar: ${error instanceof Error ? error.message : 'Check the Console connection and try again.'}`)
            } finally { setBusy(false) }
          })()
        }} />}
    </section>
    </FieldErrorsContext.Provider>
  )
}

export function ModelsPanel({
  state,
  bridge,
  bridgeAvailable,
  onChanged,
  onEditingChange,
}: ModelsPanelProps): React.JSX.Element {
  const payload = state.status === 'success' ? state.value : null
  const savedDraft = (value: ConsoleModelsPayload): ConsoleModelDraftInput => {
    const find = (role: string): string => value.cards.find((candidate) => candidate.role === role)?.draft.modelId ?? ''
    return { realtimeDialogue: find('realtimeDialogue'), inputTranscription: find('inputTranscription'), memoryExtractor: find('memoryExtractor') }
  }
  // The saved model draft these inputs started from; a later read never replaces unsaved input.
  const [base, setBase] = useState<ConsoleModelDraftInput | null>(payload === null ? null : savedDraft(payload))
  const [draft, setDraft] = useState<ConsoleModelDraftInput>(base ?? {
    realtimeDialogue: '',
    inputTranscription: '',
    memoryExtractor: '',
  })
  const latest = useRef({ base, draft })
  latest.current = { base, draft }
  const acceptRefresh = useRef(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState('')
  const dirty = base !== null && JSON.stringify(draft) !== JSON.stringify(base)
  useEffect(() => onEditingChange?.(dirty || busy), [dirty, busy, onEditingChange])

  useEffect(() => {
    if (payload === null) return
    const { base: loaded, draft: local } = latest.current
    if (!acceptsEditorRefresh(loaded, local, acceptRefresh.current)) return
    acceptRefresh.current = false
    const next = savedDraft(payload)
    setBase(next); setDraft(next)
  }, [payload?.cards])

  const run = async (action: () => Promise<ConsoleResponse<unknown>>, done: string, saving = false): Promise<void> => {
    setBusy(true)
    try {
      const response = await action()
      const value = response.ok ? response.value as { readonly result?: unknown; readonly reason?: unknown } | null : null
      if (response.ok && saving) acceptRefresh.current = true
      setResult(!response.ok ? `Not completed (${consoleFailureText(response)}).${saving ? ' Your input is kept; correct it and save again.' : ''}`
        : value?.result === 'failed' ? `Not completed (${String(value.reason)}).` : done)
    } catch {
      setResult(`Not completed: the Console could not reach the app.${saving ? ' Your input is kept.' : ''}`)
    } finally {
      setBusy(false)
      onChanged()
    }
  }

  const cards = payload?.cards ?? []
  const cardFor = (role: string) => cards.find((card) => card.role === role)
  const slotText = (role: string, section: 'draft' | 'publishedActive' | 'runtimeLoaded' | 'previous'): string => {
    const card = cardFor(role)
    return card === undefined ? '—' : card[section].modelId
  }

  return (
    <section className="console__panel" aria-labelledby="console-models">
      <div className="console__panel-heading">
        <div>
          <h2 id="console-models">Models</h2>
        </div>
        <span className="console__status console__status--mock">Mock / simulator</span>
      </div>

      {state.status === 'loading' ? <p className="console__request-state">Loading Models…</p> : null}
      {state.status === 'failure' ? (
        <div className="console__fault"><ReasonDetail code={state.reason} /></div>
      ) : null}

      <p className="console__muted">Model settings join the shared saved draft. Review and publish the draft to use them in the next conversation.</p>
      <div className="console__model-draft-form">
        <HelpField help={FIELD_HELP.dialogueModel}>
          <span>Conversation</span>
          <input type="text" value={draft.realtimeDialogue} disabled={!bridgeAvailable || bridge === null || busy} onChange={(event) => setDraft((current) => ({ ...current, realtimeDialogue: event.currentTarget.value }))} />
        </HelpField>
        <HelpField help={FIELD_HELP.transcriptionModel}>
          <span>Transcription</span>
          <input type="text" value={draft.inputTranscription} disabled={!bridgeAvailable || bridge === null || busy} onChange={(event) => setDraft((current) => ({ ...current, inputTranscription: event.currentTarget.value }))} />
        </HelpField>
        <HelpField help={FIELD_HELP.extractionModel}>
          <span>Memory extraction</span>
          <input type="text" value={draft.memoryExtractor} disabled={!bridgeAvailable || bridge === null || busy} onChange={(event) => setDraft((current) => ({ ...current, memoryExtractor: event.currentTarget.value }))} />
        </HelpField>
        <button
          type="button"
          disabled={!bridgeAvailable || bridge === null || busy}
          onClick={() => bridge && void run(() => bridge.saveModelDraft({
            realtimeDialogue: draft.realtimeDialogue,
            inputTranscription: draft.inputTranscription,
            memoryExtractor: draft.memoryExtractor,
          }), 'Model draft saved. Review and publish the draft to use it in the next conversation.', true)}
        >Save Model Draft</button>
      </div>
      <p className="console__result" role="status">{result}{dirty ? `${result ? ' · ' : ''}Unsaved model edits — save them first.` : ''}</p>

      <details className="console__technical"><summary>Model diagnostics</summary>
      <div className="console__model-cards">
        {CONSOLE_UI_CONTRACT.models.roles.map((role, index) => {
          const label = CONSOLE_UI_CONTRACT.models.cardLabels[index]
          const card = cardFor(role)
          const pending = card?.pending ?? (role === 'memoryExtractor' ? 'next_job' : 'next_session')
          return (
            <article className="console__model-card" key={role}>
              <h3>{label}</h3>
              <dl className="console__summary-fields">
                <MetadataEntry name="Draft" value={slotText(role, 'draft')} />
                <MetadataEntry name="Published Active" value={slotText(role, 'publishedActive')} />
                <MetadataEntry name="Runtime loaded" value={slotText(role, 'runtimeLoaded')} />
                <MetadataEntry name="Previous" value={slotText(role, 'previous')} />
                <MetadataEntry name="pending" value={pending} />
              </dl>
            </article>
          )
        })}
      </div>

      <div className="console__runtime-evidence">
        <strong>Runtime loaded</strong>
        <span>current: {payload?.runtime.current === null || payload === null ? '—' : 'simulator'}</span>
        <span>old: {payload?.runtime.old === null || payload === null ? '—' : 'simulator'}</span>
        <span>new: {payload?.runtime.new === null || payload === null ? '—' : 'simulator'}</span>
        <span>pending next session / next job</span>
        <button type="button" disabled={!bridgeAvailable || bridge === null || busy} onClick={() => bridge && void run(() => bridge.createNextRuntimeSnapshots(), 'Next mock session/job created.')}>Create next mock session/job</button>
      </div>

      {payload?.latestTest ? (
        <p
          className={payload.latestTest.result === 'mock_passed' ? 'console__success' : 'console__fault'}
          role="status"
        >
          {payload.latestTest.result === 'mock_passed' ? 'Mock passed' : 'Mock failed'} · source=simulator · {payload.latestTest.reason}
        </p>
      ) : (
        <p className="console__muted" role="status">No mock Test Draft result yet.</p>
      )}
      </details>
    </section>
  )
}

export function App(): React.JSX.Element {
  const [operatorLoop, setOperatorLoop] = useState<OperatorLoopSnapshot | null>(null)
  const [loopStarting, setLoopStarting] = useState(false)
  const [loopCancel, setLoopCancel] = useState(0)
  const [mirrorMode, setMirrorMode] = useState<MirrorMode | undefined>(undefined)
  const [studioWakePhrase, setStudioWakePhrase] = useState<string | undefined>(undefined)
  const [magicWakePhrase, setMagicWakePhrase] = useState<string | undefined>(undefined)
  const [activePage, setActivePage] = useState<(typeof PAGES)[number]>('Mirror')
  const [systemPage, setSystemPage] = useState<(typeof SYSTEM_PAGES)[number]>('Devices')
  const [avatarEditing, setAvatarEditing] = useState(false)
  const [configEditing, setConfigEditing] = useState(false)
  const [modelsEditing, setModelsEditing] = useState(false)
  const [navigationMessage, setNavigationMessage] = useState('')
  const navigate = (page: typeof PAGES[number], subpage = systemPage): void => {
    const owner = page === 'Avatars' ? 'Avatars' : page === 'System' && ['Config', 'Models'].includes(subpage) ? subpage : null
    const locked = avatarEditing ? 'Avatars' : configEditing ? 'Config' : modelsEditing ? 'Models' : null
    if (locked && owner && locked !== owner) { setNavigationMessage(`Save the unfinished changes in ${locked} before opening ${owner}. Your edits are retained.`); return }
    setNavigationMessage(''); setActivePage(page); setSystemPage(subpage)
  }
  useEffect(() => {
    if (!avatarEditing && !configEditing && !modelsEditing) return
    const guard = (event: BeforeUnloadEvent): void => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', guard)
    return () => window.removeEventListener('beforeunload', guard)
  }, [avatarEditing, configEditing, modelsEditing])
  const [bridgeAvailable, setBridgeAvailable] = useState(false)
  const [bridgeError, setBridgeError] = useState<ConsoleFailure | null>(null)
  const [overviewState, setOverviewState] = useState<OverviewState>({ status: 'loading' })
  const [eventsState, setEventsState] = useState<EventsState>({
    status: 'loading',
    events: [],
    nextBeforeSequence: null,
  })
  const [selectedPhase, setSelectedPhase] = useState<PhaseTestPhase>('4')
  const [phaseTestsState, setPhaseTestsState] = useState<PhaseTestsViewState>({ status: 'loading' })
  const [lifecycleActionState, setLifecycleActionState] = useState<LifecycleActionState>({ status: 'idle' })
  const [liveLine, setLiveLine] = useState<LiveLine | null>(null)
  const topBar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = topBar.current
    if (!element || typeof ResizeObserver === 'undefined') return
    const update = (): void => document.documentElement.style.setProperty('--console-top-height', `${Math.ceil(element.getBoundingClientRect().height)}px`)
    const observer = new ResizeObserver(update)
    observer.observe(element); update()
    return () => observer.disconnect()
  }, [])
  const [stopSignal, setStopSignal] = useState(0)
  useEffect(() => { const line = lifecycleLine(lifecycleActionState); if (line) setLiveLine(line) }, [lifecycleActionState])
  // START, PLAY LOOP and INTERACTIVE STUDIO change the Mirror while the Console is hidden;
  // a result about the earlier state would then read as the current one.
  useEffect(() => setLiveLine(line => {
    const about = line?.about
    const stale = about !== undefined && (about.loopMode !== undefined && operatorLoop !== null && operatorLoop.mode !== about.loopMode
      || about.mirrorMode !== undefined && mirrorMode !== undefined && mirrorMode !== about.mirrorMode)
    return stale ? null : line
  }), [operatorLoop?.mode, mirrorMode])
  const [simulatorState, setSimulatorState] = useState<SimulatorState>({ status: 'idle' })
  const [configState, setConfigState] = useState<ConfigState>({ status: 'loading' })
  const [modelsState, setModelsState] = useState<ModelsState>({ status: 'loading' })
  const [runtimeStore] = useState(createConsoleRuntimeStore)
  const setAvatarRuntimeState = runtimeStore.set
  const [moduleFilter, setModuleFilter] = useState<EventModuleFilter>('all')
  const [statusFilter, setStatusFilter] = useState<EventStatusFilter>('all')
  const [sourceFilter, setSourceFilter] = useState<EventSourceFilter>('all')
  const bridgeRef = useRef<ConsoleBridge | null>(null)
  const mountedRef = useRef(false)
  const didNotifyReadyRef = useRef(false)
  const didLoadOverviewRef = useRef(false)
  const didLoadConfigRef = useRef(false)
  const overviewRequestIdRef = useRef(0)
  const eventsRequestIdRef = useRef(0)
  const phaseTestsRequestIdRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      bridgeRef.current = null
    }
  }, [])

  const requestOverview = async (bridge: ConsoleBridge): Promise<void> => {
    if (!mountedRef.current) return
    const requestId = ++overviewRequestIdRef.current
    try {
      const overviewResponse = await bridge.getOverview()
      if (!mountedRef.current || requestId !== overviewRequestIdRef.current) return
      const failure = requestFailure(overviewResponse)
      if (failure) {
        setOverviewState({ status: 'failure', ...failure })
        return
      }
      if (overviewResponse.ok) {
        const overview = overviewResponse.value
        setOverviewState({
          status: 'success',
          value: {
            lifecycle: overview.lifecycle,
            appVersion: overview.appVersion,
            buildCommit: overview.buildCommit,
            configVersion: overview.configVersion,
            identityStatus: overview.identityStatus,
            realtimeSessionId: overview.realtimeSessionId,
            sessionGeneration: overview.sessionGeneration,
            uptimeSeconds: overview.uptimeSeconds,
            developerMode: overview.developerMode,
            developerModeSource: overview.developerModeSource,
            modules: overview.modules,
            audioTcc: overview.audioTcc,
            cameraTcc: overview.cameraTcc,
          },
        })
      }
    } catch {
      if (!mountedRef.current || requestId !== overviewRequestIdRef.current) return
      setOverviewState({ status: 'failure', ...BRIDGE_FAILURE })
    }
  }

  const requestEvents = async (
    bridge: ConsoleBridge,
    request: ConsoleEventsQuery,
    append: boolean,
  ): Promise<void> => {
    if (!mountedRef.current) return
    const requestId = eventsRequestIdRef.current + 1
    eventsRequestIdRef.current = requestId
    const query: ConsoleEventsQuery = {
      limit: request.limit ?? EVENT_PAGE_LIMIT,
      ...(request.beforeSequence === undefined ? {} : { beforeSequence: request.beforeSequence }),
      ...(request.module === undefined ? {} : { module: request.module }),
      ...(request.status === undefined ? {} : { status: request.status }),
      ...(request.source === undefined ? {} : { source: request.source }),
    }
    setEventsState((previous) => ({
      status: 'loading',
      events: append ? previous.events : [],
      nextBeforeSequence: append ? previous.nextBeforeSequence : null,
    }))
    try {
      // Load older events reuses nextBeforeSequence and appends metadata without duplicates.
      const eventsResponse = await bridge.getEvents(query)
      if (!mountedRef.current || eventsRequestIdRef.current !== requestId) return
      const failure = requestFailure(eventsResponse)
      if (failure) {
        setEventsState((previous) => ({
          status: 'failure',
          events: append ? previous.events : [],
          nextBeforeSequence: append ? previous.nextBeforeSequence : null,
          ...failure,
        }))
        return
      }
      if (eventsResponse.ok) {
        setEventsState((previous) => ({
          status: 'success',
          events: append
            ? appendUniqueEvents(previous.events, eventsResponse.value.events)
            : eventsResponse.value.events,
          nextBeforeSequence: eventsResponse.value.nextBeforeSequence,
        }))
      }
    } catch {
      if (!mountedRef.current || eventsRequestIdRef.current !== requestId) return
      setEventsState((previous) => ({
        status: 'failure',
        events: append ? previous.events : [],
        nextBeforeSequence: append ? previous.nextBeforeSequence : null,
        ...BRIDGE_FAILURE,
      }))
    }
  }

  const requestPhaseTests = async (bridge: ConsoleBridge, requestedPhase: PhaseTestPhase): Promise<void> => {
    if (!mountedRef.current) return
    const requestId = phaseTestsRequestIdRef.current + 1
    phaseTestsRequestIdRef.current = requestId
    setPhaseTestsState({ status: 'loading' })
    try {
      const response = await bridge.getPhaseTests(requestedPhase)
      const current = phaseTestsRequestIdRef.current
      if (!mountedRef.current || current !== requestId) return
      const failure = requestFailure(response)
      if (failure) {
        setPhaseTestsState({ status: 'failure', ...failure })
        return
      }
      if (response.ok) {
        if (response.value.phase !== requestedPhase) {
          setPhaseTestsState({
            status: 'failure',
            error: 'console_request_invalid',
            reason: 'cause=phase_payload_mismatch',
          })
          return
        }
        setPhaseTestsState({ status: 'success', value: response.value })
      }
    } catch {
      const current = phaseTestsRequestIdRef.current
      if (!mountedRef.current || current !== requestId) return
      setPhaseTestsState({ status: 'failure', ...BRIDGE_FAILURE })
    }
  }

  const requestConfig = async (bridge: ConsoleBridge): Promise<void> => {
    if (!mountedRef.current) return
    setConfigState({ status: 'loading' })
    try {
      const response = await bridge.getConfig()
      if (!mountedRef.current) return
      const failure = requestFailure(response)
      if (failure) {
        setConfigState({ status: 'failure', ...failure })
        return
      }
      if (response.ok) setConfigState({ status: 'success', value: response.value })
    } catch {
      if (mountedRef.current) setConfigState({ status: 'failure', ...BRIDGE_FAILURE })
    }
  }

  const requestModels = async (bridge: ConsoleBridge): Promise<void> => {
    if (!mountedRef.current) return
    setModelsState({ status: 'loading' })
    try {
      const response = await bridge.getModels()
      if (!mountedRef.current) return
      const failure = requestFailure(response)
      if (failure) {
        setModelsState({ status: 'failure', ...failure })
        return
      }
      if (response.ok) setModelsState({ status: 'success', value: response.value })
    } catch {
      if (mountedRef.current) setModelsState({ status: 'failure', ...BRIDGE_FAILURE })
    }
  }

  const refreshConfigAndModels = (): void => {
    const bridge = bridgeRef.current
    if (bridge === null || !bridgeAvailable) return
    void requestConfig(bridge)
    void requestModels(bridge)
  }

  useEffect(() => {
    const bridge = readConsoleBridge()
    if (bridge === null) {
      bridgeRef.current = null
      eventsRequestIdRef.current += 1
      phaseTestsRequestIdRef.current += 1
      setBridgeAvailable(false)
      setBridgeError(BRIDGE_FAILURE)
      setOverviewState({ status: 'failure', ...BRIDGE_FAILURE })
      setEventsState({ status: 'failure', events: [], nextBeforeSequence: null, ...BRIDGE_FAILURE })
      setPhaseTestsState({ status: 'failure', ...BRIDGE_FAILURE })
      setConfigState({ status: 'failure', ...BRIDGE_FAILURE })
      setModelsState({ status: 'failure', ...BRIDGE_FAILURE })
      return
    }

    bridgeRef.current = bridge
    setBridgeAvailable(true)
    setBridgeError(null)

    if (!didNotifyReadyRef.current) {
      didNotifyReadyRef.current = true
      try {
        bridge.notifyReady()
      } catch {
        setBridgeError(BRIDGE_FAILURE)
      }
    }

    if (!didLoadOverviewRef.current) {
      didLoadOverviewRef.current = true
      void requestOverview(bridge)
    }

    const query = buildEventsQuery(moduleFilter, statusFilter, sourceFilter)
    void requestEvents(bridge, query, false)
    // Events filters re-read Events only; Config and Models reload after Console actions.
    if (!didLoadConfigRef.current) {
      didLoadConfigRef.current = true
      void requestConfig(bridge)
      void requestModels(bridge)
    }
  }, [moduleFilter, sourceFilter, statusFilter])

  useEffect(() => {
    const bridge = bridgeRef.current
    if (bridge === null || !bridgeAvailable) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = bridge.onSnapshot(() => {
      if (timer !== undefined) return
      timer = setTimeout(() => { timer = undefined; void requestOverview(bridge) }, 50)
    })
    return () => { unsubscribe(); clearTimeout(timer); overviewRequestIdRef.current += 1 }
  }, [bridgeAvailable])

  useEffect(() => {
    const bridge = bridgeRef.current
    if (bridge === null || !bridgeAvailable) return
    void requestPhaseTests(bridge, selectedPhase)
  }, [bridgeAvailable, selectedPhase])

  useEffect(() => {
    // Wake failures must remain visible on every Console page.
    if (!bridgeAvailable) return
    const bridge = bridgeRef.current
    if (bridge === null) return
    let stopped = false
    let polling = false
    const refresh = async (): Promise<void> => {
      if (document.hidden || polling) return
      polling = true
      try {
        const response = await getAvatarRuntimeWithTimeout(bridge)
        if (stopped || !mountedRef.current) return
        const failure = requestFailure(response)
        if (failure !== null) setAvatarRuntimeState({ status: 'failure', ...failure })
        else if (response.ok) setAvatarRuntimeState({ status: 'success', value: response.value })
      } catch (error) {
        if (!stopped && mountedRef.current) setAvatarRuntimeState({ status: 'failure', ...BRIDGE_FAILURE,
          ...(error instanceof Error && error.message === 'console_runtime_timeout' ? { reason: 'console_runtime_timeout' } : {}) })
      } finally { polling = false }
    }
    void refresh()
    const interval = window.setInterval(() => void refresh(), 500)
    return () => {
      stopped = true
      window.clearInterval(interval)
    }
  }, [bridgeAvailable])

  const developerMode = overviewState.status === 'success' && overviewState.value.developerMode === true

  const runSimulation = (command: SimulatorCommand): void => {
    const bridge = bridgeRef.current
    const developerModeDisabled = !developerMode
    // Developer Mode is disabled until the Main Overview response authorizes the controls.
    if (developerModeDisabled || bridge === null || !bridgeAvailable) {
      setSimulatorState({
        status: 'failure',
        command: command.type,
        ...BRIDGE_FAILURE,
      })
      return
    }

    setSimulatorState({ status: 'loading', command: command.type })
    void (async () => {
      try {
        const result = await bridge.simulate(command)
        if (!mountedRef.current) return
        setSimulatorState({ status: 'success', command: command.type, result })
      } catch {
        if (!mountedRef.current) return
        setSimulatorState({
          status: 'failure',
          command: command.type,
          ...BRIDGE_FAILURE,
        })
      }
    })()
  }

  const runLifecycleAction = (
    action: LifecycleActionName,
    request: (bridge: ConsoleBridge) => Promise<ConsoleResponse<ConsoleLifecycleActionResult>>,
  ): void => {
    const bridge = bridgeRef.current
    if (bridge === null || !bridgeAvailable) {
      setLifecycleActionState({ status: 'failure', action, ...BRIDGE_FAILURE })
      return
    }

    setLifecycleActionState({ status: 'loading', action })
    void (async () => {
      try {
        const response = await request(bridge)
        if (!mountedRef.current) return
        const failure = requestFailure(response)
        if (failure) {
          setLifecycleActionState({ status: 'failure', action, ...failure })
          return
        }
        if (response.ok) {
          setLifecycleActionState({ status: 'success', action, result: response.value })
        }
      } catch {
        if (!mountedRef.current) return
        setLifecycleActionState({ status: 'failure', action, ...BRIDGE_FAILURE })
      }
    })()
  }

  const startConversation = (): void => {
    runLifecycleAction('startConversation', (bridge) => bridge.startConversation())
  }

  const interrupt = (): void => {
    runLifecycleAction('interrupt', (bridge) => bridge.interrupt())
  }

  const disconnect = (): void => {
    runLifecycleAction('disconnect', (bridge) => bridge.disconnect())
  }

  const controlAvatar = async (command: AvatarControlCommand): Promise<boolean> => {
    const bridge = bridgeRef.current
    if (bridge === null || !bridgeAvailable) return false
    if ((!developerMode || isWebConsole()) && command.type !== 'audio_devices' && command.type !== 'refresh_audio_devices' && command.type !== 'stop_avatar_test') return false
    return bridge.controlAvatar(command).then(
      (response) => {
        if (mountedRef.current && response.ok) {
          setAvatarRuntimeState({ status: 'success', value: response.value })
          if (command.type === 'audio_devices') void getAudioDeviceRouter().select(command.preferences)
        }
        else if (mountedRef.current && !response.ok) setAvatarRuntimeState({ status: 'failure', error: response.error, reason: response.reason })
        return response.ok
      },
      () => {
        if (mountedRef.current) setAvatarRuntimeState({ status: 'failure', ...BRIDGE_FAILURE })
        return false
      },
    )
  }

  const showLive = (message: LiveMessage): void => setLiveLine({ tone: message.tone, content: message.text,
    ...(message.mirrorMode ? { about: { mirrorMode: message.mirrorMode } } : {}) })
  /** Stops scenes and scene tests on the Mirror from any page; the avatar workspace drops its pending checks. */
  const stopAll = (): void => {
    const bridge = bridgeRef.current
    setStopSignal(value => value + 1)
    if (bridge === null || !bridgeAvailable) { setLiveLine({ tone: 'failed', content: <ReasonDetail code={`${BRIDGE_FAILURE.error}; ${BRIDGE_FAILURE.reason}`} /> }); return }
    if (operatorLoop?.mode === 'dance') {
      void Promise.all([bridge.stopScenes(), bridge.danceFloor?.({ action: 'stop' })]).then(results => {
        if (results.some(result => !result?.ok)) throw Error('dance_stop_failed')
        if (mountedRef.current) setLiveLine({ tone: 'success', content: 'Dance Floor stopped.' })
      }).catch(() => { if (mountedRef.current) setLiveLine({ tone: 'failed', content: 'Could not stop Dance Floor. Use the physical STOP key.' }) })
      return
    }
    setLiveLine({ tone: 'loading', content: 'Stopping all scenes…' })
    void bridge.stopScenes().then(
      response => { if (mountedRef.current) setLiveLine(response.ok ? { tone: 'success', content: 'All scenes stopped.' } : { tone: 'failed', content: <ReasonDetail code={response.reason} /> }) },
      () => { if (mountedRef.current) setLiveLine({ tone: 'failed', content: <ReasonDetail code={`${BRIDGE_FAILURE.error}; ${BRIDGE_FAILURE.reason}`} /> }) })
  }
  const returnToAvatar = (): void => {
    const bridge = bridgeRef.current
    if (!bridge?.loopVideo) { setLiveLine({ tone: 'failed', content: 'Loop Video is unavailable. Reopen the updated Console.' }); return }
    setLoopCancel(value => value + 1)
    setLiveLine({ tone: 'loading', content: 'Returning to the avatar…' })
    void bridge.loopVideo({ action: 'stop' }).then(
      response => {
        if (!mountedRef.current) return
        if (response.ok) {
          setOperatorLoop(response.value.snapshot)
          setLiveLine({ tone: 'success', content: 'Back to the avatar. Voice, wake listening and camera are on again.', about: { loopMode: 'avatar' } })
        }
        else setLiveLine({ tone: 'failed', content: <ReasonDetail code={response.reason} /> })
      },
      () => { if (mountedRef.current) setLiveLine({ tone: 'failed', content: <ReasonDetail code="operator_loop_request_failed" /> }) })
  }

  const loadOlderEvents = (): void => {
    const bridge = bridgeRef.current
    const beforeSequence = eventsState.nextBeforeSequence
    if (bridge === null || !bridgeAvailable || beforeSequence === null) return
    const query = buildEventsQuery(moduleFilter, statusFilter, sourceFilter, beforeSequence)
    void requestEvents(bridge, query, true)
  }

  return (
    <main className="console">
      <div className="console__top" ref={topBar}>
        <WebConsoleNotice />
        <header className="console__header">
          <h1 className="console__title">Magic Mirror</h1>
          <nav className="console__tabs" aria-label="Console pages">
            {PAGES.map(page => <button key={page} type="button" className={activePage === page ? 'console__tab console__tab--active' : 'console__tab'}
              aria-current={activePage === page ? 'page' : undefined} onClick={() => navigate(page, page === 'System' ? 'Devices' : systemPage)}>{page}</button>)}
          </nav>
          <RuntimeStatusStrip store={runtimeStore} lifecycle={overviewState.status === 'success' ? overviewState.value.lifecycle : undefined}
            operatorLoop={operatorLoop} mirrorMode={mirrorMode}
            phrase={mirrorMode === 'magic' ? magicWakePhrase : mirrorMode === 'studio' ? studioWakePhrase
              : configState.status === 'success' ? configState.value.active.wake.phrase : undefined} />
        </header>

        <section className="live-bar" aria-label="Live controls">
          <div className="live-bar__groups">
            {operatorLoop && operatorLoop.mode !== 'avatar' || loopStarting ? <div className="live-bar__group" role="group" aria-labelledby="live-loop-heading">
              <h2 id="live-loop-heading" className="live-bar__label">{operatorLoop?.mode === 'dance' ? 'Dance Floor' : operatorLoop?.mode === 'black' ? 'Stopped · black screen' : operatorLoop?.mode === 'music' ? loopModeLabel(operatorLoop) : operatorLoop?.mode === 'desktop' ? 'macOS desktop' : operatorLoop?.mode === 'loop' ? 'Loop video' : 'Loop video · starting'}</h2>
              {operatorLoop?.mode === 'music' && operatorLoop.status === 'failed' ? <OperatorMessage text={operatorLoop.reason} /> : null}
              <HelpButton placement="below" className="console__primary" disabled={!bridgeAvailable} onClick={returnToAvatar}
                help="Stops Dance Floor, MusicLoop or loop video, or returns from macOS desktop, to the avatar with voice, wake listening and camera.">Return to Avatar</HelpButton>
            </div> : <>
              <LifecycleControls
                lifecycle={overviewState.status === 'success' ? overviewState.value.lifecycle : undefined}
                bridgeAvailable={bridgeAvailable}
                state={lifecycleActionState}
                onStartConversation={startConversation}
                onInterrupt={interrupt}
                onDisconnect={disconnect}
              />
              <StudioLiveControls bridge={bridgeRef.current} bridgeAvailable={bridgeAvailable} visible
                lifecycle={overviewState.status === 'success' ? overviewState.value.lifecycle : undefined} onMessage={showLive}
                onStatus={status => { setMirrorMode(status.mirrorMode); setStudioWakePhrase(status.wakePhrase); setMagicWakePhrase(status.magicWakePhrase) }} />
            </>}
            <div className="live-bar__group live-bar__group--end" role="group" aria-label="Scenes">
              <HelpButton placement="below" className="console__danger" disabled={!bridgeAvailable} onClick={stopAll}
                help="Stops every running scene and scene test on the Mirror now, including their sound, video, lights and fog.">Stop All</HelpButton>
            </div>
          </div>
          <p className={`live-bar__result live-bar__result--${liveLine?.tone ?? 'idle'}`} role="status" aria-live="polite">
            {liveLine && <><span aria-hidden="true">{LIVE_ICONS[liveLine.tone]}</span> {liveLine.content}</>}
          </p>
        </section>
      </div>

      {bridgeError ? (
        <p className="console__fault" role="status">Console bridge unavailable: {bridgeError.error}; {bridgeError.reason}</p>
      ) : null}
      {navigationMessage && <div className="console__fault" role="alert">{navigationMessage}<button onClick={() => {
        setActivePage(avatarEditing ? 'Avatars' : 'System'); setSystemPage(configEditing ? 'Config' : 'Models'); setNavigationMessage('')
      }}>Return to unfinished changes</button></div>}
      {activePage === 'System' && <nav className="console__subnav system-sections" aria-label="System settings">
        {SYSTEM_PAGES.slice(0, SYSTEM_EVERYDAY).map(page => <button key={page} type="button" aria-pressed={systemPage === page} onClick={() => navigate('System', page)}>{page}</button>)}
        <span className="system-sections__divider" aria-hidden="true">Advanced</span>
        {SYSTEM_PAGES.slice(SYSTEM_EVERYDAY).filter(page => page !== 'Simulator' || overviewState.status !== 'success' || overviewState.value.developerMode)
          .map(page => <button key={page} type="button" className="system-sections__advanced" aria-pressed={systemPage === page} onClick={() => navigate('System', page)}>{page === 'Config' ? 'Advanced config' : page}</button>)}
      </nav>}

      <div className="console__panels">
        <div hidden={activePage !== 'Mirror'}>
          <OverviewPanel state={overviewState} configState={configState} bridge={bridgeRef.current}
            editing={avatarEditing || configEditing || modelsEditing} visible={activePage === 'Mirror'} operatorLoop={operatorLoop}
            onChanged={refreshConfigAndModels} onEdit={() => navigate('Avatars', systemPage)}
            onLoopVideo={() => navigate('Loop Video', systemPage)} onPortraitImages={() => navigate('System', 'Studio service')} />
        </div>
        <div hidden={activePage !== 'Avatars'}>
          <ScenesPanel
            visible={activePage === 'Avatars'}
            lifecycle={overviewState.status === 'success' ? overviewState.value.lifecycle : undefined}
            onEditingChange={setAvatarEditing}
            state={configState}
            bridge={bridgeRef.current}
            bridgeAvailable={bridgeAvailable}
            onChanged={refreshConfigAndModels}
            onSharedMedia={() => navigate('System', 'Media folders')}
            stopSignal={stopSignal}
            onPortraitImages={() => navigate('System', 'Studio service')}
          />
        </div>
        <div hidden={activePage !== 'Loop Video'}>
          <LoopVideoPanel bridge={bridgeRef.current} visible={activePage === 'Loop Video'} onPlaybackChange={setOperatorLoop}
            onStartingChange={setLoopStarting} cancelSignal={loopCancel} onMediaFolders={() => navigate('System', 'Media folders')} />
        </div>
        <div hidden={activePage !== 'Dance Floor'}><DanceFloorPanel bridge={bridgeRef.current} visible={activePage === 'Dance Floor'} /></div>
        {activePage === 'System' && systemPage === 'Media folders' && <MediaFoldersPanel bridge={bridgeRef.current} />}
        {activePage === 'System' && systemPage === 'Studio service' && <div className="console__panel"><StudioStatusPanel bridge={bridgeRef.current} visible /></div>}
        <div hidden={activePage !== 'System' || systemPage !== 'Devices'}>
          <AvatarAudioPanel
            store={runtimeStore}
            developerMode={developerMode && !isWebConsole()}
            disabled={!bridgeAvailable}
            onCommand={controlAvatar}
            onSave={preferences => controlAvatar({ type: 'audio_devices', preferences })}
            bridge={bridgeRef.current}
          />
        </div>
        <div hidden={activePage !== 'System' || systemPage !== 'Simulator'}>
          <SimulatorPanel
            developerMode={developerMode}
            bridgeAvailable={bridgeAvailable && !isWebConsole()}
            state={simulatorState}
            onSimulate={runSimulation}
          />
        </div>
        <div hidden={activePage !== 'System' || systemPage !== 'Events'}>
          <EventsPanel
            state={eventsState}
            moduleFilter={moduleFilter}
            statusFilter={statusFilter}
            sourceFilter={sourceFilter}
            onModuleFilterChange={setModuleFilter}
            onStatusFilterChange={setStatusFilter}
            onSourceFilterChange={setSourceFilter}
            onLoadOlder={loadOlderEvents}
            bridgeAvailable={bridgeAvailable}
          />
        </div>
        <div hidden={activePage !== 'System' || systemPage !== 'Phase Tests'}>
          <HelpField help={FIELD_HELP.phase} htmlFor="console-phase-selector">Phase
            <select
              id="console-phase-selector"
              value={selectedPhase}
              onChange={(event) => {
                const nextPhase = event.currentTarget.value
                if (
                  nextPhase === '0'
                  || nextPhase === '1'
                  || nextPhase === '2'
                  || nextPhase === '3'
                  || nextPhase === '4'
                ) setSelectedPhase(nextPhase)
              }}
            >
              <option value="4">Phase 4</option>
              <option value="3">Phase 3</option>
              <option value="2">Phase 2</option>
              <option value="1">Phase 1</option>
              <option value="0">Phase 0</option>
            </select>
          </HelpField>
          <PhaseTestsPanel
            state={phaseTestsState}
            selectedPhase={selectedPhase}
          />
        </div>
        <div hidden={activePage !== 'System' || systemPage !== 'Config'}>
          <ConfigPanel
            onEditingChange={setConfigEditing}
            state={configState}
            bridge={bridgeRef.current}
            bridgeAvailable={bridgeAvailable}
            onChanged={refreshConfigAndModels}
          />
        </div>
        <div hidden={activePage !== 'System' || systemPage !== 'Models'}>
          <ModelsPanel
            onEditingChange={setModelsEditing}
            state={modelsState}
            bridge={bridgeRef.current}
            bridgeAvailable={bridgeAvailable}
            onChanged={refreshConfigAndModels}
          />
        </div>
      </div>
    </main>
  )
}
