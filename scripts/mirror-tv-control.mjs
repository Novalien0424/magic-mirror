import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { safeOperatorReason } from './operator-command.mjs'

export const BOARD = '192.168.77.2:5555'
const HDMI = 'com.android.rockchip.camera2/.RockchipCamera2'
// Under a dark standby screen the board's kernel retries deep suspend every ~10 s; each
// attempt (aborted by its own watchdog) cycles Ethernet and the RK628 HDMI bridge until
// one wedges: no ADB and an unnamed HDMI panel until a power cycle (RCA 2026-10-31).
// A kernel wakelock stops the attempts; Android still reports Asleep/display OFF.
// It is lost on board reboot, so every TV operation and board-keep-awake re-apply it.
const KEEP_AWAKE = "su 0 sh -c 'grep -q magicmirror_standby /sys/power/wake_lock || echo magicmirror_standby > /sys/power/wake_lock'"

/** Idempotent; true when the board holds the Magic Mirror wakelock. */
export async function ensureBoardWakelock(io, timeout = 3000) {
  const result = await io.run(['-s', BOARD, 'shell', KEEP_AWAKE], timeout)
  return result.status === 0 && !result.error && !result.signal
}

export function parseTvPower(text) {
  return {
    wakefulness: text.match(/^\s*mWakefulness=(\w+)\s*$/m)?.[1] ?? null,
    display: text.match(/^\s*Display Power: state=(\w+)\s*$/m)?.[1] ?? null,
  }
}

/** Fixed venue device commands. Reuse the trusted root server, never replace it. */
export function createTvIo(report = () => {}) {
  return {
    report,
    available: () => spawnSync('/bin/launchctl', ['print', 'system/com.magicmirror.board-adb'],
      { stdio: 'ignore', timeout: 1000, killSignal: 'SIGKILL' }).status === 0,
    // Explicit numeric host makes ADB fail instead of auto-starting a user
    // server if the trusted root daemon disappears between checks.
    run: (args, timeout) => spawnSync('/Library/Application Support/MagicMirror/adb', ['-H', '127.0.0.1', '-P', '5038', ...args], {
      encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
      env: { HOME: homedir(), PATH: '/usr/bin:/bin', ADB_MDNS: '0', ADB_MDNS_AUTO_CONNECT: '0' },
    }),
    wait: ms => new Promise(resolve => setTimeout(resolve, ms)),
  }
}

