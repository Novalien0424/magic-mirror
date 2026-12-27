import { LIVE_CONFIG } from '../shared/live-config'
import { createLiveSessionBroker } from './realtime/live-session-broker'
import { allowPromptWindow } from '../shared/prompt-window'
import { createWebConsoleRegistry, parseWebConsoleConfig, startWebConsole } from './web-console'
import { createOperatorLoop } from './operator-loop'
import { createMusicLoop, musicLoopFiles, musicSubfolders } from './music-loop'
import { createSharedMusicOutput } from './shared-music-output'
import { airfoilKind, createAirfoilRoute, MUSIC_ROUTE_WAIT_MS } from './airfoil-route'
import { createAirplayProxy } from './airplay-bonjour'
import { parseSpeakerLevels } from './speaker-levels'
import { createDanceFloor } from './dance-floor'
import { parseDanceCommand, type DanceWelcomeBundle } from '../shared/dance-floor'
import { danceWelcomeLine } from '../shared/dance-prompt'
import { REALTIME_PROMPTS } from '../shared/realtime-prompts'
import { createDanceWelcomeClips, welcomeClipKey } from './dance-welcome-clip'
import { execFile } from 'node:child_process'
import { createMacMediaFilePreparer, musicPrepareDeadlineSeconds } from './avatar/prepare-media-file'
import { startOperatorControl } from './operator-control'
import { createMirrorMode } from './mirror-mode'
import { musicResyncGapMs, parseLoopVideoCommand, parseOperatorLoopReport } from '../shared/operator-loop'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { mkdir, readFile, readdir, rename, writeFile, open } from 'node:fs/promises'
import { readFileSync, writeFileSync } from 'node:fs'
import { setTimeout as wait } from 'node:timers/promises'
import { isCameraSnapshot, type CameraSnapshot } from '../shared/camera-tracking'
import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  MenuItem,
  powerSaveBlocker,
  protocol,
  screen,
  systemPreferences,
  utilityProcess,
  type WebContents,
} from 'electron'
import { BOOT_RENDERER_READY_CHANNEL, type MirrorWindowKind } from '../shared/bridge'
import type { LifecycleState, ModuleId } from '../shared/types'
import type { ImportedMedia, MediaImportEntry } from '../shared/media-import'
import { createVoicePreviewLease, type VoicePreviewLease } from './realtime/voice-preview'
import { createMemoryRepository, unavailableMemoryRepository } from './memory/repository'
import { createMemoryEmbedder } from './memory/embedding'
import { createMemoryExtractor } from './memory/extractor'
import { createMemoryInterpreter } from './memory/intent'
import { createMemoryConsolidator } from './memory/consolidator'
import { MemoryLearning } from './memory/learning'
import { MemoryIndexer } from './memory/indexer'
import { MemoryImporter } from './memory/import'
import { runMemoryLiveQa } from './memory/live-qa'
import { runMemoryCalendarQa } from './memory/calendar-live-qa'
import { registerMemoryIpc } from './memory/ipc'
import { bootSequence, type BootRuntime } from './boot'
import { projectAppSnapshot } from './boot'
import { initializeAudioPreferences, getAudioPreferences } from './audio-preferences'
import { createCrashRecovery } from './crash-recovery'
import { createRendererLiveness, startMainLiveness } from './liveness'
import { Microphone } from 'decibri'
import { effectiveMicrophoneName, startCameraTracking } from './camera/tracker'
import { fitCameraQuestionImage } from './camera/question-image'
import { cameraLifecycleStatus, createCameraLifecycle, type CameraLifecycleService } from './camera/lifecycle'
import {
  chooseMirrorDisplay,
  parseMirrorDisplayMatch,
  isTargetChoice,
  planInitialPlacement,
  planRehome,
  sameRect,
  type DisplayInfo,
  type DisplayMarker,
  type DisplayTrigger,
  type MirrorPlacement,
  type Rect
} from './display-target'
import { createDisplaySleepBlocker, type DisplaySleepBlocker, type DisplaySleepBlockerEvent } from './display-sleep-blocker'
import { monitorTvPresence, parseTvHost, probeTvEthernet } from './tv-presence'
import { createEnvironmentCredentialSource } from './environment-credential-source'
import {
  dispatchMirrorRealtimeRuntimeCommand,
  publishSnapshot,
  registerIpcHandlers,
  authorizeSender,
  type SceneRuntimeControl,
} from './ipc'
import { formatMarker, marker, type MarkerFields } from './log'
import { applyPhase0UserDataPath } from './phase0-demo-runner'
import {
  createPhase1LiveSmokeCoordinator,
  matchesPhase1LiveSmokeProvenance,
  type Phase1LiveSmokeCoordinator,
  type Phase1LiveSmokeResult,
} from './phase1-live-smoke'
import {
  createClientSecretBroker,
  type ClientSecretBrokerEventSink,
} from './realtime/client-secret-broker'
import { evaluateSmoke, parseSmokeMode } from './smoke'
import { loadWakeModelPackage } from './wake/model-package'
import {
  createWakeSupervisor,
  isWakeMicrophoneDeviceUnavailable,
  type WakeSupervisor,
  type WakeSupervisorResult,
  type WakeWorkerChild,
} from './wake/supervisor'
import type { WakeWorkerPackage } from './wake/protocol'
import { createWakeConversationActivation } from './wake/conversation-activation'
import { selectConsoleMainDisplay, selectPortraitDisplay } from './portrait-display'
import { validateCubismModelBundle } from './avatar/model-bundle'
import { importAvatarModel, verifyAvatarModel, safeAvatarFile, listAvatarModels, saveAvatarModelLabel } from './avatar/model-import'
import type { AvatarModel } from '../shared/avatar-profiles'
import { importManagedMusicAsset } from './scenes/music-assets'
import { MediaFolders } from './avatar/media-folders'
import { createVisualAssetManager, createVisualPlaybackVerifier, verifyManagedVisualAsset } from './scenes/visual-assets'
import { serveMediaFile } from './scenes/media-file-response'
import { runPhase4Qa } from './phase4-qa'
import { configureVideoDecoding } from './video-decoding-policy'
import { createWakeWorkerPackage, wakeTuningIsActive } from './wake/runtime-config'
import { createWakeCalibration } from './wake/calibration'
import { needsWakeMicrophonePermission, requestWakeMicrophonePermission } from './wake/microphone-permission'
import { createYoutubePlayer } from './avatar/youtube-player'
import { createJabraVoiceLevel } from './jabra-voice-level'
import { createYoutubeCredentialSource, createYoutubeSearch } from './avatar/youtube-search'

const isDarwin = process.platform === 'darwin'
let cameraTracking: CameraLifecycleService | null = null
const CONSOLE_SHORTCUT = 'CommandOrControl+Shift+D'
/** Never let a stalled stdout pipe turn a smoke run into a hang. */
const EXIT_FLUSH_TIMEOUT_MS = 500
const phase1LiveSmokeEnabled = process.env['MIRROR_PHASE1_LIVE_SMOKE'] === '1'
const phase4QaEnabled = process.env['MIRROR_PHASE4_QA'] === '1'
// Isolated operator QA can delay a copy while actual cached audio keeps playing.
const musicDownloadsQa = phase4QaEnabled && process.env['MIRROR_OPERATOR_LOOP_QA'] === '1'
  ? { paused: false, waiting: 0, played: 0, lastTrack: 0 } : undefined

// A kiosk wake/Console command has no click inside the mirror renderer. Permit
// those trusted Main-routed actions to start the local output graph.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')
const videoDecodingReason = configureVideoDecoding(process.platform, name => app.commandLine.appendSwitch(name))
protocol.registerSchemesAsPrivileged([{
  scheme: 'magic-mirror-media',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
  },
}])

if (phase1LiveSmokeEnabled) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream')
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream')
}

const smokeMode = parseSmokeMode(process.env['MIRROR_SMOKE_MS'])
const phase0UserDataPath = applyPhase0UserDataPath({
  app,
  demo: process.env['MIRROR_PHASE0_DEMO'],
  smoke: smokeMode.kind === 'on' || phase1LiveSmokeEnabled || phase4QaEnabled,
  userDataRoot: process.env['MIRROR_PHASE0_USER_DATA_ROOT'],
  userDataDir: process.env['MIRROR_USER_DATA_DIR'],
})
/** In smoke mode the windows load but stay off-screen so repeated runs do not hijack the desktop. */
const hideWindowsForSmoke = smokeMode.kind === 'on' && !phase4QaEnabled
  || phase4QaEnabled && process.env['MIRROR_PHASE4_QA_EDITOR'] === '1'

/**
 * `MIRROR_DISPLAY=<label substring>` pins the Mirror to that display (e.g. `T749`, the
 * portrait HDMI panel) and follows it across unplug/replug. Unset keeps the incoming
 * portrait-display selection, with primary fallback and no display listeners.
 */
const mirrorDisplayMatch = parseMirrorDisplayMatch(process.env['MIRROR_DISPLAY'])
/** Displays settle in bursts after a replug (added, then rotation via metrics-changed). */
const DISPLAY_SETTLE_MS = 750
let mirrorPlacement: MirrorPlacement | null = null
/** Mirror windows that went through their first placement; anything else is still loading. */
const placedMirrors = new WeakSet<BrowserWindow>()
let displaySettleTimer: NodeJS.Timeout | null = null
let tvPresence: ReturnType<typeof monitorTvPresence> | undefined

/**
 * Smoke-contract hook: `MIRROR_FORCE_RENDERER_CRASH=<n>` crashes the next n mirror
 * renderers, so recreate-once and the give-up branch are both testable end to end.
 */
let forcedCrashesLeft = Math.max(0, Number.parseInt(process.env['MIRROR_FORCE_RENDERER_CRASH'] ?? '', 10) || 0)

const windows = new Map<MirrorWindowKind, BrowserWindow>()
/** Per-webContents so a recreated window reports readiness again. */
const readyReported = new WeakSet<WebContents>()
const crashRecovery = createCrashRecovery()

/** Smoke-only state: Main lifecycle is projected only after the current mirror is ready. */
const boot: { lifecycle: LifecycleState; loaded: Record<MirrorWindowKind, boolean> } = {
  lifecycle: 'starting',
  loaded: { mirror: false, console: false }
}
let mainLifecycle: LifecycleState = 'starting'
let mirrorRendererReady = false
let displaySleepBlocker: DisplaySleepBlocker | null = null
let bootRuntime: BootRuntime | null = null
let sceneRuntimeControl: SceneRuntimeControl | null = null
let phase1LiveSmokeCoordinator: Phase1LiveSmokeCoordinator | null = null
const phase4QaReadyKinds = new Set<MirrorWindowKind>()
let phase4QaStarted = false
let memoryPipelineQa: ((evidence: (step: string) => void) => Promise<void>) | undefined
let memoryLearningSettledQa: (() => boolean) | undefined
let wakeSupervisor: WakeSupervisor | null = null
let wakeCalibration: ReturnType<typeof createWakeCalibration> | null = null
let wakeOwnerRebuild: Promise<WakeSupervisorResult> | null = null
const webConsoleRegistry = createWebConsoleRegistry(ipcMain)
let webConsole: Awaited<ReturnType<typeof startWebConsole>> | undefined
let shutdownPromise: Promise<void> | null = null
let shutdownMemory: (() => Promise<void>) | undefined
let willQuitHandled = false
let quitResourcesStopped = false
let appQuitFinalizationStarted = false
let shutdownStarted = false
let stopMainLiveness: (() => void) | undefined
let requestedExitCode: number | null = null
let stopYoutube: (() => void) | undefined
// STOP exits through app.exit() (no will-quit): the Airfoil route and shared device release here.
let stopMusicOutput: (() => void) | undefined
// An online song plays in Dormant without the wake listener: with its microphone open the Jabra
// switches to its call path and plays ~150 ms ahead of the calibrated speakers (measured 2026-11-07).
let wakeSuspendedForMedia = false
const wakeInputSuspended = (): boolean => (operatorLoop?.isInputSuspended() ?? false) || wakeSuspendedForMedia
// The Jabra's microphone is open in a conversation and whenever the wake listener holds it; the
// Jabras then sit out the Airfoil music (owner 2026-11-07: sync over voice control).
const jabraMicrophoneOpen = (): boolean => {
  const lifecycle = bootRuntime?.snapshot().lifecycle
  return ['activating', 'active', 'suspending'].includes(lifecycle ?? '')
    || (['dormant', 'offlineLoop'].includes(lifecycle ?? '') && !wakeInputSuspended())
}
let refreshJabraMusic: (() => void) | undefined
/** Sets the Jabra's separate call volume when the first visit after launch or voice mode selection opens it. */
const jabraVoiceLevel = isDarwin ? createJabraVoiceLevel({
  enabled: !phase4QaEnabled && !phase1LiveSmokeEnabled && smokeMode.kind === 'off',
  reset: () => new Promise<void>((done, reject) => execFile(join(app.getPath('home'), 'Library/Application Support/MagicMirror/ops/stop-state'),
    ['--reset-voice'], { timeout: 15000 }, error => error ? reject(Error('jabra_voice_level_reset_failed')) : done())),
  report: reason => {
    marker('JABRA_VOICE', { reason })
    try { bootRuntime?.telemetry.emit({ module: 'audio', event: 'jabra_voice_level', status: reason === 'jabra_voice_level_reset' ? 'success' : 'info', reason, source: 'runtime' }) }
    catch { /* Diagnostics cannot gate the conversation. */ }
  },
  degraded: reason => { marker('JABRA_VOICE', { reason }); reportMainDegradation('audio', 'jabra_voice_level', reason) },
}) : undefined
/** True while Airfoil plays the music device on every speaker (macOS only). */
let airfoilActive: (() => boolean) | undefined
/** Resolves once this start's speaker route is final (macOS only); loops start their sound after it. */
let musicRouteReady: (() => Promise<void>) | undefined
let operatorLoop: ReturnType<typeof createOperatorLoop> | undefined
let musicLoop: ReturnType<typeof createMusicLoop> | undefined
/** MusicLoop subfolder chosen by a Stream Deck folder key; undefined plays the folder itself. */
let musicFolder: string | undefined
let danceFloor: ReturnType<typeof createDanceFloor> | undefined
let stopOperatorControl: (() => void) | undefined
let consoleOnMirror = false

type RendererEntry = { readonly from: 'dev-server'; readonly url: string } | { readonly from: 'file'; readonly file: string }

function rendererEntry(kind: MirrorWindowKind): RendererEntry {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (devServer !== undefined && devServer !== '') return { from: 'dev-server', url: `${devServer}/${kind}/index.html` }
  return { from: 'file', file: join(__dirname, `../renderer/${kind}/index.html`) }
}

function resolveOfflineLoopAssetPath(): string {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'app.asar.unpacked/out/renderer/mock/offline-loop-v1.mp4')
  }
  return resolve(__dirname, '../../resources/generated/mock/offline-loop-v1.mp4')
}

function wakeModelRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'wake-models')
    : join(app.getAppPath(), 'resources', 'wake-models')
}

function avatarModelRoot(): string {
  return app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked', 'out', 'renderer', 'avatar', 'Ren')
    : join(app.getAppPath(), 'resources', 'avatar', 'Ren')
}

async function configureAvatarRuntime(runtime: BootRuntime): Promise<void> {
  const root = avatarModelRoot()
  try {
    const [manifestSource, entries] = await Promise.all([
      readFile(join(root, 'Ren.model3.json'), 'utf8'),
      readdir(root, { recursive: true, withFileTypes: true }),
    ])
    const files = new Set(entries
      .filter((entry) => entry.isFile())
      .map((entry) => join(entry.parentPath, entry.name)
        .slice(root.length + 1)
        .replaceAll('\\', '/')))
    const result = validateCubismModelBundle({
      model3: JSON.parse(manifestSource) as unknown,
      files,
    })
    await runtime.setAvatarRuntimeStatus(
      result.ok ? 'ready' : 'degraded',
      result.ok ? 'avatar_bundle_validated' : result.reason,
    )
  } catch {
    await runtime.setAvatarRuntimeStatus('degraded', 'avatar_bundle_unavailable')
  }
}

function spawnWakeWorker(): WakeWorkerChild {
  const child = utilityProcess.fork(resolve(__dirname, 'wake-worker.js'), [], {
    serviceName: 'Magic Mirror Wake Listener',
  })
  return {
    postMessage: (command) => child.postMessage(command),
    on(event, listener) {
      if (event === 'message') child.on('message', listener)
      else child.on('exit', (code) => listener(code))
    },
    kill: () => child.kill(),
  }
}