/** Standby is Android sleep/display OFF, not shutdown or removal of mains power. */
export async function operateTv(action, io = createTvIo()) {
  if (!['awake', 'standby'].includes(action)) throw Error('tv_action_invalid')
  const now = io.now ?? (() => performance.now())
  const deadline = now() + 12000
  const run = args => {
    if (now() >= deadline) throw Error('tv_deadline')
    return io.run(args, Math.max(1, Math.min(3000, Math.ceil(deadline - now()))))
  }
  const ok = (result, step) => {
    const passed = result.status === 0 && !result.error && !result.signal
    if (!passed) {
      const error = result.stderr ?? ''
      const reason = result.error?.code === 'ETIMEDOUT' ? 'tv_command_timeout'
        : /\boffline\b/i.test(error) ? 'tv_transport_offline'
          : /\bunauthorized\b/i.test(error) ? 'tv_transport_unauthorized'
            : /device .*not found|no devices\/emulators found/i.test(error) ? 'tv_transport_missing'
              : /closed|reset by peer/i.test(error) ? 'tv_transport_closed' : 'tv_command_failed'
      io.report?.(step, reason)
    }
    return passed
  }
  let wakelock = false
  try {
    if (!await io.available()) return 'tv_unavailable'
    // One retry only. Explicit SLEEP/WAKEUP are idempotent; never toggle POWER.
    for (let attempt = 0; attempt < 2 && now() < deadline; attempt++) {
      if (attempt > 0) await io.wait(Math.min(350, deadline - now()))
      // Reuse a working transport. A redundant `connect` can stall even while
      // shell requests on the existing trusted connection still succeed.
      let before = await run(['-s', BOARD, 'shell', 'dumpsys', 'power'])
      if (!ok(before, 'power_before')) {
        if (!ok(await run(['connect', BOARD]), 'connect')) continue
        // The server may acknowledge connect before transport authentication
        // becomes usable. Do not consume both attempts in the same instant.
        if (now() < deadline) await io.wait(Math.min(350, deadline - now()))
        before = await run(['-s', BOARD, 'shell', 'dumpsys', 'power'])
        if (!ok(before, 'power_before')) continue
      }
      const current = parseTvPower(before.stdout ?? '')
      const known = ok(before, 'power_before')
      // Before any sleep/wake key; a failure is reported and never gates the command.
      if (!wakelock && known) {
        wakelock = true
        if (!await ensureBoardWakelock({ run: (args, timeout) => run(args, timeout) })) io.report?.('wakelock', 'tv_wakelock_failed')
      }
      // In standby the Android input service need not finish another injected
      // sleep key promptly. A confirmed OFF state needs no second command.
      if (action === 'standby' && known && current.wakefulness === 'Asleep' && current.display === 'OFF') return 'tv_standby'
      if (!(action === 'awake' && known && current.wakefulness === 'Awake' && current.display === 'ON')
        && !ok(await run(['-s', BOARD, 'shell', 'input', 'keyevent', action === 'standby' ? '223' : '224']), 'power_key')) continue
      if (action === 'awake') {
        const activity = await run(['-s', BOARD, 'shell', 'am', 'start', '-W', '-n', HDMI])
        if (!ok(activity, 'hdmi') || !/^Status: ok\s*$/m.test(activity.stdout ?? '')) continue
      }
      for (let check = 0; check < 2 && now() < deadline; check++) {
        const result = await run(['-s', BOARD, 'shell', 'dumpsys', 'power'])
        const power = parseTvPower(result.stdout ?? '')
        if (ok(result, 'power_after') && (action === 'standby'
          ? power.wakefulness === 'Asleep' && power.display === 'OFF'
          : power.wakefulness === 'Awake' && power.display === 'ON')) return `tv_${action}`
        if (check === 0 && now() < deadline) await io.wait(Math.min(350, deadline - now()))
      }
    }
  } catch { /* Raw device/ADB output never enters persistent diagnostics. */ }
  return `tv_${action}_failed`
}

/** The entire sequence runs inside the existing button queue/operation lease. */
export async function operateMirrorControl(action, io) {
  if (!['start', 'stop', 'loop', 'console', 'studio', 'magic', 'desktop', 'music', 'dance'].includes(action)) throw Error('mirror_control_action_invalid')
  const attempt = async (fn, fallback) => { try { return await fn() } catch { return fallback } }
  if (action === 'stop') {
    // Keep the HDMI signal black even after Electron exits or TV standby fails.
    const blackout = io.blackout ? await attempt(() => io.blackout('cover'), 'blackout_cover_failed') : undefined
    const tv = await attempt(() => io.tv('standby'), 'tv_standby_failed')
    const app = await attempt(() => io.app('stop'), 'stop_failed')
    const mouse = io.mouse ? await attempt(() => io.mouse('stop'), 'mouse_stop_failed') : undefined
    const audio = io.resetAudio ? await attempt(() => io.resetAudio(), 'jabra_output_reset_failed') : undefined
    return { app, tv, ...(blackout === undefined ? {} : { blackout }), ...(audio === undefined ? {} : { audio }), ...(mouse === undefined ? {} : { mouse }), outcome: !['stopped', 'already_off', 'stopped_forced'].includes(app)
      ? app : blackout && blackout !== 'blackout_covered' ? blackout : tv !== 'tv_standby' ? tv
        : audio && audio !== 'jabra_output_70' ? audio : mouse && !['mouse_stopped', 'mouse_not_installed'].includes(mouse) ? mouse : app }
  }
  if (action !== 'music' && io.portrait) {
    const portrait = await attempt(() => io.portrait(), 'portrait_failed')
    if (portrait !== 'portrait_ready') return { portrait, tv: 'tv_wake_skipped', outcome: portrait }
  }
  const app = await attempt(() => io.app('start'), 'start_failed')
  if (!['started', 'already_on'].includes(app)) return { app, tv: 'tv_wake_skipped', outcome: app }
  const ready = await attempt(() => io.ready(), false)
  if (!ready) return { app, tv: 'tv_wake_skipped', outcome: `${action}_not_ready` }
  // One reset to the normal speaker levels per accepted MUSIC LOOP or VIDEO LOOP press, before
  // playback starts (owner 2026-11-07: re-pressing a loop returns to the defaults). Never enforce
  // volume during playback: the visitor can use Jabra's physical volume buttons.
  const audio = action === 'music' || (action === 'loop' && io.resetAudio) ? await attempt(() => io.resetAudio(), 'jabra_output_reset_failed') : undefined
  // Console is a separate window; showing it must preserve the current media mode.
  // START selects Conversation, STUDIO Interactive Studio and MAGIC MIRROR the original experience; LOOP leaves the mirror mode alone.
  const command = { start: 'normal', loop: 'play_loop', console: 'show_console', studio: 'studio', magic: 'magic', desktop: 'desktop', music: 'music_loop', dance: 'dance_floor' }[action]
  const reply = await attempt(() => io.mode(command), { status: 'failed', reason: 'operator_command_failed' })
  const valid = reply && ['success', 'failed'].includes(reply.status) && safeOperatorReason(reply.reason)
  const mode = valid ? reply.status : 'failed', modeReason = valid ? reply.reason : 'operator_response_invalid'
  if (mode !== 'success') return { app, mode, modeReason, ...(audio === undefined ? {} : { audio }), tv: 'tv_wake_skipped', outcome: ['music', 'dance', 'loop'].includes(action) && modeReason === 'operator_command_cancelled' ? `${action}_cancelled` : `${action}_mode_failed` }
  // Audio-only mode uses available macOS outputs. TV power, orientation, mouse
  // and the HDMI black cover are independent and must not gate music.
  if (action === 'music') return { app, mode, modeReason, audio, tv: 'tv_unchanged', outcome: 'music_preparing' }
  // Remove the cover only after the actual renderer/mode acknowledgement.
  if (io.blackout) {
    const blackout = await attempt(() => io.blackout('clear'), 'blackout_clear_failed')
    if (blackout !== 'blackout_cleared') return { app, mode, modeReason, blackout, tv: 'tv_wake_skipped', outcome: blackout }
  }
  const tv = await attempt(() => io.tv('awake'), 'tv_awake_failed')
  const mouse = ['console', 'desktop'].includes(action) && tv === 'tv_awake' && io.mouse
    ? await attempt(() => io.mouse('start'), 'mouse_start_failed') : undefined
  // All three voice buttons share the same output calibration. Wait for the
  // wake mic to settle because opening it can recall another Jabra volume.
  // The separate call-path reset runs in Main when the conversation starts.
  let output = audio
  if (['start', 'magic', 'studio'].includes(action) && io.resetAudio) {
    await (io.settle ?? io.wait ?? (ms => new Promise(done => setTimeout(done, ms))))(6000)
    output = await attempt(() => io.resetAudio(), 'jabra_output_reset_failed')
  }
  return { app, mode, modeReason, tv, ...(output === undefined ? {} : { audio: output }), ...(mouse === undefined ? {} : { mouse }), outcome: tv === 'tv_awake'
    ? mouse && !['mouse_started', 'mouse_not_installed'].includes(mouse) ? mouse
      : { console: 'console_shown', loop: 'loop_playing', studio: 'studio_ready', magic: 'magic_ready', desktop: 'desktop_shown', music: 'music_preparing', dance: 'dance_preparing' }[action] ?? app : tv }
}