let wakeConfigurationTask: Promise<void> = Promise.resolve()
let configuredWakeSignature = ''
function configureWakeRuntime(runtime: BootRuntime): Promise<void> {
  const wasCalibrating = wakeCalibration?.isActive()
  wakeConfigurationTask = wakeConfigurationTask.then(async () => {
    await wakeCalibration?.stop(false)
    if (wasCalibrating) configuredWakeSignature = ''
    await applyWakeRuntimeConfig(runtime)
  }).catch(async () => {
    configuredWakeSignature = ''
    reportMainDegradation('wake', 'wake_configuration_failed', 'wake_config_refresh_failed')
    try { await runtime.setWakeRuntimeStatus('degraded', 'wake_config_refresh_failed') }
    catch { reportMainDegradation('wake', 'wake_status_failed', 'wake_status_projection_rejected') }
  })
  return wakeConfigurationTask
}

async function applyWakeRuntimeConfig(runtime: BootRuntime): Promise<void> {
  if (wakeInputSuspended()) { await wakeSupervisor?.release(); return }
  if (
    typeof runtime.getPublishedWakeConfigForRuntime !== 'function'
    || typeof runtime.setWakeRuntimeStatus !== 'function'
  ) return
  let wake: Awaited<ReturnType<BootRuntime['getPublishedWakeConfigForRuntime']>>
  try {
    wake = await runtime.getPublishedWakeConfigForRuntime()
  } catch {
    await runtime.setWakeRuntimeStatus('failed', 'wake_config_unavailable')
    return
  }
  if (wake.tuning?.enabled === true && wake.tuning.phrase !== wake.phrase) {
    runtime.telemetry.emit({ module: 'wake', event: 'wake_tuning_ignored', status: 'degraded',
      reason: 'phrase_binding_mismatch', source: 'runtime' })
  }
  const signature = JSON.stringify(wake)
  if (signature === configuredWakeSignature) return
  const requiresMicrophonePermission = needsWakeMicrophonePermission({ platform: process.platform,
    smoke: smokeMode.kind === 'on', isolatedQa: phase4QaEnabled || phase1LiveSmokeEnabled,
    nativeWakeQa: phase4QaEnabled && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1' })
  if (requiresMicrophonePermission && systemPreferences.getMediaAccessStatus('microphone') !== 'granted') {
    await runtime.setWakeRuntimeStatus('degraded', 'wake_microphone_permission_required')
  }
  const permission = await requestWakeMicrophonePermission({
    required: requiresMicrophonePermission,
    request: () => systemPreferences.askForMediaAccess('microphone'),
    stopping: () => shutdownStarted,
  })
  if (permission === 'stopped') return
  if (permission !== 'granted') {
    await wakeSupervisor?.release()
    configuredWakeSignature = ''
    await runtime.setWakeRuntimeStatus('degraded', permission === 'denied'
      ? 'wake_microphone_permission_denied' : 'wake_microphone_permission_unavailable')
    return
  }
  const loaded = await loadWakeModelPackage({
    rootDirectory: wakeModelRoot(),
    wake,
    platform: `${process.platform}-${process.arch}`,
    customKeywordsDirectory: join(app.getPath('userData'), 'wake-keywords'),
    forceCustomKeywords: wakeTuningIsActive(wake),
  })
  if (!loaded.ok) {
    await wakeSupervisor?.release()
    configuredWakeSignature = ''
    await runtime.setWakeRuntimeStatus('degraded', loaded.reason)
    return
  }

  const workerPackage: WakeWorkerPackage = createWakeWorkerPackage(loaded, wake)
  if (shutdownStarted) return
  if (wakeSupervisor !== null) {
    const released = await wakeSupervisor.release()
    if (released.status !== 'success') return
    const updated = wakeSupervisor.microphoneUnowned()
      ? await wakeSupervisor.start({ package: workerPackage })
      : await wakeSupervisor.updateConfig({ package: workerPackage })
    if (updated.status !== 'success') return
    configuredWakeSignature = signature
    if (!wakeInputSuspended() && (runtime.snapshot().lifecycle === 'dormant' || runtime.snapshot().lifecycle === 'offlineLoop')) {
      await wakeSupervisor.acquire()
    }
    return
  }
  let activation: ReturnType<typeof createWakeConversationActivation> | null = null
  const supervisor = createWakeSupervisor({
    spawn: spawnWakeWorker,
    onWake: () => {
      if (wakeInputSuspended()) { marker(wakeSuspendedForMedia ? 'MEDIA_WAKE' : 'OPERATOR_LOOP', { reason: wakeSuspendedForMedia ? 'media_wake_ignored' : 'operator_loop_wake_ignored' }); return }
      void activation?.handleWake().catch(() => reportMainDegradation('wake', 'wake_activation_failed', 'wake_activation_rejected'))
    },
    onStatus: (snapshot) => {
      const moduleStatus = snapshot.status === 'failed' || snapshot.input.recovery?.state === 'failed'
        ? 'failed'
        : snapshot.status === 'starting' || snapshot.status === 'stopped' || snapshot.status === 'acquiring' || snapshot.input.recovery?.state === 'restarting'
          ? 'degraded'
          : 'ready'
      const healthReason = snapshot.input.recovery?.state === 'failed' ? snapshot.input.recovery.reason
        : snapshot.input.recovery?.state === 'restarting' ? 'wake_worker_restarting' : snapshot.reason
      void runtime.setWakeRuntimeStatus(moduleStatus, healthReason ?? `wake_worker_${snapshot.status}`)
        .catch(() => reportMainDegradation('wake', 'wake_status_failed', 'wake_status_projection_rejected'))
      if (snapshot.reason === 'wake_worker_exit_repeated' && !shutdownStarted
        && ['dormant', 'offlineLoop'].includes(runtime.snapshot().lifecycle)) {
        fatalMainFailure('wake_worker_exit_repeated')
      }
    },
  })
  activation = createWakeConversationActivation({
    getLifecycle: () => runtime.snapshot().lifecycle,
    beforeStart: () => stopScenes(),
    startConversation: () => runtime.manualStart(),
    reacquireWake: () => wakeInputSuspended() ? Promise.resolve({ status: 'success' as const, reason: wakeSuspendedForMedia ? 'media_no_microphone' : 'operator_loop_no_microphone' }) : supervisor.acquire(),
  })
  wakeSupervisor = supervisor
  const started = await supervisor.start({ package: workerPackage })
  if (started.status === 'failed') return
  configuredWakeSignature = signature
  if (!wakeInputSuspended() && (runtime.snapshot().lifecycle === 'dormant' || runtime.snapshot().lifecycle === 'offlineLoop')) {
    await supervisor.acquire()
  }
}

function selectMirrorDisplay(
  displays: readonly Electron.Display[],
  primaryDisplayId: number,
): Electron.Display | null {
  if (mirrorDisplayMatch === undefined) return selectPortraitDisplay(displays, primaryDisplayId)
  const choice = chooseMirrorDisplay(
    displays.map(display => ({ ...display, primary: display.id === primaryDisplayId })),
    mirrorDisplayMatch,
  )
  return isTargetChoice(choice) && choice.display
    ? displays.find(display => display.id === choice.display.id) ?? null
    : null
}

function windowOptions(kind: MirrorWindowKind): Electron.BrowserWindowConstructorOptions {
  const shared: Electron.BrowserWindowConstructorOptions = {
    show: false,
    webPreferences: {
      preload: join(__dirname, `../preload/${kind}.js`),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  }

  if (kind === 'console') {
    return { ...shared, width: 1100, height: 760, title: 'Magic Mirror Console', backgroundColor: '#101418' }
  }

  const primaryDisplay = screen.getPrimaryDisplay()
  const mirrorDisplay = selectMirrorDisplay(screen.getAllDisplays(), primaryDisplay.id)
  const mirrorBounds = mirrorDisplay?.bounds

  return {
    ...shared,
    ...(mirrorBounds ?? { width: 1280, height: 800 }),
    frame: false,
    backgroundColor: '#000000',
    // macOS kiosk uses pre-Lion fullscreen (no Space transition); the Windows dev
    // machine gets a maximized frameless window instead.
    ...(isDarwin ? { simpleFullscreen: true, alwaysOnTop: true } : {}),
    webPreferences: { ...shared.webPreferences, backgroundThrottling: false }
  }
}

function createWindow(kind: MirrorWindowKind): BrowserWindow {
  const win = new BrowserWindow(windowOptions(kind))
  windows.set(kind, win)
  if (kind === 'mirror') {
    const health = createRendererLiveness(() => performance.now(), () => {
      if (shutdownStarted || win.isDestroyed() || windows.get(kind) !== win) return
      reportMainDegradation('app', 'renderer_unresponsive', 'renderer_heartbeat_timeout')
      win.webContents.forcefullyCrashRenderer()
    })
    const fromMirror = (event: Electron.IpcMainEvent): boolean => event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame
    const heartbeat = (event: Electron.IpcMainEvent): void => { if (fromMirror(event)) health.beat() }
    // A latched render error keeps the preload heartbeat alive; recover it like a hang.
    let boundaryFailed = false
    const boundaryFailure = (event: Electron.IpcMainEvent): void => {
      if (!fromMirror(event) || boundaryFailed || shutdownStarted || win.isDestroyed() || windows.get(kind) !== win) return
      boundaryFailed = true
      reportMainDegradation('app', 'renderer_failed', 'renderer_boundary_failed')
      win.webContents.forcefullyCrashRenderer()
    }
    ipcMain.on('mirror:heartbeat', heartbeat)
    ipcMain.on('mirror:boundary-failed', boundaryFailure)
    const timer = setInterval(() => health.check(), 5000)
    timer.unref()
    win.once('closed', () => {
      clearInterval(timer)
      ipcMain.removeListener('mirror:heartbeat', heartbeat); ipcMain.removeListener('mirror:boundary-failed', boundaryFailure)
    })
  }
  boot.loaded[kind] = false
  if (kind === 'mirror') {
    mirrorRendererReady = false
    cameraTracking?.update(mainLifecycle, false)
    boot.lifecycle = 'starting'
  }

  win.webContents.setWindowOpenHandler(({ url, frameName }) => allowPromptWindow(kind, url, frameName)
    ? { action: 'allow', overrideBrowserWindowOptions: { width: 1000, height: 800, minWidth: 600,
        minHeight: 450, backgroundColor: '#101418', autoHideMenuBar: true } }
    : { action: 'deny' })
  win.webContents.on('did-create-window', child => {
    // about:blank inherits the sandbox and isolation. Its sender is deliberately
    // absent from `windows`: all privileged Console IPC remains unauthorized.
    child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    child.webContents.on('will-navigate', event => event.preventDefault())
    child.webContents.on('will-frame-navigate', event => event.preventDefault())
  })
  win.webContents.on('will-navigate', (event) => {
    event.preventDefault()
  })

  win.webContents.on('did-finish-load', () => {
    boot.loaded[kind] = true
    marker('WINDOW_LOADED', { window: kind })
    if (kind === 'mirror' && forcedCrashesLeft > 0) {
      forcedCrashesLeft -= 1
      // Next tick: crashing inside the load event confuses Electron's own teardown.
      setImmediate(() => {
        marker('FORCED_RENDERER_CRASH', { window: kind, reason: 'mirror_force_renderer_crash' })
        win.webContents.forcefullyCrashRenderer()
      })
    }
  })

  win.webContents.on('did-fail-load', (_event, errorCode, _errorDescription) => {
    marker('WINDOW_LOAD_FAILED', { window: kind, error_code: errorCode, reason: 'window_load_failed' })
  })

  win.webContents.on('preload-error', (_event, preloadPath, _error) => {
    // No silent failure: a preload that threw means a renderer with no bridge.
    marker('PRELOAD_ERROR', { window: kind, file: basename(preloadPath), reason: 'preload_exception' })
  })

  win.once('closed', () => {
    if (windows.get(kind) === win) {
      windows.delete(kind)
      if (kind === 'console') consoleOnMirror = false
    }
    if (kind === 'mirror' && !shutdownStarted) stopScenes()
  })

  // The mirror is the visitor-facing glass: show it as soon as it can paint.
  // The console stays hidden until Ctrl+Shift+D.
  if (kind === 'mirror') {
    win.once('ready-to-show', () => {
      if (hideWindowsForSmoke) {
        marker('WINDOW_KEPT_HIDDEN', { window: kind, reason: 'smoke_mode' })
        return
      }
      if (!placeMirrorInitially(win)) return
      if (operatorLoop?.isDesktopMode()) { win.hide(); return }
      if (isDarwin) win.setSimpleFullScreen(true)
      else win.maximize()
      showMirror(win)
      raiseMirrorAboveMenuBar(win)
      marker('WINDOW_SHOWN', {
        window: kind,
        mode: isDarwin ? 'simple_fullscreen' : 'maximized',
        ...(isDarwin ? { level: MIRROR_WINDOW_LEVEL } : {})
      })
      if (bootRuntime !== null) startPhase4QaIfReady(bootRuntime)
    })
  }

  const entry = rendererEntry(kind)
  const phase4QaQuery = phase4QaEnabled && kind === 'mirror' ? { phase4Qa: '1' } : undefined
  const onLoadFailure = (): void => {
    if (windows.get(kind) !== win || shutdownStarted) return
    if (kind === 'console') {
      marker('WINDOW_LOAD_FAILED', { window: kind, reason: 'console_page_load_failed' })
      reportMainDegradation('app', 'console_window_load_failed', 'console_page_load_failed')
      return
    }
    exitWithMarker('APP_EXIT', { code: 1, window: kind, reason: 'window_load_failed' }, 1)
  }
  if (entry.from === 'dev-server') {
    const url = new URL(entry.url)
    if (phase4QaQuery !== undefined) url.searchParams.set('phase4Qa', phase4QaQuery.phase4Qa)
    void win.loadURL(url.toString()).catch(onLoadFailure)
  } else {
    void win.loadFile(entry.file, phase4QaQuery === undefined ? undefined : { query: phase4QaQuery }).catch(onLoadFailure)
  }

  return win
}

function emitDisplayMarker(m: DisplayMarker): void {
  marker(m.name, m.fields)
}

function displaySnapshot(): DisplayInfo[] {
  try {
    const primaryId = screen.getPrimaryDisplay().id
    return screen
      .getAllDisplays()
      .map((d) => ({ id: d.id, label: d.label, bounds: d.bounds, primary: d.id === primaryId }))
  } catch {
    // Treat unavailable display metadata as "no displays" without logging raw errors.
    marker('MIRROR_DISPLAY_QUERY_FAILED', { reason: 'display_query_failed' })
    return []
  }
}

/**
 * Before the first show: move onto the chosen display; fullscreen + show are the caller's.
 * Returns false when the window must stay hidden (recreated while its target is missing).
 */
function placeMirrorInitially(win: BrowserWindow): boolean {
  if (mirrorDisplayMatch === undefined) return true
  const plan = planInitialPlacement(
    chooseMirrorDisplay(displaySnapshot(), mirrorDisplayMatch),
    mirrorDisplayMatch,
    mirrorPlacement
  )
  emitDisplayMarker(plan.marker)
  mirrorPlacement = plan.placement
  placedMirrors.add(win)
  if (plan.action === 'hide') return false
  if (plan.display !== null) moveMirrorWindow(win, plan.display.bounds)
  return true
}

/**
 * simpleFullscreen hides the menu bar only while this app is frontmost; the operator's
 * apps (or any focus-stealing dialog) would draw their menu bar over the top of the glass.
 * The screen-saver level (1000) sits above the menu bar (24). Toggling simple fullscreen
 * can reset the level, so this is re-asserted after every show/move. An explicitly
 * requested operator Console sits one level above it until hidden or closed.
 */
const MIRROR_WINDOW_LEVEL = 'screen-saver'
function raiseMirrorAboveMenuBar(win: BrowserWindow): void {
  if (isDarwin) win.setAlwaysOnTop(true, MIRROR_WINDOW_LEVEL)
}

/**
 * Show the mirror without activating the app on macOS. Activation is a focus change, and
 * Stream Deck answers focus changes with its default (main) profile, undoing the switch
 * VIDEO LOOP and MUSIC LOOP make to their pages (11-01). The Console still takes focus.
 */
function showMirror(win: BrowserWindow): void {
  if (isDarwin) win.showInactive()
  else win.show()
}

/** A fullscreen window cannot change displays: leave fullscreen, move, re-enter. */
function moveMirrorWindow(win: BrowserWindow, bounds: Rect): void {
  if (isDarwin) {
    // Already filling the target: toggling simple fullscreen on a shown window activates
    // the app, and that focus change resets Stream Deck to its main page (11-01).
    if (win.isSimpleFullScreen() && sameRect(win.getBounds(), bounds)) {
      raiseMirrorAboveMenuBar(win)
      return
    }
    if (win.isSimpleFullScreen()) win.setSimpleFullScreen(false)
    win.setBounds(bounds)
    win.setSimpleFullScreen(true)
    raiseMirrorAboveMenuBar(win)
    return
  }
  if (win.isMaximized()) win.unmaximize()
  win.setBounds(bounds)
  win.maximize()
}

function rehomeMirror(trigger: DisplayTrigger): void {
  const win = windows.get('mirror')
  if (win === undefined || win.isDestroyed() || !placedMirrors.has(win)) {
    // Not placed yet (first load or being recreated): its own ready-to-show placement runs.
    // A window we deliberately hid for a missing target IS placed and proceeds.
    marker('MIRROR_DISPLAY_REHOME_SKIPPED', { reason: 'mirror_not_shown', trigger })
    return
  }

  const decision = planRehome(mirrorPlacement, chooseMirrorDisplay(displaySnapshot(), mirrorDisplayMatch), mirrorDisplayMatch, trigger)
  emitDisplayMarker(decision.marker)
  switch (decision.action) {
    case 'none':
      if (consoleOnMirror) placeConsoleOnMirror()
      return
    case 'hide':
      // Not destroyed: the renderer keeps running (backgroundThrottling is off) for the return.
      win.hide()
      break
    case 'move':
      moveMirrorWindow(win, decision.display.bounds)
      break
    case 'move_and_show':
      moveMirrorWindow(win, decision.display.bounds)
      if (operatorLoop?.isDesktopMode()) win.hide()
      else showMirror(win)
      raiseMirrorAboveMenuBar(win)
      if (bootRuntime !== null) startPhase4QaIfReady(bootRuntime)
      break
  }
  mirrorPlacement = decision.placement
  if (operatorLoop?.isDesktopMode()) win.hide()
  if (consoleOnMirror && decision.action !== 'hide') placeConsoleOnMirror()
}

function scheduleRehome(trigger: DisplayTrigger): void {
  if (displaySettleTimer !== null) clearTimeout(displaySettleTimer)
  displaySettleTimer = setTimeout(() => {
    displaySettleTimer = null
    rehomeMirror(trigger)
  }, DISPLAY_SETTLE_MS)
}

/** Only when a target is configured and windows are really on screen (never in smoke mode). */
function watchMirrorDisplay(): void {
  if (mirrorDisplayMatch === undefined || hideWindowsForSmoke) return
  screen.on('display-added', () => scheduleRehome('display-added'))
  screen.on('display-removed', () => scheduleRehome('display-removed'))
  screen.on('display-metrics-changed', () => scheduleRehome('display-metrics-changed'))
}

/** Task 1 interface: both Phase 0 windows, created in one call. */
export function createWindows(): void {
  createWindow('mirror')
  // Synthetic harnesses explicitly require both readiness receipts.
  if (smokeMode.kind === 'on' || phase1LiveSmokeEnabled || phase4QaEnabled) createWindow('console')
}

function windowKindOf(sender: WebContents): MirrorWindowKind | null {
  for (const [kind, win] of windows) {
    if (!win.isDestroyed() && win.webContents === sender) return kind
  }
  return null
}

function onRendererReady(sender: WebContents): void {
  if (shutdownStarted) return
  // Authorization comes from the sender's identity, never from a renderer-supplied value.
  const kind = windowKindOf(sender)
  if (kind === null) {
    marker('IPC_SENDER_REJECTED', { channel: BOOT_RENDERER_READY_CHANNEL, reason: 'unknown_sender' })
    return
  }

  // React StrictMode replays mount effects in dev; readiness is idempotent state,
  // so the repeat is collapsed rather than logged twice.
  if (readyReported.has(sender)) return
  readyReported.add(sender)

  marker('RENDERER_READY', { window: kind })
  if (kind === 'mirror') {
    mirrorRendererReady = true
    boot.lifecycle = mainLifecycle
    cameraTracking?.update(operatorLoop?.isInputSuspended() ? 'dormant' : mainLifecycle, true)
    cameraTracking?.republishTarget()
    void bootRuntime?.handleMirrorRendererReady().catch(() => fatalMainFailure('renderer_recovery_failed'))
    operatorLoop?.rendererReady()
  }
}

function onRenderProcessGone(contents: WebContents, details: Electron.RenderProcessGoneDetails): void {
  if (shutdownStarted) return
  const kind = windowKindOf(contents)
  if (kind === null) {
    marker('RENDERER_GONE_UNTRACKED', { reason: details.reason })
    return
  }

  const decision = crashRecovery.decide({ window: kind, reason: details.reason, exitCode: details.exitCode })
  if (decision.action === 'ignore') return

  marker('RENDERER_GONE', { window: kind, reason: details.reason, exit_code: details.exitCode })
  if (kind === 'mirror') {
    stopScenes()
    bootRuntime?.handleMirrorRendererGone()
  }

  if (decision.action === 'give_up') {
    // The supervisor (macOS LaunchAgent KeepAlive) owns app restarts; do not relaunch in-app.
    exitWithMarker('APP_EXIT', { code: 1, window: kind, attempts: decision.attempt, reason: decision.reason }, 1)
    return
  }

  // Build the replacement before disposing of the corpse so no moment has zero windows.
  const stale = windows.get(kind)
  const wasVisible = stale !== undefined && !stale.isDestroyed() && stale.isVisible()
  const replacement = createWindow(kind)
  if (stale !== undefined && !stale.isDestroyed()) stale.destroy()
  // A window the operator had open must come back, not silently disappear.
  // The mirror re-shows itself from 'ready-to-show'; the console has no such handler
  // (it opens on the shortcut), so an open console must be restored explicitly rather
  // than silently disappearing from under the operator.
  if (kind === 'console' && wasVisible) {
    if (consoleOnMirror) void showConsoleOnMirror()
    else replacement.show()
  }
  marker('WINDOW_RECREATED', { window: kind, attempt: decision.attempt, was_visible: wasVisible })
}

function hideConsoleWindow(): void {
  consoleOnMirror = false
  const win = windows.get('console')
  if (win && !win.isDestroyed()) {
    win.hide()
  }
}

/** Restore the existing visitor window after Desktop without replacing its renderer. */
function showMirrorWindow(): boolean {
  const win = windows.get('mirror')
  if (!win || win.isDestroyed() || !placeMirrorInitially(win)) return false
  if (isDarwin) win.setSimpleFullScreen(true)
  else win.maximize()
  showMirror(win); raiseMirrorAboveMenuBar(win)
  return win.isVisible()
}

/** Reuse the existing renderer so bringing Console forward preserves unsaved edits. */
function placeConsoleOnMirror(): boolean {
  const win = windows.get('console'), mirror = windows.get('mirror')
  if (!win || win.isDestroyed() || !mirror || mirror.isDestroyed()) return false
  const display = screen.getDisplayMatching(mirror.getBounds()), area = display.workArea
  const bounds = { x: area.x + 16, y: area.y + 16,
    width: Math.max(1, area.width - 32), height: Math.max(1, area.height - 32) }
  if (win.isMinimized()) win.restore()
  if (win.isMaximized()) win.unmaximize()
  win.setBounds(bounds)
  if (isDarwin) win.setAlwaysOnTop(true, MIRROR_WINDOW_LEVEL, 1)
  else win.setAlwaysOnTop(true)
  win.show()
  if (isDarwin) app.focus({ steal: true })
  win.focus()
  const actual = win.getBounds()
  const onMirror = screen.getDisplayMatching(actual).id === display.id
  marker('CONSOLE_ON_MIRROR', { display_id: display.id, x: actual.x, y: actual.y,
    width: actual.width, height: actual.height, visible: win.isVisible(), focused: win.isFocused(),
    on_mirror: onMirror })
  return onMirror && win.isVisible()
}

/**
 * Remote desktop route: the same Console on the main (virtual) display at the normal
 * window level, so the avatar stays uncovered on the TV. The next CONSOLE press
 * places it back over the mirror.
 */
function placeConsoleOnMain(): boolean {
  const win = windows.get('console'), mirror = windows.get('mirror')
  if (!win || win.isDestroyed()) return false
  const mirrorId = mirror && !mirror.isDestroyed() ? screen.getDisplayMatching(mirror.getBounds()).id : undefined
  const display = selectConsoleMainDisplay(screen.getAllDisplays(), screen.getPrimaryDisplay().id, mirrorId)
  if (display === null) {
    marker('CONSOLE_OPEN_FAILED', { reason: 'console_main_display_missing' })
    return false
  }
  const area = display.workArea
  const bounds = { x: area.x + 16, y: area.y + 16,
    width: Math.max(1, area.width - 32), height: Math.max(1, area.height - 32) }
  if (win.isMinimized()) win.restore()
  if (win.isMaximized()) win.unmaximize()
  win.setAlwaysOnTop(false)
  win.setBounds(bounds)
  win.show()
  if (isDarwin) app.focus({ steal: true })
  win.focus()
  const actual = win.getBounds()
  const onMain = screen.getDisplayMatching(actual).id === display.id
  marker('CONSOLE_ON_MAIN', { display_id: display.id, x: actual.x, y: actual.y,
    width: actual.width, height: actual.height, visible: win.isVisible(), focused: win.isFocused(),
    on_main: onMain })
  return onMain && win.isVisible()
}

async function consoleWhenReady(): Promise<boolean> {
  if (shutdownStarted) return false
  let win = windows.get('console')
  if (!win || win.isDestroyed()) win = createWindow('console')
  const deadline = performance.now() + 10000
  while (!boot.loaded.console || !readyReported.has(win.webContents)) {
    if (shutdownStarted || win.isDestroyed() || windows.get('console') !== win || performance.now() >= deadline) {
      marker('CONSOLE_OPEN_FAILED', { reason: 'console_not_ready' })
      return false
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return true
}

async function showConsoleOnMirror(): Promise<boolean> {
  if (!await consoleWhenReady()) return false
  consoleOnMirror = true
  return placeConsoleOnMirror()
}

async function showConsoleOnMain(): Promise<boolean> {
  if (!await consoleWhenReady()) return false
  consoleOnMirror = false
  return placeConsoleOnMain()
}

function toggleConsoleWindow(): void {
  if (shutdownStarted) return
  let win = windows.get('console')
  if (win === undefined || win.isDestroyed()) {
    win = createWindow('console')
  }

  if (win.isVisible()) {
    hideConsoleWindow()
    marker('CONSOLE_TOGGLED', { visible: false })
    return
  }
  win.show()
  win.focus()
  marker('CONSOLE_TOGGLED', { visible: true })
}

function registerConsoleShortcut(): void {
  const registered = globalShortcut.register(CONSOLE_SHORTCUT, toggleConsoleWindow)
  if (registered) marker('SHORTCUT_REGISTERED', { accelerator: CONSOLE_SHORTCUT })
  else marker('SHORTCUT_REGISTER_FAILED', { accelerator: CONSOLE_SHORTCUT, reason: 'accelerator_unavailable' })
  const menu = Menu.getApplicationMenu()
  if (menu) {
    const view = menu.items.find(item => item.role === 'viewMenu' || item.label === 'View')?.submenu
    const item = new MenuItem({ label: 'Magic Mirror Console', click: toggleConsoleWindow })
    if (view) view.append(item)
    else { const submenu = new Menu(); submenu.append(item); menu.append(new MenuItem({ label: 'Console', submenu })) }
    Menu.setApplicationMenu(menu)
  }
}

/** Logs a final marker and exits once it has reached the pipe — the exit code is the contract. */
function exitWithMarker(name: string, fields: MarkerFields, code: number): void {
  if (requestedExitCode !== null) return
  requestedExitCode = code
  stopMainLiveness?.()
  shutdownStarted = true
  let exited = false
  const quit = (): void => {
    if (exited) return
    exited = true
    // Cleanup is bounded; launchd remains the only process restart owner.
    const deadline = setTimeout(() => app.exit(code), 15_000)
    stopQuitResources()
    void shutdownBootRuntime().then(() => {
      clearTimeout(deadline)
      if (code === 1) {
        app.exit(1)
        return
      }
      app.exit(code)
    })
  }
  try { process.stdout.write(formatMarker(name, fields), quit) } catch { quit() }
  setTimeout(quit, EXIT_FLUSH_TIMEOUT_MS)
}

function fatalMainFailure(reason: string): void {
  if (shutdownStarted) {
    reportMainDegradation('app', 'shutdown_failure', reason)
    return
  }
  try { bootRuntime?.telemetry.emit({ module: 'app', event: 'main_process_failed',
    status: 'failed', reason, source: 'runtime' }) } catch { /* Metadata sink cannot gate fatal exit. */ }
  exitWithMarker('APP_EXIT', { code: 1, reason }, 1)
}
function reportMainDegradation(module: ModuleId, event: string, reason: string): void {
  try {
    if (bootRuntime) bootRuntime.telemetry.emit({ module, event, status: 'degraded', reason, source: 'runtime' })
    else marker('RUNTIME_DEGRADED', { module, event, reason })
  } catch { /* Diagnostics cannot turn an adapter failure into a fatal rejection. */ }
}
function stopScenes(input?: { preserveSleepingMedia?: boolean }): Promise<void> {
  return Promise.resolve().then(() => sceneRuntimeControl?.stopAll(input)).then(() => undefined)
    .catch(() => reportMainDegradation('app', 'scene_cleanup_failed', 'scene_cleanup_rejected'))
}
// Never log raw thrown values: they may contain conversation or credential data.
process.on('uncaughtException', () => fatalMainFailure('main_uncaught_exception'))
process.on('unhandledRejection', () => fatalMainFailure('main_unhandled_rejection'))
// Keep the listener installed: a second TERM must not restore the OS default
// signal exit, which launchd interprets as a request to restart.
function handleOperatorStop(): void {
  operatorLoop?.clearIntent()
  if (!shutdownStarted) exitWithMarker('APP_EXIT', { code: 0, reason: 'operator_stop' }, 0)
}
process.on('SIGTERM', handleOperatorStop)

function finishSmokeRun(): void {
  const verdict = evaluateSmoke(boot)
  const snapshot = bootRuntime?.snapshot()
  exitWithMarker(
    'SMOKE_RESULT',
    {
      exit: verdict.exitCode,
      reason: verdict.reason,
      lifecycle: snapshot?.lifecycle ?? 'starting',
      config_status: snapshot?.modules.config ?? 'failed',
      maintenance_code: snapshot?.maintenance?.code ?? 'none',
    },
    verdict.exitCode,
  )
}

function finishPhase1LiveSmoke(result: Phase1LiveSmokeResult): void {
  exitWithMarker(
    'PHASE1_LIVE_RESULT',
    {
      status: result.status,
      exit: result.exit,
      stage: result.stage,
      reason: result.reason,
      duration_ms: result.duration_ms,
      model_availability: result.modelAvailability,
      provenance: result.provenance,
    },
    result.exit,
  )
}

function startPhase4QaIfReady(runtime: BootRuntime): void {
  if (
    !phase4QaEnabled
    || phase4QaStarted
    || !phase4QaReadyKinds.has('mirror')
    || !phase4QaReadyKinds.has('console')
  ) return
  const mirror = windows.get('mirror')
  const consoleWindow = windows.get('console')
  const outputDir = process.env['MIRROR_PHASE4_QA_OUTPUT_DIR']
  if (
    mirror === undefined
    || consoleWindow === undefined
    || outputDir === undefined
    || !isAbsolute(outputDir)
  ) {
    exitWithMarker('PHASE4_QA_RESULT', { status: 'failed', reason: 'phase4_qa_config_invalid' }, 2)
    return
  }
  const editorOnly = process.env['MIRROR_PHASE4_QA_EDITOR'] === '1'
  if (!editorOnly && !mirror.isVisible()) return
  phase4QaStarted = true
  const displays = screen.getAllDisplays()
  const portrait = selectMirrorDisplay(displays, screen.getPrimaryDisplay().id)
  const mirrorDisplay = screen.getDisplayMatching(mirror.getBounds())
  for (const display of displays) marker('PHASE4_QA_DISPLAY_CANDIDATE', {
    display: display.id, width: display.bounds.width, height: display.bounds.height,
    mirror: display.id === mirrorDisplay.id ? 'yes' : 'no',
  })
  const ravenConversation = process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1'
  const reviewUi = process.env['MIRROR_REVIEW_UI_QA'] === '1'
  const mediaFunctional = ravenConversation || reviewUi || process.env['MIRROR_MEDIA_SKILL_QA'] === '1' && process.env['MIRROR_MEDIA_SKILL_QA_FUNCTIONAL'] === '1'
  if (!editorOnly && !mediaFunctional && (portrait === null || portrait.bounds.height <= portrait.bounds.width || mirrorDisplay.id !== portrait.id)) {
    exitWithMarker('PHASE4_QA_RESULT', { status: 'failed', reason: 'phase4_qa_portrait_display_required' }, 2)
    return
  }
  const consoleDisplay = displays.find(display => display.id !== portrait?.id && display.id === screen.getPrimaryDisplay().id)
    ?? displays.find(display => display.id !== portrait?.id)
  if (consoleDisplay !== undefined) {
    const area = consoleDisplay.workArea
    consoleWindow.setBounds({ x: area.x, y: area.y, width: Math.min(1100, area.width), height: Math.min(900, area.height) })
  }
  consoleWindow.show()
  marker('PHASE4_QA_DISPLAY', { display_count: displays.length, mirror_display: portrait?.id ?? 0,
    width: portrait?.bounds.width ?? 0, height: portrait?.bounds.height ?? 0, scale_factor: portrait?.scaleFactor ?? 1,
    console_display: consoleDisplay?.id ?? 0, status: editorOnly ? 'mirror_not_executed' : mediaFunctional ? 'functional_only_portrait_not_verified' : 'portrait_verified' })
  if (process.env['MIRROR_PHASE4_QA_MANUAL'] === '1') {
    marker('PHASE4_QA_MANUAL', { status: 'ready', evidence: 'not_executed' })
    return
  }
  const evidence: Record<string, unknown>[] = []
  const finish = async (result: MarkerFields, code: number): Promise<void> => {
    try {
      await writeFile(join(outputDir, '..', 'evidence.json'), JSON.stringify({
        platform: process.platform,
        mode: reviewUi ? 'review_ui' : ravenConversation ? 'raven_conversation' : mediaFunctional ? 'media_skill_functional' : process.env['MIRROR_PHASE4_QA_CUBISM'] === '1' ? 'cubism' : editorOnly ? 'editor' : process.env['MIRROR_PHASE4_QA_CONSOLE'] === '1' ? 'console' : 'avatar_scenes',
        live: process.env['MIRROR_PHASE4_QA_LIVE'] === '1',
        display: { count: displays.length, mirror: portrait?.id, width: portrait?.bounds.width,
          height: portrait?.bounds.height, verified: !editorOnly && !mediaFunctional, console: consoleDisplay?.id },
        result, evidence,
        humanAcceptance: 'not_executed', physicalHardware: 'not_executed',
      }, null, 2))
      exitWithMarker('PHASE4_QA_RESULT', result, code)
    } catch {
      exitWithMarker('PHASE4_QA_RESULT', { status: 'failed', reason: 'phase4_qa_evidence_write_failed' }, 2)
    }
  }
  void runPhase4Qa({
    wakeOwner: () => wakeSupervisor,
    runtime,
    mirror,
    console: consoleWindow,
    outputDir,
    musicOnly: process.env['MIRROR_PHASE4_QA_MUSIC_ONLY'] === '1',
    live: process.env['MIRROR_PHASE4_QA_LIVE'] === '1',
    lifecycleLive: process.env['MIRROR_PHASE4_QA_LIFECYCLE_LIVE'] === '1',
    consoleOnly: process.env['MIRROR_PHASE4_QA_CONSOLE'] === '1',
    editorOnly,
    cubismOnly: process.env['MIRROR_PHASE4_QA_CUBISM'] === '1',
    memoryPipeline: memoryPipelineQa,
    memoryLearningSettled: memoryLearningSettledQa,
    musicDownloads: musicDownloadsQa,
    onEvidence: (step) => { evidence.push({ ...step }); marker('PHASE4_QA_STEP', { ...step }) },
  }).then((result) => {
    return finish({
      status: 'passed',
      motion_count: result.motionCount,
      expression_count: result.expressionCount,
      scene_count: result.sceneCount,
      visual_count: result.visualCount,
      screenshot_count: result.screenshotCount,
      music_analyser: result.musicAnalyser,
      console_check_count: result.consoleCheckCount ?? 0,
    }, 0)
  }).catch((error: unknown) => {
    const reason = error instanceof Error && /^phase4_qa_[a-z_]+$/.test(error.message)
      ? error.message
      : 'phase4_qa_failed'
    return finish({ status: 'failed', reason }, 2)
  })
}

function emitDisplaySleepMetadata(
  telemetry: BootRuntime['telemetry'],
  event: DisplaySleepBlockerEvent,
): void {
  const metadata: Parameters<typeof telemetry.emit>[0] = {
    module: 'app',
    event: `display_sleep_blocker_${event.action}`,
    status: event.status === 'degraded' ? 'degraded' : event.status === 'not_started' ? 'info' : 'success',
    source: 'runtime',
  }
  if (event.reason !== undefined) metadata.reason = event.reason
  try {
    telemetry.emit(metadata)
  } catch {
    // A diagnostic sink failure cannot gate blocker startup or clean quit.
  }
}

function createDeferredCredentialEventSink(): {
  readonly sink: ClientSecretBrokerEventSink
  readonly install: (target: ClientSecretBrokerEventSink) => void
} {
  let target: ClientSecretBrokerEventSink | null = null
  const pending: Parameters<ClientSecretBrokerEventSink['emit']>[0][] = []

  return {
    sink: {
      emit(event) {
        if (target === null) {
          pending.push(event)
          return
        }
        try {
          target.emit(event)
        } catch {
          // Credential diagnostics remain metadata-only and cannot gate a request.
        }
      },
    },
    install(nextTarget) {
      target = nextTarget
      while (pending.length > 0) {
        const event = pending.shift()
        if (event === undefined) continue
        try {
          target.emit(event)
        } catch {
          // A telemetry sink failure cannot expose or block credential handling.
        }
      }
    },
  }
}

void app.whenReady().then(async () => {
  // Electron installs its POSIX shutdown handler after loading Main. Re-arm
  // Node's persistent handler now; otherwise its native second-TERM default
  // can terminate cleanup and make launchd restart an intentional stop.
  process.removeListener('SIGTERM', handleOperatorStop)
  process.on('SIGTERM', handleOperatorStop)
  stopMainLiveness = startMainLiveness(() => fatalMainFailure('main_liveness_worker_failed'))
  if (!phase0UserDataPath.ok) {
    exitWithMarker('SMOKE_CONFIG_INVALID', { reason: 'phase0_user_data_isolation_invalid' }, 2)
    return
  }

  marker('MAIN_READY', {
    electron: process.versions.electron,
    platform: process.platform,
    smoke: smokeMode.kind
  })

  if (smokeMode.kind === 'invalid') {
    exitWithMarker('SMOKE_CONFIG_INVALID', { raw: smokeMode.raw, reason: 'mirror_smoke_ms_not_a_positive_number' }, 2)
    return
  }

  const deferredCredentialEvents = createDeferredCredentialEventSink()
  const mediaFolders = new MediaFolders(join(app.getPath('userData'), 'media-folders.json'),
    process.platform === 'darwin' ? createMacMediaFilePreparer(app.isPackaged
      ? join(process.resourcesPath, 'app.asar.unpacked/out/native/media-file-prepare')
      : join(app.getAppPath(), 'out/native/media-file-prepare'), join(app.getPath('userData'), 'media-cache-v1'), reason => {
        runtime.telemetry.emit({ module: 'avatar', event: 'media_file_preparation',
          status: reason.endsWith('_failed') ? 'degraded' : 'info', reason, source: 'runtime' })
      }) : undefined)
  const mediaFoldersReady = mediaFolders.load()
    .catch(() => reportMainDegradation('avatar', 'media_folders', 'media_folder_load_failed'))
  initializeAudioPreferences(join(app.getPath('userData'), 'audio-devices.json'))
  const credentialSource = createEnvironmentCredentialSource()
  let voicePreview: VoicePreviewLease | undefined
  const clientSecretBroker = createClientSecretBroker({
    credentialStore: credentialSource,
    events: deferredCredentialEvents.sink,
  })
  const bounded = async <T>(operation: Promise<T>, ms: number): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined
    try { return await Promise.race([operation, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error('operator_loop_operation_timeout')), ms) })]) }
    finally { clearTimeout(timer) }
  }
  const mirrorMode = createMirrorMode({ path: join(app.getPath('userData'), 'mirror-mode.json'), report: reason => marker('MIRROR_MODE', { reason }) })
  const musicPrepare = createMacMediaFilePreparer(app.isPackaged
    ? join(process.resourcesPath, 'app.asar.unpacked/out/native/media-file-prepare')
    : join(app.getAppPath(), 'out/native/media-file-prepare'), join(app.getPath('userData'), 'music-loop-cache-v1'), undefined,
    { deadlineSeconds: musicPrepareDeadlineSeconds })
  musicLoop = createMusicLoop({
    executable: app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked/out/native/music-loop') : join(app.getAppPath(), 'out/native/music-loop'),
    sharedRoot: async () => { await mediaFoldersReady; return mediaFolders.view().shared?.path },
    prepare: async (path, size, mtime, signal) => {
      if (musicDownloadsQa?.paused) {
        musicDownloadsQa.waiting++
        try { while (musicDownloadsQa.paused) await wait(50, undefined, { signal }) }
        finally { musicDownloadsQa.waiting-- }
      }
      return musicPrepare(path, size, mtime, signal)
    },
    cached: musicPrepare.cached,
    isLocal: musicPrepare.isLocal,
    state: (status, pending, oversized) => operatorLoop?.musicState(status, pending, oversized),
    ...(phase4QaEnabled ? { gain: 0.01 } : {}),
    report: (reason, details) => {
      marker('MUSIC_LOOP', { reason, ...details })
      if (musicDownloadsQa && reason === 'operator_loop_music_playing') {
        musicDownloadsQa.played++; musicDownloadsQa.lastTrack = details?.track ?? 0
      }
    },
    failed: reason => operatorLoop?.musicFailed(reason),
    resyncGapMs: () => operatorLoop ? musicResyncGapMs(operatorLoop.view().settings, airfoilActive?.() ?? false) : 0,
    subfolder: () => musicFolder,
  })
  // The Stream Deck plugin titles its three folder keys from this file (names only, no paths).
  // QA keeps its fixture folders in its own profile, never on the venue's keys.
  const musicFoldersFile = phase4QaEnabled ? join(app.getPath('userData'), 'music-folders.json')
    : join(app.getPath('home'), 'Library/Caches/MagicMirror/music-folders.json')
  const musicFoldersState = async () => ({ version: 1, folders: (await musicSubfolders(mediaFolders.view().shared?.path)).slice(0, 3),
    active: musicFolder ?? null, playing: !!operatorLoop?.isMusicMode() })
  const publishMusicFolders = async (state?: Record<string, unknown>) => {
    try {
      await mkdir(dirname(musicFoldersFile), { recursive: true, mode: 0o700 })
      await writeFile(musicFoldersFile + '.tmp', JSON.stringify(state ?? await musicFoldersState()), { mode: 0o600 })
      await rename(musicFoldersFile + '.tmp', musicFoldersFile)
    } catch { marker('MUSIC_LOOP', { reason: 'operator_loop_music_folders_unpublished' }) }
  }
  app.once('will-quit', () => {
    try {
      const saved = JSON.parse(readFileSync(musicFoldersFile, 'utf8'))
      writeFileSync(musicFoldersFile, JSON.stringify({ ...saved, active: null, playing: false }), { mode: 0o600 })
    } catch { /* No folder keys were published. */ }
  })
  /** Folder key: check the folder first, so an unreadable or empty one keeps the current music.
   * Pressed again while its folder already plays or prepares, it keeps the song (owner
   * 2026-11-14: a repeated press must not restart at the first song). */
  const selectMusicFolder = async (slot: number): Promise<boolean> => {
    let restart = true
    try {
      const shared = (await mediaFoldersReady, mediaFolders.view().shared?.path)
      const name = (await musicSubfolders(shared))[slot - 1]
      if (!name) throw Error('operator_loop_music_folder_missing')
      await musicLoopFiles(shared, 'MusicLoop', () => {}, name)
      restart = !(musicFolder === name && operatorLoop!.isMusicMode()
        && ['playing', 'preparing'].includes(operatorLoop!.view().snapshot.status))
      if (!restart) marker('MUSIC_LOOP', { reason: 'operator_loop_music_folder_kept' })
      musicFolder = name
    } catch (error) {
      const reason = error instanceof Error && /^operator_loop_music_[a-z_]+$/.test(error.message) ? error.message : 'operator_loop_music_folder_unavailable'
      marker('MUSIC_LOOP', { reason })
      runtime.telemetry.emit({ module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason })
      return false
    }
    return operatorLoop!.music(restart)
  }
  let welcomeWait: { generation: number; signal: AbortSignal; claimed: boolean; finish(completed: boolean): void; clipKey?: string } | undefined
  const danceWelcomeClips = createDanceWelcomeClips(join(app.getPath('userData'), 'dance-welcome-v1'))
  danceFloor = createDanceFloor({
    directory: app.getPath('userData'),
    executable: app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked/out/native/music-loop') : join(app.getAppPath(), 'out/native/music-loop'),
    analyser: app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked/out/native/dance-analysis') : join(app.getAppPath(), 'out/native/dance-analysis'),
    sharedRoot: async () => { await mediaFoldersReady; return mediaFolders.view().shared?.path },
    prepare: musicPrepare, cached: musicPrepare.cached, isLocal: musicPrepare.isLocal,
    qa: phase4QaEnabled,
    report: (reason, details) => marker('DANCE_FLOOR', { reason, ...details }),
    failed: reason => operatorLoop?.danceFailed(reason),
    publish: frame => {
      const win = windows.get('mirror')
      if (win && !win.isDestroyed()) win.webContents.send('mirror:dance-frame', frame)
    },
    welcome: (generation, signal) => new Promise<void>(resolveWelcome => {
      const finish = (completed: boolean) => {
        clearTimeout(timer); signal.removeEventListener('abort', abort)
        if (welcomeWait?.generation === generation) welcomeWait = undefined
        marker('DANCE_FLOOR', { reason: completed ? 'dance_welcome_finished' : 'dance_welcome_cancelled' }); resolveWelcome()
      }
      const abort = () => finish(false), timer = setTimeout(abort, 25000)
      welcomeWait = { generation, signal, claimed: false, finish }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    }),
  })
  let danceSpeakerResetFailed = false
  operatorLoop = createOperatorLoop({
    path: join(app.getPath('userData'), 'operator-loop.json'),
    music: musicLoop,
    dance: danceFloor,
    routeReady: () => musicRouteReady?.() ?? Promise.resolve(),
    // Leaving Dance by any path resets every speaker to its normal level once; QA keeps its 1% hold.
    ...(isDarwin && !phase4QaEnabled ? { resetSpeakers: () => new Promise<void>((done, reject) => execFile(join(app.getPath('home'), 'Library/Application Support/MagicMirror/ops/stop-state'),
      ['--reset-output'], { timeout: 5000 }, error => {
        danceSpeakerResetFailed = !!error
        if (!error) { done(); return }
        reportMainDegradation('audio', 'speaker_levels', 'operator_loop_dance_volume_restore_failed'); reject(Error('operator_loop_dance_volume_restore_failed'))
      })) } : {}),
    validate: async settings => {
      await mediaFoldersReady
      await bounded(mediaFolders.refresh(), 12000)
      const shared = mediaFolders.resources()
      const selected = [{ id: settings.videoId, kind: 'video' }, ...(settings.audioMode === 'separate' ? [{ id: settings.audioId, kind: 'music' }] : [])]
      // A cold cloud file may download for its size-scaled deadline; Return to Avatar abandons the wait.
      return (await Promise.all(selected.map(async file => shared.some(entry => entry.assetId === file.id && entry.kind === file.kind)
        && !!await bounded(mediaFolders.resolve(file.id), mediaFolders.preparationBudgetMs(file.id))))).every(Boolean)
    },
    suspendAvatar: async () => {
      voicePreview?.preempt('operator_loop_active')
      await wakeCalibration?.stop(false)
      // In-flight configuration must also see the new intent before release.
      await wakeConfigurationTask
      cameraTracking?.update('dormant', mirrorRendererReady)
      await bounded(cameraTracking?.released() ?? Promise.resolve(), 5000)
      await stopScenes()
      await runtime.suspendForOperatorLoop?.()
      await bounded(new Promise<void>(resolve => {
        const quiet = () => !['active', 'activating', 'suspending'].includes(runtime.snapshot().lifecycle)
        if (quiet()) { resolve(); return }
        const subscription = runtime.subscribe(() => { if (quiet()) { subscription.unsubscribe(); resolve() } })
        setTimeout(() => subscription.unsubscribe(), 16000).unref()
      }), 16000)
      const result = await wakeSupervisor?.release()
      // A released worker stays alive with no input stream. microphoneUnowned()
      // means the entire child has exited, not that release failed.
      if (result && result.status !== 'success') throw Error('operator_loop_microphone_release_failed')
      refreshJabraMusic?.()
      marker('OPERATOR_LOOP', { reason: 'operator_loop_inputs_released', wake: wakeSupervisor?.snapshot().status ?? 'not_configured',
        lifecycle: runtime.snapshot().lifecycle, camera: 'released' })
    },
    resumeAvatar: async () => {
      await configureWakeRuntime(runtime)
      refreshJabraMusic?.()
      if (!wakeInputSuspended() && ['dormant', 'offlineLoop'].includes(runtime.snapshot().lifecycle)) {
        const result = await wakeSupervisor?.acquire()
        if (result?.status === 'failed') marker('OPERATOR_LOOP', { reason: 'operator_loop_wake_restore_failed' })
      }
      if (runtime.snapshot().lifecycle === 'offlineLoop') runtime.scheduleRecoveryProbes()
    },
    publish: snapshot => {
      const win = windows.get('mirror')
      if (win && !win.isDestroyed()) win.webContents.send('mirror:operator-loop', snapshot)
    },
    report: reason => marker('OPERATOR_LOOP', { reason }),
    smoothness: (wraps, dropped) => marker('OPERATOR_LOOP', { reason: 'operator_loop_wrapped', wraps, dropped }),
  })
  const wakeDefaults = new Map<string, Promise<import('../shared/console-types').ConsoleWakeTuningDefaults | null>>()

  const runtime: BootRuntime = bootSequence({
    operatorLoopActive: () => operatorLoop?.isInputSuspended() ?? false,
    mirrorModeForSession: identity => mirrorMode.sessionMode(identity),
    currentMirrorMode: () => mirrorMode.get(),
    ...(phase4QaEnabled && ['baseline', 'trimmed', 'merged', 'focused'].includes(process.env['MIRROR_QA_PROMPT_VARIANT'] ?? '')
      ? { qaPromptVariant: process.env['MIRROR_QA_PROMPT_VARIANT'] as 'baseline' | 'trimmed' | 'merged' | 'focused' } : {}),
    getFolderMedia: avatarId => mediaFolders.resources(avatarId),
    // Synthetic QA has no provider session to deliver MEDIA_CLOSED.
    completeSleepForDemo: phase4QaEnabled && process.env['MIRROR_PHASE4_QA_LIVE'] !== '1',
    appVersion: app.getVersion(),
    buildCommit: process.env['MIRROR_BUILD_COMMIT'] ?? 'development',
    isPackaged: app.isPackaged,
    developerModeOverride: process.env['MIRROR_DEVELOPER_MODE'],
    telemetryDirectory: join(app.getPath('userData'), 'telemetry'),
    configDir: join(app.getPath('userData'), 'config'),
    defaultConfigPath: app.isPackaged
      ? join(process.resourcesPath, 'config', 'default.json')
      : join(app.getAppPath(), 'resources', 'config', 'default.json'),
    sqlitePath: join(app.getPath('userData'), 'mirror.sqlite'),
    offlineLoopAssetPath: resolveOfflineLoopAssetPath(),
    clientSecretBroker,
    onFatalFailure: fatalMainFailure,
    rebuildWakeOwner: () => {
      if (wakeInputSuspended()) return Promise.resolve({ status: 'success', reason: wakeSuspendedForMedia ? 'media_no_microphone' : 'operator_loop_no_microphone' })
      if (wakeOwnerRebuild) return wakeOwnerRebuild
      const rebuilding = (async (): Promise<WakeSupervisorResult> => {
        await wakeCalibration?.stop(false)
        if (!wakeSupervisor) return { status: 'success', reason: 'wake_microphone_not_configured' }
        const wake = await runtime.getPublishedWakeConfigForRuntime()
        const loaded = await loadWakeModelPackage({ rootDirectory: wakeModelRoot(), wake,
          platform: `${process.platform}-${process.arch}`, customKeywordsDirectory: join(app.getPath('userData'), 'wake-keywords'),
          forceCustomKeywords: wakeTuningIsActive(wake) })
        if (!loaded.ok) return { status: 'failed', reason: loaded.reason }
        if (wakeInputSuspended()) return { status: 'success', reason: wakeSuspendedForMedia ? 'media_no_microphone' : 'operator_loop_no_microphone' }
        return wakeSupervisor.restart({ package: createWakeWorkerPackage(loaded, wake) })
      })().finally(() => { wakeOwnerRebuild = null })
      wakeOwnerRebuild = rebuilding
      return rebuilding
    },
    wakeMicrophoneHandoff: {
      release: async () => {
        const calibration = await wakeCalibration?.stop(false)
        if (calibration?.status === 'failed') return { status: 'failed' as const, reason: 'wake_calibration_restore_failed' }
        return wakeSupervisor?.release() ?? { status: 'success' as const, reason: 'wake_microphone_not_configured' }
      },
      acquire: async () => {
        if (wakeInputSuspended()) return { status: 'success' as const, reason: wakeSuspendedForMedia ? 'media_no_microphone' : 'operator_loop_no_microphone' }
        await wakeOwnerRebuild
        const calibration = await wakeCalibration?.stop(false)
        if (shutdownStarted || calibration?.status === 'failed') return { status: 'failed' as const, reason: 'wake_microphone_acquire_cancelled' }
        if (wakeInputSuspended()) return { status: 'success' as const, reason: wakeSuspendedForMedia ? 'media_no_microphone' : 'operator_loop_no_microphone' }
        if (!wakeSupervisor) return { status: 'degraded' as const, reason: 'wake_microphone_not_configured' }
        const result = await wakeSupervisor.acquire()
        return result.status === 'failed' && (wakeSupervisor.microphoneUnowned() || isWakeMicrophoneDeviceUnavailable(result.reason))
          ? { status: 'degraded' as const, reason: result.reason } : result
      },
    },
    onWakeConfigChanged: () => configureWakeRuntime(runtime),
    getWakeTuningDefaults: wake => {
      const key = JSON.stringify(wake)
      const cached = wakeDefaults.get(key)
      if (cached) return cached
      const result = (async () => {
        const loaded = await loadWakeModelPackage({ rootDirectory: wakeModelRoot(), wake,
          platform: `${process.platform}-${process.arch}`,
          customKeywordsDirectory: join(app.getPath('userData'), 'wake-keywords'),
        })
        if (!loaded.ok) return null
        const defaults = createWakeWorkerPackage(loaded, wake).tuning
        return { packageId: loaded.manifest.packageId, threshold: defaults.threshold!, score: defaults.score!,
          numTrailingBlanks: defaults.numTrailingBlanks ?? 1 }
      })().then(defaults => {
        if (defaults === null && wakeDefaults.get(key) === result) wakeDefaults.delete(key)
        return defaults
      }, error => {
        if (wakeDefaults.get(key) === result) wakeDefaults.delete(key)
        throw error
      })
      wakeDefaults.set(key, result)
      if (wakeDefaults.size > 16) wakeDefaults.delete(wakeDefaults.keys().next().value!)
      return result
    },
    validateWakeConfig: async (wake, tuning) => {
      const result = await loadWakeModelPackage({
        rootDirectory: wakeModelRoot(),
        wake,
        platform: `${process.platform}-${process.arch}`,
        customKeywordsDirectory: join(app.getPath('userData'), 'wake-keywords'),
        forceCustomKeywords: tuning?.enabled === true && tuning.phrase === wake.phrase,
      })
      if (!result.ok) runtime.telemetry.emit({ module: 'wake', event: 'wake_phrase_validation_failed',
        status: 'failed', reason: result.reason, source: 'runtime' })
      return result.ok
    },
    validateSceneAssets: async (config) => {
      for (const model of config.avatarCatalog?.models ?? []) {
        if (!(await verifyAvatarModel(model, join(app.getPath('userData'), 'assets', 'avatars')))) return false
      }
      for (const asset of config.visualAssets) {
        await verifyManagedVisualAsset({ asset, storageDir: join(app.getPath('userData'), 'assets', 'visual') })
      }
      return true
    },
    dispatchRealtimeRuntimeCommand: (command) => {
      if (command.operation === 'start') voicePreview?.preempt()
      return dispatchMirrorRealtimeRuntimeCommand(command, windows)
    },
  })
  deferredCredentialEvents.install(runtime.telemetry)
  let lastFolderHealth = ''
  const reportFolderHealth = () => {
    const status = mediaFolders.health()
    if (status === lastFolderHealth) return
    lastFolderHealth = status
    runtime.telemetry.emit({ module: 'avatar', event: 'media_folders', source: 'runtime',
      status: status === 'ready' ? 'success' : 'degraded', reason: `media_folder_index_${status}` })
  }
  void mediaFoldersReady.then(reportFolderHealth)
    .catch(() => reportMainDegradation('avatar', 'media_folders', 'media_folder_status_failed'))
  let refreshingFolders = false
  const folderTimer = setInterval(() => {
    if (refreshingFolders || !['dormant', 'offlineLoop'].includes(runtime.snapshot().lifecycle) || shutdownStarted) return
    refreshingFolders = true
    void mediaFoldersReady.then(() => mediaFolders.refresh()).then(reportFolderHealth).catch(() => runtime.telemetry.emit({ module: 'avatar', event: 'media_folders',
      source: 'runtime', status: 'degraded', reason: 'media_folder_refresh_failed' })).finally(() => { refreshingFolders = false })
  }, 30000)
  folderTimer.unref()
  app.once('before-quit', () => clearInterval(folderTimer))
  bootRuntime = runtime
  wakeCalibration = createWakeCalibration({
    supervisor: () => wakeSupervisor,
    canListen: () => runtime.snapshot().lifecycle === 'dormant' || runtime.snapshot().lifecycle === 'offlineLoop',
    load: async settings => {
      // Testing an unsaved avatar is safe: settings are temporary and cannot publish.
      const published = await runtime.getPublishedWakeConfigForRuntime()
      const wake = { ...published, phrase: settings.phrase, tuning: { enabled: true, phrase: settings.phrase,
        threshold: settings.threshold, score: settings.score, numTrailingBlanks: settings.numTrailingBlanks } }
      const loaded = await loadWakeModelPackage({ rootDirectory: wakeModelRoot(), wake,
        platform: `${process.platform}-${process.arch}`, forceCustomKeywords: true,
        customKeywordsDirectory: join(app.getPath('userData'), 'wake-keywords') })
      if (!loaded.ok) throw new Error(loaded.reason)
      return createWakeWorkerPackage(loaded, wake)
    },
  })
  void runtime.ready.then(() => runtime.telemetry.emit({ module: 'avatar', event: 'video_decode_policy',
    status: 'info', reason: videoDecodingReason, source: 'runtime' }))
    .catch(() => reportMainDegradation('avatar', 'video_decode_policy', 'video_decode_status_failed'))
  const visualStorageDir = join(app.getPath('userData'), 'assets', 'visual')
  const visualAssetManager = createVisualAssetManager({ storageDir: visualStorageDir })
  const verifyPlaybackVisual = createVisualPlaybackVerifier()
  // Imported-but-unsaved assets can be previewed without publishing the draft.
  const importedPreviews = new Map<string, ImportedMedia>()
  const importedModels = new Map<string, AvatarModel>()
  const avatarStorageDir = join(app.getPath('userData'), 'assets', 'avatars')
  const rememberPreview = <T extends ImportedMedia>(asset: T): T => {
    importedPreviews.delete(asset.id); importedPreviews.set(asset.id, asset)
    if (importedPreviews.size > 512) importedPreviews.delete(importedPreviews.keys().next().value!)
    return asset
  }
  const visualAssetReady = visualAssetManager.initialize().catch(() => {
    runtime.telemetry.emit({
      module: 'avatar',
      event: 'visual_asset_storage_unavailable',
      status: 'degraded',
      reason: 'cause=pending_cleanup_failed',
      source: 'runtime',
    })
  })
  void configureWakeRuntime(runtime)
  // Interactive Studio listens for its own wake phrase; each switch reloads the wake listener.
  mirrorMode.subscribe((mode, previous) => {
    // Console and button switches both arm the next call before wake can resume.
    jabraVoiceLevel?.arm()
    // Magic Mirror uses a dedicated tool set. End the old visit before listening again.
    void (async () => {
      if ((mode === 'magic' || previous === 'magic') && ['active', 'activating'].includes(runtime.snapshot().lifecycle)) {
        await runtime.suspendForOperatorLoop?.()
      }
      await configureWakeRuntime(runtime)
    })().catch(() => marker('MIRROR_MODE', { reason: 'mirror_mode_transition_failed' }))
  })
  void configureAvatarRuntime(runtime)
    .catch(() => reportMainDegradation('avatar', 'avatar_configuration_failed', 'avatar_config_refresh_failed'))

  displaySleepBlocker = createDisplaySleepBlocker(
    {
      start: (type) => powerSaveBlocker.start(type),
      isStarted: (id) => powerSaveBlocker.isStarted(id),
      stop: (id) => powerSaveBlocker.stop(id),
    },
    (event) => emitDisplaySleepMetadata(runtime.telemetry, event),
  )
  displaySleepBlocker.start()

  app.on('render-process-gone', (_event, contents, details) => onRenderProcessGone(contents, details))

  ipcMain.handle('mirror:get-operator-loop', (event, ...args) => {
    if (!authorizeSender(event, 'mirror', windows).ok || args.length) throw Error('operator_loop_request_rejected')
    return operatorLoop!.view().snapshot
  })
  ipcMain.on('mirror:report-operator-loop', (event, ...args) => {
    const report = args.length === 1 ? parseOperatorLoopReport(args[0]) : null
    if (!authorizeSender(event, 'mirror', windows).ok || !report) {
      marker('OPERATOR_LOOP', { reason: 'operator_loop_report_rejected' }); return
    }
    operatorLoop!.report(report)
  })
  ipcMain.handle('mirror:get-dance-frame', event => authorizeSender(event, 'mirror', windows).ok ? danceFloor!.view().frame : null)
  ipcMain.handle('mirror:dance-welcome', async (event, generation): Promise<DanceWelcomeBundle | null> => {
    const current = welcomeWait
    if (!authorizeSender(event, 'mirror', windows).ok || !current || current.generation !== generation || current.claimed
      || operatorLoop?.view().snapshot.mode !== 'dance' || current.signal.aborted) return null
    current.claimed = true
    try {
      const published = await runtime.getPublishedSessionModelSnapshotForDiagnostics()
      const snapshot = published.realtimeDialogue === LIVE_CONFIG.model
        ? Object.freeze({ ...published, realtimeDialogue: LIVE_CONFIG.cueModel }) : published
      const config = await runtime.getPublishedSceneConfigForRuntime()
      const avatar = config.avatarCatalog?.avatars.find(a => a.id === config.avatarCatalog?.activeAvatarId)
      if (!avatar || welcomeWait !== current) return null
      const language = danceFloor!.welcomeLanguage()
      const bundle = { generation, snapshot, avatar: { name: avatar.name, personality: avatar.personality, speakingStyle: avatar.speakingStyle }, language }
      // The saved clip is replayed; the provider is asked only when the line, voice or persona changed.
      const key = welcomeClipKey([language, danceWelcomeLine(language), snapshot.realtimeDialogue, snapshot.voice, String(snapshot.voiceSpeed ?? ''),
        avatar.name, avatar.personality, avatar.speakingStyle, REALTIME_PROMPTS.version, REALTIME_PROMPTS.performance])
      const clip = await danceWelcomeClips.read(key)
      if (welcomeWait !== current || current.signal.aborted || operatorLoop?.view().snapshot.mode !== 'dance') return null
      if (clip) return { ...bundle, clip }
      marker('DANCE_FLOOR', { reason: 'dance_welcome_recording' })
      const secret = await clientSecretBroker.issue({ modelId: snapshot.realtimeDialogue, signal: current.signal })
      if (welcomeWait !== current || current.signal.aborted || operatorLoop?.view().snapshot.mode !== 'dance') return null
      current.clipKey = key
      return { ...bundle, clientSecret: secret.value }
    } catch { marker('DANCE_FLOOR', { reason: 'dance_welcome_unavailable' }); return null }
  })
  ipcMain.on('mirror:dance-welcome-clip', (event, generation, clip) => {
    const current = welcomeWait, key = current?.clipKey
    if (!authorizeSender(event, 'mirror', windows).ok || !current || current.generation !== generation || !key) return
    current.clipKey = undefined
    void danceWelcomeClips.save(key, clip).then(saved => marker('DANCE_FLOOR', saved
      ? { reason: 'dance_welcome_clip_saved', bytes: (clip as Uint8Array).byteLength } : { reason: 'dance_welcome_clip_rejected' }),
      () => marker('DANCE_FLOOR', { reason: 'dance_welcome_clip_save_failed' }))
  })
  ipcMain.on('mirror:dance-welcome-finished', (event, generation, completed) => {
    const current = welcomeWait
    if (authorizeSender(event, 'mirror', windows).ok && typeof completed === 'boolean' && current && current.generation === generation) current.finish(completed)
  })
  let danceConsoleRequest = 0
  webConsoleRegistry.registrar.handle('console:dance-floor', async (event, ...args) => {
    const command = args.length === 1 ? parseDanceCommand(args[0]) : null
    if (!authorizeSender(event, 'console', windows).ok || !command) return { ok: false, error: 'console_request_rejected', reason: 'dance_request_rejected' }
    try {
      if (command.action === 'refresh') await danceFloor!.refresh()
      if (command.action === 'save') danceFloor!.save(command.settings)
      if (command.action === 'start') {
        const request = ++danceConsoleRequest
        // Use the same serialized, STOP-cancellable operation as the physical
        // key. Never start here and enqueue a second start behind it.
        if (isDarwin && !phase4QaEnabled) await new Promise<void>((resolveStart, reject) =>
          execFile('/bin/zsh', [join(app.getAppPath(), 'deploy/macos/magic-mirror-dance.sh')], { timeout: 45000 }, error =>
            error ? reject(Error('dance_start_failed')) : resolveStart()))
        else if (!await operatorLoop!.dance() || !showMirrorWindow()) throw Error('dance_start_failed')
        const deadline = Date.now() + 15000
        while (request === danceConsoleRequest && operatorLoop!.view().snapshot.mode !== 'dance' && Date.now() < deadline) {
          await new Promise(done => setTimeout(done, 100))
        }
        if (request !== danceConsoleRequest || operatorLoop!.view().snapshot.mode !== 'dance') throw Error('dance_start_failed')
      }
      if (command.action === 'stop') {
        ++danceConsoleRequest
        // Stop Dance Floor ends Dance only, never a MusicLoop or VIDEO LOOP (audit 2026-11-08).
        if (operatorLoop!.view().snapshot.mode !== 'dance') { marker('DANCE_FLOOR', { reason: 'dance_stop_not_dancing' }); return { ok: true, value: danceFloor!.view() } }
        // Console Stop and Stop All end Dance and return to Conversation; only the
        // physical STOP key shuts the installation down (owner ruling 2026-10-31).
        danceSpeakerResetFailed = false
        if (!await operatorLoop!.normal() || !showMirrorWindow()) throw Error('dance_stop_failed')
        // normal() already reset the speakers once, after the Dance player exited.
        if (danceSpeakerResetFailed) throw Error('dance_volume_restore_failed')
      }
      return { ok: true, value: danceFloor!.view() }
    } catch (error) {
      const reason = error instanceof Error && /^dance_[a-z_]+$/.test(error.message) ? error.message : 'dance_operation_failed'
      marker('DANCE_FLOOR', { reason }); return { ok: false, error: 'console_request_rejected', reason }
    }
  })
  webConsoleRegistry.registrar.handle('console:loop-video', async (event, ...args) => {
    const command = args.length === 1 ? parseLoopVideoCommand(args[0]) : null
    if (!authorizeSender(event, 'console', windows).ok || !command) {
      return { ok: false, error: 'console_request_rejected', reason: 'operator_loop_request_rejected' }
    }
    try {
      if (command.action === 'save') await operatorLoop!.save(command.settings)
      if (command.action === 'play' && !await operatorLoop!.play()) throw Error('operator_loop_start_failed')
      if (command.action === 'stop' && !await operatorLoop!.normal()) throw Error('operator_loop_stop_failed')
      if ((command.action === 'play' || command.action === 'stop') && !showMirrorWindow()) throw Error('operator_loop_display_unavailable')
      return { ok: true, value: operatorLoop!.view() }
    } catch (error) {
      const reason = error instanceof Error && /^operator_loop_[a-z_]+$/.test(error.message) ? error.message : 'operator_loop_operation_failed'
      marker('OPERATOR_LOOP', { reason })
      return { ok: false, error: 'console_request_rejected', reason }
    }
  })
  void startOperatorControl({
    directory: join(app.getPath('userData'), 'operator-control'),
    execute: async action => {
      if (action === 'show_console_main') return showConsoleOnMain()
      if (action === 'desktop') {
        if (!await operatorLoop!.desktop()) return false
        hideConsoleWindow()
        const win = windows.get('mirror')
        if (!win || win.isDestroyed()) return false
        win.hide()
        return !win.isVisible()
      }
      if (action === 'show_console') {
        if (operatorLoop!.isDesktopMode() && (!await operatorLoop!.normal() || !showMirrorWindow())) return false
        return showConsoleOnMirror()
      }
      const session = runtime.snapshot()
      const skillOwner = session.lifecycle === 'active' && session.realtimeSessionId
        ? { realtimeSessionId: session.realtimeSessionId, sessionGeneration: session.sessionGeneration } : undefined
      // Music page keys act on MusicLoop only; they never start another mode.
      if (action === 'music_next' || action === 'music_previous') {
        return operatorLoop!.isMusicMode() && !!musicLoop?.skip(action === 'music_next' ? 1 : -1)
      }
      if (action === 'music_folder_1' || action === 'music_folder_2' || action === 'music_folder_3') {
        const success = await selectMusicFolder(Number(action.slice(-1)))
        void publishMusicFolders()
        if (success) { hideConsoleWindow(); showMirrorWindow() }
        return success
      }
      if ((action === 'studio' || action === 'magic') && !runtime.getAvatarSkillsForRuntime(skillOwner).imageGeneration) {
        marker('OPERATOR_CONTROL', { reason: 'studio_skill_disabled' }); return false
      }
      // START selects Conversation and INTERACTIVE STUDIO selects the studio, set before
      // the avatar returns so a fast wake already sees it. PLAY LOOP keeps the switch.
      const voiceMode = action === 'normal' ? 'conversation' : action === 'studio' || action === 'magic' ? action : null
      const reselected = voiceMode !== null && mirrorMode.get() === voiceMode
      if (voiceMode !== null && !mirrorMode.set(voiceMode, 'operator')) return false
      // MUSIC LOOP plays the folder's own files. Pressed while a subfolder already plays, it keeps
      // that music (owner 2026-11-14: the deck had fallen back to the main keys, and the press that
      // brought the Music page back restarted at the first song); STOP, then MUSIC LOOP, returns to
      // the folder's own files.
      const keepFolder = action === 'music_loop' && musicFolder !== undefined && operatorLoop!.isMusicMode()
      if (action === 'music_loop' && !keepFolder) musicFolder = undefined
      const success = await (action === 'dance_floor' ? operatorLoop!.dance() : action === 'music_loop' ? operatorLoop!.music()
        : action === 'play_loop' ? operatorLoop!.play() : operatorLoop!.normal())
      void publishMusicFolders()
      if (!success) return false
      // Re-pressing the same button doesn't fire a mode-change subscription.
      if (reselected) jabraVoiceLevel?.arm()
      hideConsoleWindow()
      // MusicLoop is audio-only and independent of the TV (owner 2026-10-31): with the
      // panel off the black Mirror simply stays hidden.
      return showMirrorWindow() || action === 'music_loop'
    },
    report: reason => marker('OPERATOR_CONTROL', { reason }),
  }).then(stop => { if (shutdownStarted) stop(); else stopOperatorControl = stop })
    .catch(() => { marker('OPERATOR_CONTROL', { reason: 'operator_control_unavailable' }) })

  createWindows()
  watchMirrorDisplay()
  const tvHost = parseTvHost(process.env['MIRROR_TV_HOST'])
  if (isDarwin && mirrorDisplayMatch && tvHost && smokeMode.kind === 'off'
    && !phase4QaEnabled && !phase1LiveSmokeEnabled) {
    tvPresence = monitorTvPresence({
      // Same target rule as Mirror placement: a panel that lost its EDID name still counts.
      // A query error propagates (unknown), never absent.
      display: () => {
        const primaryId = screen.getPrimaryDisplay().id
        const displays = screen.getAllDisplays().map(d => ({ id: d.id, label: d.label, bounds: d.bounds, primary: d.id === primaryId }))
        return isTargetChoice(chooseMirrorDisplay(displays, mirrorDisplayMatch)) ? 'present' : 'absent'
      },
      ethernet: signal => probeTvEthernet(tvHost, signal),
      report: event => {
        marker('TV_PRESENCE', event)
        try {
          runtime.telemetry.emit({ module: 'app', event: 'tv_presence', source: 'runtime',
            status: event.reason === 'presence_query_unavailable' ? 'degraded' : 'info',
            reason: `${event.reason};hdmi=${event.hdmi};ethernet=${event.ethernet}` })
        } catch { /* Diagnostics cannot gate shutdown or conversation. */ }
      },
      hold: () => operatorLoop?.isMusicMode() ?? false,
      onAbsent: () => app.quit(),
    })
  } else if (process.env['MIRROR_TV_HOST'] && !tvHost) {
    marker('TV_PRESENCE_DISABLED', { reason: 'invalid_tv_host' })
  }
  // Permission and capture startup never gate the Mirror, voice, or other adapters.
  const physicalDeviceQa = phase4QaEnabled && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1'
    && process.env['MIRROR_QA_PHYSICAL_DEVICES'] === '1'
  const nativeCameraJourneyQa = phase4QaEnabled && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1'
    && process.env['MIRROR_QA_NATIVE_CAMERA'] === '1'
    && ['camera', 'image_skill', 'portrait_studio'].includes(process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] ?? '')
  let qaPortraitFixture: CameraSnapshot | null = null
  if (phase4QaEnabled && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1'
    && ['image_skill', 'portrait_studio'].includes(process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] ?? '')
    && process.env['MIRROR_QA_PORTRAIT_FIXTURE'] === '1') {
    const fixture: unknown = JSON.parse(await readFile(join(app.getPath('userData'), 'portrait-fixture.json'), 'utf8'))
    if (!isCameraSnapshot(fixture)) throw Error('raven_qa_portrait_fixture_invalid')
    qaPortraitFixture = fixture
  }
  if (isDarwin && (smokeMode.kind === 'off' && !phase4QaEnabled && !phase1LiveSmokeEnabled || physicalDeviceQa || nativeCameraJourneyQa)) {
    cameraTracking = createCameraLifecycle({
      requestPermission: () => systemPreferences.askForMediaAccess('camera'),
      report: reason => {
        const status = cameraLifecycleStatus(reason)
        if (status) {
          void runtime.setCameraRuntimeStatus?.(status, reason)
            .catch(() => reportMainDegradation('camera', 'camera_status_failed', 'camera_status_projection_rejected'))
        } else {
          try { runtime.telemetry.emit({ module: 'camera', event: 'camera_lifecycle', source: 'runtime', status: 'info', reason }) }
          catch { reportMainDegradation('camera', 'camera_status_failed', 'camera_status_projection_rejected') }
        }
      },
      start: () => startCameraTracking({
        executable: app.isPackaged
          ? join(process.resourcesPath, 'app.asar.unpacked/out/native/camera-tracker')
          : join(app.getAppPath(), 'out/native/camera-tracker'),
        cameraName: '',
        microphoneName: () => effectiveMicrophoneName(getAudioPreferences().preferences, () => Microphone.devices()),
        onTarget: target => {
          const mirror = windows.get('mirror')
          if (mirror && !mirror.isDestroyed()) mirror.webContents.send('mirror:camera-target', target)
        },
        onStatus: (status, reason) => {
          void runtime.setCameraRuntimeStatus?.(status, reason)
            .catch(() => reportMainDegradation('camera', 'camera_status_failed', 'camera_status_projection_rejected'))
        },
      }),
    })
  }
  const serveManagedMedia = async (request: Request): Promise<Response> => {
    try {
      await visualAssetReady
      if (phase4QaEnabled) marker('PHASE4_MEDIA_PROTOCOL', { stage: 'request', status: 'received' })
      const url = new URL(request.url)
      if (url.hostname === 'studio' || url.hostname === 'image-skill') {
        // Portrait Studio images exist only in Main RAM for the current studio run.
        const id = decodeURIComponent(url.pathname.slice(1))
        const image = /^[a-z0-9-]{8,64}$/.test(id) ? url.hostname === 'studio' ? sceneRuntimeControl?.studioImage?.(id) : sceneRuntimeControl?.skillImage?.(id) : undefined
        if (!image) return new Response(null, { status: 404 })
        // CORS like other media responses: the Mirror fetches it to attach the reveal image.
        return new Response(new Uint8Array(image.bytes), { headers: { 'Content-Type': image.mimeType, 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' } })
      }
      if (url.hostname === 'avatar') {
        const [id, ...segments] = decodeURIComponent(url.pathname.slice(1)).split('/')
        if (!/^model-[a-z0-9-]{1,80}$/.test(id)) return new Response(null, { status: 404 })
        const file = segments.join('/')
        const model = importedModels.get(id) ?? runtime.getAvatarModelForRuntime(id)
        if (!model?.files.includes(file)) return new Response(null, { status: 404 })
        const path = await safeAvatarFile(join(avatarStorageDir, id), file)
        return serveMediaFile(request, path, file.endsWith('.png') ? 'image/png' : /\.jpe?g$/i.test(file) ? 'image/jpeg' : file.endsWith('.json') ? 'application/json' : 'application/octet-stream')
      }
      const opaqueId = decodeURIComponent(url.pathname.replace(/^\//, ''))
      if (!/^[a-z0-9][a-z0-9._-]{0,95}$/.test(opaqueId)) {
        return new Response(null, { status: 404 })
      }
      if (opaqueId.startsWith('folder-') && ['music', 'music-draft', 'visual', 'visual-draft'].includes(url.hostname)) {
        await mediaFoldersReady
        const loopRequest = url.searchParams.has('operatorLoop')
        const active = loopRequest ? null : await runtime.getPublishedSceneConfigForRuntime()
        const file = await mediaFolders.resolve(opaqueId, active?.avatarCatalog?.activeAvatarId, url.hostname.endsWith('-draft'))
        if (!file || url.hostname.startsWith('music') !== file.mimeType.startsWith('audio/')) return new Response(null, { status: 404 })
        return serveMediaFile(request, file.path, file.mimeType)
      }
      let filePath: string
      let mimeType: string
      if (url.hostname === 'music' || url.hostname === 'music-draft') {
        const draft = url.hostname === 'music-draft' ? await runtime.console.getConfig() : null
        if (draft !== null && !draft.ok) return new Response(null, { status: 404 })
        const config = draft?.ok ? draft.value.draft : await runtime.getPublishedSceneConfigForRuntime()
        const remembered = url.hostname === 'music-draft' ? importedPreviews.get(opaqueId) : undefined
        const asset = remembered && !('kind' in remembered) ? remembered : config.musicAssets.find((candidate) => candidate.id === opaqueId)
        if (asset === undefined) return new Response(null, { status: 404 })
        filePath = join(app.getPath('userData'), 'assets', 'music', asset.fileName)
        mimeType = asset.mimeType
      } else if (url.hostname === 'visual-pending') {
        const pendingPath = await visualAssetManager.resolvePendingPath(opaqueId)
        if (pendingPath === null) return new Response(null, { status: 404 })
        filePath = pendingPath
        const extension = extname(pendingPath).toLowerCase()
        mimeType = extension === '.png' ? 'image/png'
          : extension === '.jpg' || extension === '.jpeg' ? 'image/jpeg'
            : extension === '.webp' ? 'image/webp'
              : extension === '.mp4' ? 'video/mp4'
                : extension === '.webm' ? 'video/webm' : ''
        if (mimeType === '') return new Response(null, { status: 404 })
      } else if (url.hostname === 'visual' || url.hostname === 'visual-draft') {
        const draft = url.hostname === 'visual-draft' ? await runtime.console.getConfig() : null
        if (draft !== null && !draft.ok) return new Response(null, { status: 404 })
        const config = draft?.ok ? draft.value.draft : await runtime.getPublishedSceneConfigForRuntime()
        const remembered = url.hostname === 'visual-draft' ? importedPreviews.get(opaqueId) : undefined
        const asset = remembered && 'kind' in remembered ? remembered : config.visualAssets.find((candidate) => candidate.id === opaqueId)
        if (asset === undefined) return new Response(null, { status: 404 })
        await verifyPlaybackVisual({ asset, storageDir: visualStorageDir })
        filePath = join(visualStorageDir, asset.fileName)
        mimeType = asset.mimeType
      } else {
        return new Response(null, { status: 404 })
      }
      if (phase4QaEnabled) marker('PHASE4_MEDIA_PROTOCOL', { stage: 'asset', status: 'resolved' })
      const response = await serveMediaFile(request, filePath, mimeType)
      if (phase4QaEnabled) marker('PHASE4_MEDIA_PROTOCOL', { stage: 'file_fetch', status: response.status })
      return response
    } catch {
      if (phase4QaEnabled) marker('PHASE4_MEDIA_PROTOCOL', { stage: 'handler', status: 'failed' })
      return new Response(null, { status: 404 })
    }
  }
  protocol.handle('magic-mirror-media', serveManagedMedia)
  voicePreview = createVoicePreviewLease({
    isDormant: () => !operatorLoop?.isInputSuspended() && runtime.snapshot().lifecycle === 'dormant',
    snapshot: () => runtime.getPublishedSessionModelSnapshotForDiagnostics(),
    broker: clientSecretBroker,
    suppressOutput: () => windows.get('console')?.webContents.setAudioMuted(true),
    enableOutput: () => windows.get('console')?.webContents.setAudioMuted(false),
    notify: reason => {
      windows.get('console')?.webContents.send('console:voice-preview-cancelled', reason)
      runtime.telemetry.emit({ module: 'avatar', event: 'voice_preview_stopped', status: 'info', reason, source: 'runtime' })
    },
  })
  const youtubePlayer = createYoutubePlayer(() => windows.get('mirror'), { preferences: () => getAudioPreferences().preferences,
    report: reason => runtime.telemetry.emit({ module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason }) })
  stopYoutube = () => youtubePlayer.stop()
  app.once('before-quit', () => youtubePlayer.stop())
  if (process.platform === 'darwin') {
    const degradedMusicOutput = (reason: string) => {
      marker('MUSIC_OUTPUT', { reason })
      runtime.telemetry.emit({ module: 'avatar', event: 'media_skill', source: 'runtime', status: 'degraded', reason })
    }
    // Airfoil plays every venue speaker in sync; the helpers follow its flag file.
    const musicDeviceOps = join(app.getPath('home'), 'Library/Application Support/MagicMirror/ops/music-device')
    let levelsText: string | undefined
    try { levelsText = readFileSync(join(musicDeviceOps, 'speaker-levels.json'), 'utf8') } catch { levelsText = undefined }
    const speakerLevels = parseSpeakerLevels(levelsText)
    if (!speakerLevels.calibrated) marker('MUSIC_OUTPUT', { reason: 'music_output_levels_uncalibrated' })
    // Airfoil lists AirPlay speakers only from Bonjour group replies, which the Mac's Wi-Fi link can
    // stop receiving after days (2026-11-14); the venue's Edifiers are then announced locally.
    const airplayProxy = createAirplayProxy({
      wanted: name => airfoilKind({ id: '', name }) === 'airplay',
      report: (reason, details) => marker('MUSIC_OUTPUT', { reason, ...details }),
      degraded: degradedMusicOutput,
    })
    airplayProxy.reap()
    const airfoilRoute = createAirfoilRoute({
      flagPath: join(musicDeviceOps, 'airfoil-route'),
      report: (reason, details) => marker('MUSIC_OUTPUT', { reason, ...details }),
      degraded: degradedMusicOutput,
      levels: speakerLevels,
      localMusic: () => !jabraMicrophoneOpen(),
      discovery: airplayProxy,
    })
    refreshJabraMusic = airfoilRoute.refreshLocal
    const sharedMusicOutput = createSharedMusicOutput({
      executable: app.isPackaged ? join(process.resourcesPath, 'app.asar.unpacked/out/native/music-loop') : join(app.getAppPath(), 'out/native/music-loop'),
      report: (reason, details) => marker('MUSIC_OUTPUT', { reason, ...details }),
      degraded: degradedMusicOutput,
      // During a conversation the Jabra reads its separate call volume (Raven's voice), not the music
      // level, so the AirPlay speakers keep the last music level (audit 2026-11-08). The wake
      // listener's capture does not switch it (measured 2026-11-08), so Dormant levels still follow.
      level: value => { if (!['activating', 'active', 'suspending'].includes(bootRuntime?.snapshot().lifecycle ?? '')) airfoilRoute.setLevel(value) },
    })
    sharedMusicOutput.start()
    void airfoilRoute.start()
    airfoilActive = airfoilRoute.isActive
    // A loop pressed from STOP starts its sound only on the final route (owner 2026-11-09: "a clean
    // start, delay is fine, everything in sync"): Airfoil with its AirPlay speaker joined, and the
    // macOS default output on it. Bounded from the app start; later presses never wait.
    const routeStartedAt = Date.now()
    const routeSettled = bounded(airfoilRoute.ready().then(route => sharedMusicOutput.ready(route === 'airfoil')), MUSIC_ROUTE_WAIT_MS)
      .then(() => marker('MUSIC_OUTPUT', { reason: 'music_output_route_settled', ms: Date.now() - routeStartedAt }),
        () => degradedMusicOutput('music_output_route_wait_expired'))
    musicRouteReady = () => routeSettled
    stopMusicOutput = () => { airfoilRoute.stop(); sharedMusicOutput.stop() }
    app.once('will-quit', () => stopMusicOutput?.())
  }
  const searchYoutube = createYoutubeSearch({ credentialSource: createYoutubeCredentialSource() })
  const simulateSlowLookup = phase4QaEnabled && !physicalDeviceQa && !nativeCameraJourneyQa
    && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1'
    && process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_youtube_room'
  sceneRuntimeControl = registerIpcHandlers({
    // Owner 2026-11-07: an online song plays in Dormant with the Jabra microphone released, so the
    // Jabra stays on its calibrated music path; the wake listener returns when the song ends or stops.
    mediaWakeMicrophone: async (released: boolean) => {
      if (wakeSuspendedForMedia === released) return
      wakeSuspendedForMedia = released
      marker('MEDIA_WAKE', { reason: released ? 'media_wake_microphone_released' : 'media_wake_microphone_restored' })
      if (released) { await wakeSupervisor?.release(); refreshJabraMusic?.(); return }
      refreshJabraMusic?.()
      if (!wakeInputSuspended() && ['dormant', 'offlineLoop'].includes(runtime.snapshot().lifecycle)) {
        const result = await wakeSupervisor?.acquire()
        if (result?.status === 'failed') reportMainDegradation('wake', 'media_wake', 'media_wake_restore_failed')
      }
    },
    onConsoleSceneStatus: status => webConsole?.publish('console:scene-status', status),
    isShuttingDown: () => shutdownStarted,
    youtube: youtubePlayer,
    searchYoutube: simulateSlowLookup ? async request => {
      // Leave time for the real second audio turn during the isolated QA visit.
      const result = await searchYoutube(request)
      await new Promise(resolve => setTimeout(resolve, 7000))
      return result
    } : searchYoutube,
    fitCameraQuestionImage,
    captureCamera: preview => qaPortraitFixture && !nativeCameraJourneyQa
      ? (() => {
        marker('PHASE4_CAMERA_FIXTURE', { source: 'owner_authorized_public_portrait',
          width: qaPortraitFixture!.width, height: qaPortraitFixture!.height, faces: qaPortraitFixture!.faceCount ?? -1 })
        return Promise.resolve(qaPortraitFixture)
      })()
      : phase4QaEnabled && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1' && !physicalDeviceQa && !nativeCameraJourneyQa
      ? windows.get('mirror')!.webContents.executeJavaScript(['image_skill', 'portrait_studio', 'live_magic', 'live_chat_photo', 'live_studio_photo', 'live_engineer', 'live_astronaut'].includes(process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] ?? '')
        ? `(()=>{const c=document.createElement('canvas');c.width=1920;c.height=1080;const x=c.getContext('2d');x.fillStyle='#e8e0d2';x.fillRect(0,0,1920,1080);x.fillStyle='#354e84';x.fillRect(660,760,600,320);x.fillStyle='#d8a278';x.beginPath();x.ellipse(960,450,220,300,0,0,Math.PI*2);x.fill();x.fillStyle='#30271f';for(const cx of [880,1040]){x.beginPath();x.arc(cx,410,22,0,Math.PI*2);x.fill()}x.strokeStyle='#713e36';x.lineWidth=16;x.beginPath();x.arc(960,530,85,0,Math.PI);x.stroke();return {dataUrl:c.toDataURL('image/jpeg',.95),width:1920,height:1080,faceCount:1,faces:[{x:0.39,y:0.15,width:0.22,height:0.53}]}})()`
        : `(()=>{const c=document.createElement('canvas');c.width=640;c.height=480;const x=c.getContext('2d');x.fillStyle='white';x.fillRect(0,0,640,480);x.fillStyle='blue';x.fillRect(60,140,160,160);x.fillStyle='yellow';x.beginPath();x.arc(460,220,80,0,Math.PI*2);x.fill();return {dataUrl:c.toDataURL('image/jpeg',.8),width:640,height:480}})()`)
      : (cameraTracking?.capture(preview) ?? Promise.resolve(null)).then(frame => {
        if (nativeCameraJourneyQa) marker('PHASE4_CAMERA_CAPTURE', { status: frame ? 'received' : 'unavailable',
          width: frame?.width ?? 0, height: frame?.height ?? 0, faces: frame?.faceCount ?? -1,
          jpeg_bytes: frame ? Math.floor((frame.dataUrl.length - 'data:image/jpeg;base64,'.length) * 3 / 4) : 0 })
        // Explicit owner-authorized QA substitution only AFTER a fresh native
        // still succeeds. The real camera bytes never leave Main or enter logs.
        if (frame && qaPortraitFixture) {
          marker('PHASE4_CAMERA_FIXTURE', { source: 'public_portrait_after_native_capture',
            width: qaPortraitFixture.width, height: qaPortraitFixture.height, faces: qaPortraitFixture.faceCount ?? -1 })
          return qaPortraitFixture
        }
        return frame
      }),
    getFolderMedia: avatarId => mediaFolders.resources(avatarId),
    prepareFolderMedia: (id, avatarId) => bounded(mediaFolders.resolve(id, avatarId), mediaFolders.preparationBudgetMs(id))
      .then(file => !!file, () => false),
    keepChatgptSignedIn: true,
    mirrorMode,
    mediaFolders: async request => {
      await mediaFoldersReady
      const config = await runtime.console.getConfig()
      if (!config.ok) throw Error('media_folder_config_unavailable')
      const knownAvatar = !request.avatarId || config.value.draft.avatarCatalog?.avatars.some(avatar => avatar.id === request.avatarId)
      if (!knownAvatar && (request.action === 'aliases' || ['choose', 'unlink'].includes(request.action) && request.scope === 'own')) throw Error('media_folder_save_avatar_first')
      const owner = 'scope' in request && request.scope === 'shared' ? 'shared' : `avatar:${request.avatarId}`
      if (request.action === 'choose') {
        const options: Electron.OpenDialogOptions = { title: request.scope === 'shared' ? 'Choose shared media folder for all avatars' : 'Choose this avatar’s media folder', properties: ['openDirectory'],
          defaultPath: (request.scope === 'shared' ? mediaFolders.view().shared : mediaFolders.view(request.avatarId).own)?.path ?? app.getPath('home') }
        const window = windows.get('console')
        const selected = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
        if (!selected.canceled && selected.filePaths[0]) await mediaFolders.link(owner, selected.filePaths[0])
      } else if (request.action === 'unlink') await mediaFolders.unlink(owner)
      else if (request.action === 'refresh') await mediaFolders.refresh()
      else if (request.action === 'save') await mediaFolders.saveCurrent()
      else if (request.action === 'aliases') await mediaFolders.saveAliases(request.assetId, request.aliases, request.avatarId)
      reportFolderHealth()
      return mediaFolders.view(knownAvatar ? request.avatarId : undefined)
    },
    wakeCalibration: async command => {
      if (operatorLoop?.isInputSuspended() && (command.type === 'start' || command.type === 'update')) throw Error('operator_loop_active')
      if (command.type === 'start' || command.type === 'update') await wakeConfigurationTask
      return wakeCalibration!.command(command)
    },
    voicePreview,
    openLiveSession: createLiveSessionBroker({
      credentialSource,
      qaSpeechEagerness: phase4QaEnabled && !physicalDeviceQa && !nativeCameraJourneyQa
        && process.env['MIRROR_RAVEN_CONVERSATION_QA'] === '1'
        && process.env['MIRROR_RAVEN_CONVERSATION_QA_SCENARIO'] === 'live_natural_patient' ? 'low' : undefined,
    }),
    getWakeInput: () => wakeSupervisor?.snapshot().input,
    ipcMain: webConsoleRegistry.registrar,
    runtime,
    console: runtime.console,
    windows,
    telemetry: runtime.telemetry,
    listAvatarModels: async () => {
      const library = await listAvatarModels(avatarStorageDir)
      for (const model of library.models) importedModels.set(model.id, model)
      if (library.rejectedCount > 0) runtime.telemetry.emit({ module: 'avatar', event: 'avatar_library_degraded', status: 'degraded', reason: 'avatar_invalid_bundles_skipped', source: 'runtime' })
      if (library.labelWarningCount) runtime.telemetry.emit({ module: 'avatar', event: 'avatar_library_degraded', status: 'degraded', reason: 'avatar_invalid_labels_ignored', source: 'runtime' })
      return library
    },
    saveAvatarModelLabel: async request => {
      const model = await saveAvatarModelLabel(avatarStorageDir, request)
      importedModels.set(model.id, model)
      return model
    },
    importAvatarModel: async () => {
      const picker: Electron.OpenDialogOptions = { title: 'Import Cubism model3.json and referenced assets', properties: ['openFile'], filters: [{ name: 'Cubism model manifest', extensions: ['json'] }] }
      const owner = windows.get('console')
      const selected = owner ? await dialog.showOpenDialog(owner, picker) : await dialog.showOpenDialog(picker)
      if (selected.canceled || !selected.filePaths[0]) return null
      const model = await importAvatarModel(selected.filePaths[0], avatarStorageDir)
      importedModels.set(model.id, model)
      if (importedModels.size > 32) importedModels.delete(importedModels.keys().next().value!)
      return model
    },
    importMedia: async (request) => {
      await visualAssetReady
      const visualExtensions = ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm']
      const musicExtensions = ['mp3', 'wav', 'ogg', 'm4a']
      const picker: Electron.OpenDialogOptions = {
        title: request.multiple ? 'Import media (up to 32 files)' : 'Import scene media',
        properties: request.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [{ name: 'Media', extensions: request.kind === 'visual' ? visualExtensions
          : request.kind === 'music' ? musicExtensions : [...visualExtensions, ...musicExtensions] }],
      }
      const owner = windows.get('console')
      const selection = owner ? await dialog.showOpenDialog(owner, picker) : await dialog.showOpenDialog(picker)
      if (selection.canceled) return []
      if (selection.filePaths.length > (request.multiple ? 32 : 1)) return [{ kind: 'failed', name: 'Selection', reason: 'media_selection_limit_exceeded' }]
      const entries: MediaImportEntry[] = []
      for (const sourcePath of selection.filePaths) {
        const extension = extname(sourcePath).slice(1).toLowerCase()
        try {
          if (request.kind !== 'music' && visualExtensions.includes(extension)) {
            entries.push({ kind: 'visual', pending: await visualAssetManager.import({ sourcePath }) })
          } else if (request.kind !== 'visual' && musicExtensions.includes(extension)) {
            entries.push({ kind: 'music', asset: rememberPreview(await importManagedMusicAsset({ sourcePath, storageDir: join(app.getPath('userData'), 'assets', 'music') })) })
          } else entries.push({ kind: 'failed', name: basename(sourcePath).slice(0, 120), reason: 'media_format_unsupported' })
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? error.code : ''
          entries.push({ kind: 'failed', name: basename(sourcePath).slice(0, 120),
            reason: typeof code === 'string' && /^(visual|music)_asset_[a-z_]+$/.test(code) ? code : 'media_import_failed' })
        }
      }
      return entries
    },
    importMusicAsset: async () => {
      const owner = windows.get('console')
      const pickerOptions: Electron.OpenDialogOptions = {
        title: 'Import scene music',
        properties: ['openFile'],
        filters: [{ name: 'Audio', extensions: ['mp3', 'wav', 'ogg', 'm4a'] }],
      }
      const selection = owner === undefined
        ? await dialog.showOpenDialog(pickerOptions)
        : await dialog.showOpenDialog(owner, pickerOptions)
      const sourcePath = selection.filePaths[0]
      if (selection.canceled || sourcePath === undefined) return null
      return rememberPreview(await importManagedMusicAsset({
        sourcePath,
        storageDir: join(app.getPath('userData'), 'assets', 'music'),
      }))
    },
    importVisualAsset: async () => {
      await visualAssetReady
      const owner = windows.get('console')
      const pickerOptions: Electron.OpenDialogOptions = {
        title: 'Import scene visual',
        properties: ['openFile'],
        filters: [{ name: 'Images and videos', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'webm'] }],
      }
      const selection = owner === undefined
        ? await dialog.showOpenDialog(pickerOptions)
        : await dialog.showOpenDialog(owner, pickerOptions)
      const sourcePath = selection.filePaths[0]
      if (selection.canceled || sourcePath === undefined) return null
      return visualAssetManager.import({ sourcePath })
    },
    finalizeVisualAsset: async (input) => {
      await visualAssetReady
      return rememberPreview(await visualAssetManager.finalize(input))
    },
    cancelVisualAsset: async (token) => {
      await visualAssetReady
      return visualAssetManager.cancel(token)
    },
    onReady: (kind) => {
      const win = windows.get(kind)
      if (win !== undefined && !win.isDestroyed()) {
        onRendererReady(win.webContents)
        if (kind === 'mirror') phase1LiveSmokeCoordinator?.onMirrorRendererReady()
        phase4QaReadyKinds.add(kind)
        startPhase4QaIfReady(runtime)
      }
    },
  })
  const memoryReport = (code: string): void => {
    if (code === 'memory_storage_unavailable') void runtime.setMemoryRuntimeStatus('degraded')
      .catch(() => reportMainDegradation('memory', 'memory_status_failed', 'memory_status_projection_rejected'))
    if (code === 'memory_storage_ready') void runtime.setMemoryRuntimeStatus('ready')
      .catch(() => reportMainDegradation('memory', 'memory_status_failed', 'memory_status_projection_rejected'))
    runtime.telemetry.emit({ module: 'memory', event: 'memory_operation', status: /failed|unavailable|invalid|timeout/.test(code) ? 'degraded' : 'info', reason: code, source: 'runtime' })
  }
  let memoryStore: ReturnType<typeof createMemoryRepository>
  try { memoryStore = createMemoryRepository(join(app.getPath('userData'), 'private-memory', 'memory.sqlite'), { report: memoryReport }) }
  catch { memoryStore = unavailableMemoryRepository(); memoryReport('memory_storage_unavailable') }
  void memoryStore.names('runtime-check').then(() => runtime.setMemoryRuntimeStatus('ready')).catch(() => memoryReport('memory_storage_unavailable'))
  const memoryEmbedder = createMemoryEmbedder({ runtimeDirectory: app.isPackaged
    ? join(app.getPath('userData'), 'memory-embedding') : join(app.getAppPath(), '.local', 'memory-embedding'),
    report: event => memoryReport(`memory_embedding_${event.reason}`) })
  const memoryIndexer = new MemoryIndexer(memoryStore, memoryEmbedder, memoryReport)
  const memoryExtractor = createMemoryExtractor({ credentialSource, report: memoryReport })
  const memoryModel = async () => (await runtime.getPublishedSessionModelSnapshotForDiagnostics()).memoryExtractor
  const memoryInterpreter = createMemoryInterpreter({ credentialSource, model: memoryModel, report: memoryReport })
  const memoryConsolidator = createMemoryConsolidator({ repository: memoryStore, extract: memoryExtractor, embedder: memoryEmbedder, report: memoryReport })
  const memoryLearning = new MemoryLearning({ repository: memoryStore, extract: memoryExtractor, consolidate: memoryConsolidator, model: memoryModel,
    report: memoryReport, onCommitted: (avatarId, name) => {
      memoryIndexer.schedule()
      void memoryStore.policy(avatarId, name).then(async policy => {
        const snapshot = runtime.snapshot()
        if (policy.cleanupRequired && memory.relationship.invalidateLoaded({ active: snapshot.lifecycle === 'active',
          avatarId: runtime.getPublishedAvatarId(), realtimeSessionId: snapshot.realtimeSessionId ?? '', sessionGeneration: snapshot.sessionGeneration }, avatarId, name)) {
          memoryReport('memory_context_refresh_required')
          const reset = await runtime.rolloverAtSafeBoundary()
          if (!['dispatched', 'success'].includes(reset.status as string)) await runtime.manualStop()
        }
      }).catch(() => memoryReport('memory_context_refresh_failed'))
    } })
  memoryLearningSettledQa = () => memoryLearning.isSettled()
  const memoryImporter = new MemoryImporter({ repository: memoryStore, extract: memoryExtractor, consolidate: memoryConsolidator, model: memoryModel,
    canRun: () => runtime.snapshot().lifecycle === 'dormant', report: memoryReport, onChanged: () => memoryIndexer.schedule() })
  memoryIndexer.schedule()
  if (phase4QaEnabled && process.env['MIRROR_MEMORY_LIVE_QA'] === '1') memoryPipelineQa = async evidence => runMemoryLiveQa({
    path: join(app.getPath('userData'), 'private-memory', 'synthetic-e2e.sqlite'), model: await memoryModel(),
    extract: memoryExtractor, embedder: memoryEmbedder, interpret: memoryInterpreter, evidence })
  if (phase4QaEnabled && process.env['MIRROR_MEMORY_CALENDAR_QA'] === '1') memoryPipelineQa = async evidence => {
    let validationReason = 'memory_extraction_invalid'
    const extract = createMemoryExtractor({ credentialSource, report: reason => { validationReason = reason; memoryReport(reason) } })
    await runMemoryCalendarQa({ model: await memoryModel(), evidence, extract: async (input, signal) => {
      try { return await extract(input, signal) }
      catch (error) { if (error instanceof Error && error.message === 'memory_extraction_invalid') throw Error(validationReason); throw error }
    } })
  }
  const memory = registerMemoryIpc({
    handle: (channel, handler) => ipcMain.handle(channel, handler),
    authorize: (event, kind) => authorizeSender(event, kind, windows).ok,
    state: () => { const snapshot = runtime.snapshot(); return { active: snapshot.lifecycle === 'active', lifecycle: snapshot.lifecycle,
      avatarId: runtime.getPublishedAvatarId(), realtimeSessionId: snapshot.realtimeSessionId ?? '', sessionGeneration: snapshot.sessionGeneration } },
    store: () => memoryStore,
    learning: memoryLearning, embedder: memoryEmbedder, importer: memoryImporter, interpret: memoryInterpreter,
    onChanged: () => memoryIndexer.schedule(),
    controlPhrases: async () => {
      try { return [...runtime.getPublishedControlPhrasesForRuntime()] }
      catch {
        memoryReport('memory_control_phrases_unavailable')
        // Reject this evidence input before it can be submitted for extraction.
        throw new Error('memory_control_phrases_unavailable')
      }
    },
    pickMarkdown: async () => {
      const selected = await dialog.showOpenDialog({ title: 'Import memory Markdown', properties: ['openFile'], filters: [{ name: 'Markdown', extensions: ['md', 'markdown'] }] })
      if (selected.canceled || !selected.filePaths[0]) return null
      const file = await open(selected.filePaths[0], 'r')
      try {
        const info = await file.stat()
        if (!info.isFile() || info.size > 20 * 1024 * 1024) throw Error('memory_import_too_large')
        const buffer = Buffer.alloc(Math.min(info.size + 1, 20 * 1024 * 1024 + 1))
        let bytesRead = 0
        while (bytesRead < buffer.length) {
          const part = await file.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
          if (!part.bytesRead) break
          bytesRead += part.bytesRead
        }
        if (bytesRead > info.size || bytesRead > 20 * 1024 * 1024) throw Error('memory_import_too_large')
        if (bytesRead !== info.size) throw Error('memory_import_source_changed')
        return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
      } finally { await file.close() }
    },
    knownAvatar: async id => { const config = await runtime.console.getConfig(); return config.ok && !!config.value.active.avatarCatalog?.avatars.some(a => a.id === id) },
    resetConversation: async () => {
      const result = await runtime.rolloverAtSafeBoundary()
      if (!['dispatched', 'success'].includes(result.status as string)) { await runtime.manualStop(); throw new Error('memory_session_reset_failed') }
    },
    canEdit: () => runtime.snapshot().lifecycle === 'dormant',
    report: memoryReport,
  })
  shutdownMemory = async () => {
    memory.close(); memoryImporter.cancel()
    await memoryLearning.flush()
    await Promise.allSettled([memoryLearning.close(), memoryImporter.idle(), memoryIndexer.close(), memoryEmbedder.close()])
    await memoryStore.close()
  }
  runtime.subscribe((snapshot) => {
    if (shutdownStarted) return
    webConsole?.publish('console:snapshot', projectAppSnapshot(snapshot))
    memory.observe()
    const previousLifecycle = mainLifecycle
    mainLifecycle = snapshot.lifecycle
    cameraTracking?.update(operatorLoop?.isInputSuspended() ? 'dormant' : snapshot.lifecycle, mirrorRendererReady)
    // An online song keeps its Dormant volume and full-mirror picture only while Raven sleeps.
    if (previousLifecycle !== snapshot.lifecycle && ['activating', 'active'].includes(snapshot.lifecycle)) youtubePlayer?.setDormant?.(false)
    if (previousLifecycle !== snapshot.lifecycle) { refreshJabraMusic?.(); jabraVoiceLevel?.lifecycle(snapshot.lifecycle) }
    if (previousLifecycle === 'active' && snapshot.lifecycle !== 'active') {
      stopScenes({ preserveSleepingMedia: snapshot.lifecycle === 'suspending' })
    } else if (previousLifecycle !== snapshot.lifecycle && (snapshot.lifecycle === 'maintenance' || snapshot.lifecycle === 'offlineLoop')) {
      stopScenes()
    }
    boot.lifecycle = mirrorRendererReady ? snapshot.lifecycle : 'starting'
    void publishSnapshot('mirror', snapshot, windows, runtime.telemetry, () => shutdownStarted)
    // A lazy Console has no receiver until the operator opens it.
    if (windows.has('console')) void publishSnapshot('console', snapshot, windows, runtime.telemetry, () => shutdownStarted)
  })

  if (phase1LiveSmokeEnabled) {
    phase1LiveSmokeCoordinator = createPhase1LiveSmokeCoordinator({
      getSnapshot: () => runtime.snapshot(),
      getLastRealtimeRuntimeOutcomeReason: () => runtime.getLastRealtimeRuntimeOutcomeReason(),
      subscribe: (listener) => runtime.subscribe(listener),
      checkProvenance: async () => {
        const encodedExpected = process.env['MIRROR_PHASE1_EXPECTED_PROVENANCE']
        if (encodedExpected === undefined) return false
        let expected: unknown
        try {
          expected = JSON.parse(encodedExpected) as unknown
        } catch {
          return false
        }
        const snapshot = await runtime.getPublishedSessionModelSnapshotForDiagnostics()
        return matchesPhase1LiveSmokeProvenance(expected, {
          userDataDir: resolve(app.getPath('userData')),
          configVersion: snapshot.configVersion,
          fingerprint: snapshot.fingerprint,
          sdkVersion: snapshot.sdkVersion,
          realtimeDialogue: snapshot.realtimeDialogue,
          inputTranscription: snapshot.inputTranscription,
          memoryExtractor: snapshot.memoryExtractor,
          voice: snapshot.voice,
          reasoningEffort: snapshot.reasoningEffort,
          turnDetectionProfile: snapshot.turnDetectionProfile,
        })
      },
      probeConfiguredModelAvailability: runtime.probeConfiguredModelAvailability,
      manualStart: () => runtime.manualStart(),
      manualStop: () => runtime.manualStop(),
      emitResult: finishPhase1LiveSmoke,
    })
    phase1LiveSmokeCoordinator.start()
  }

  // A deployment config enables this endpoint; isolated QA profiles stay closed.
  try {
    const config = parseWebConsoleConfig(JSON.parse(await readFile(join(app.getPath('userData'), 'web-console.json'), 'utf8')))
    if (config) {
      webConsole = await startWebConsole({ config, rendererRoot: join(__dirname, '../renderer'),
        invoke: webConsoleRegistry.invoke, media: serveManagedMedia,
        report: reason => reportMainDegradation('app', 'web_console_failed', reason) })
      marker('WEB_CONSOLE', { status: 'ready', port: config.port })
    } else reportMainDegradation('app', 'web_console_failed', 'web_console_config_invalid')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') reportMainDegradation('app', 'web_console_failed', 'web_console_start_failed')
  }
  registerConsoleShortcut()

  if (smokeMode.kind === 'on') setTimeout(finishSmokeRun, smokeMode.ms)
})

function shutdownBootRuntime(): Promise<void> {
  shutdownStarted = true
  webConsole?.close(); webConsole = undefined
  stopOperatorControl?.(); operatorLoop?.dispose()
  if (shutdownPromise !== null) return shutdownPromise
  const runtime = bootRuntime
  if (runtime === null) {
    shutdownPromise = Promise.resolve()
    return shutdownPromise
  }

  // Cancel lifecycle/probe timers immediately, including during clean quit.
  const runtimeShutdown = runtime.shutdown()
  shutdownPromise = (async () => {
    const steps = [
      () => musicLoop?.stop(),
      () => danceFloor?.stop(),
      () => stopYoutube?.(),
      () => cameraTracking?.stop(),
      () => sceneRuntimeControl?.stopAll(),
      () => wakeOwnerRebuild?.catch(() => undefined),
      () => wakeCalibration?.stop(false),
      () => wakeSupervisor?.shutdown(),
      () => shutdownMemory?.(),
      () => runtimeShutdown,
    ]
    for (const [index, step] of steps.entries()) {
      try { await step() }
      catch { marker('SHUTDOWN_FAILED', { reason: 'resource_cleanup_rejected', step: index }) }
    }
  })()
  return shutdownPromise
}

function stopQuitResources(): void {
  stopMainLiveness?.()
  shutdownStarted = true
  if (quitResourcesStopped) return
  quitResourcesStopped = true
  try { tvPresence?.stop() } catch { marker('SHUTDOWN_FAILED', { reason: 'tv_monitor_stop_failed' }) }
  if (displaySettleTimer !== null) {
    clearTimeout(displaySettleTimer)
    displaySettleTimer = null
  }
  try { globalShortcut.unregisterAll() } catch { marker('SHUTDOWN_FAILED', { reason: 'shortcut_release_failed' }) }
  try { displaySleepBlocker?.stop() } catch { marker('SHUTDOWN_FAILED', { reason: 'display_blocker_release_failed' }) }
  try { stopMusicOutput?.() } catch { marker('SHUTDOWN_FAILED', { reason: 'music_output_release_failed' }) }
}

app.on('before-quit', () => { shutdownStarted = true; void cameraTracking?.stop(); stopMainLiveness?.() })

app.on('will-quit', (event) => {
  if (willQuitHandled) return

  event.preventDefault()
  stopQuitResources()
  if (appQuitFinalizationStarted) return
  appQuitFinalizationStarted = true
  const deadline = setTimeout(() => app.exit(requestedExitCode ?? 0), 15_000)

  void shutdownBootRuntime().then(() => {
    clearTimeout(deadline)
    // Release before app.quit() so Electron's reentrant will-quit is allowed through.
    willQuitHandled = true
    if (requestedExitCode !== null) { app.exit(requestedExitCode); return }
    app.quit()
  })
})

app.on('window-all-closed', () => {
  if (!isDarwin) app.quit()
})
