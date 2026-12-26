import { describe, expect, it, vi } from 'vitest'
import { appendFileSync, readSync, renameSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
// @ts-expect-error Plain JavaScript shared with the deployed CLI.
import { BUTTON_SOUNDS, buttonChime, debounceAfter, dropReason, createReadinessReader, mirrorRendererReady, waitForMirrorReady, operateButton, parseLaunchdState, parseProcessSnapshot, parseQueuedRequest, processTree, stopQueued } from '../../scripts/raven-button.mjs'
// @ts-expect-error Plain JavaScript shared with the deployed CLI.
import { operateMirrorControl } from '../../scripts/mirror-tv-control.mjs'
// @ts-expect-error Plain JavaScript shared with the deployed CLI.
import { sendOperatorCommand } from '../../scripts/operator-command.mjs'
// @ts-expect-error Plain JavaScript config generator.
import { ravenButtonMapping } from '../../scripts/raven-button-karabiner.mjs'

const off = { loaded: false, pid: null }
const running = { loaded: true, pid: 123 }
const child = (pid: number, ppid: number, extra = {}) => ({
  pid, ppid, started: 'Sat Oct 17 10:00:00 2026', status: 'S', command: `/fixture/process-${pid}`, ...extra,
})
const operations = (launch: ReturnType<typeof vi.fn>) => launch.mock.calls.map(([operation]) => operation)
function clock() {
  let time = 0
  return { now: () => time, wait: vi.fn(async (ms: number) => { time += ms }), advance: (ms: number) => { time += ms } }
}

describe('readiness before waking TV', () => {
  const since = Date.parse('2026-10-17T02:00:00Z')
  const marker = (value: string) => `${value} at=2026-10-17T02:00:01Z\n`
  const ready = marker('MAIN_READY platform=darwin') + marker('WINDOW_LOADED window=mirror') + marker('RENDERER_READY window=mirror')
  it('reads only new bytes, joins partial writes and resets on rotation, truncation and process changes', () => {
    const dir = mkdtempSync(join(tmpdir(), 'mirror-readiness-')), log = join(dir, 'app.log')
    try {
      const read = vi.fn(readSync), isReady = createReadinessReader(log, read)
      expect(isReady(since, 1)).toBe(false)
      writeFileSync(log, ready.trimEnd())
      expect(isReady(since, 1)).toBe(false)
      appendFileSync(log, '\n')
      expect(isReady(since, 1)).toBe(true)
      expect(isReady(since, 1)).toBe(true)
      expect(read.mock.calls).toHaveLength(2)
      expect(read.mock.calls[1]?.slice(-2)).toEqual([1, ready.length - 1])
      expect(isReady(since + 2000, 2)).toBe(false)
      expect(isReady(since, 1)).toBe(true)
      renameSync(log, log + '.old')
      writeFileSync(log, 'x'.repeat(70000) + '\n')
      expect(isReady(since, 1)).toBe(false)
      appendFileSync(log, ready)
      expect(isReady(since, 1)).toBe(true)
      writeFileSync(log, marker('RENDERER_READY window=mirror'))
      expect(isReady(since, 1)).toBe(false)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
  it('requires current-Main load and renderer readiness, ignoring old sessions and Console', () => {
    expect(mirrorRendererReady(ready, since)).toBe(true)
    expect(mirrorRendererReady(ready, since + 2000)).toBe(false)
    expect(mirrorRendererReady(ready.replaceAll('window=mirror', 'window=console'), since)).toBe(false)
    expect(mirrorRendererReady(marker('RENDERER_READY window=mirror'), since)).toBe(false)
    expect(mirrorRendererReady(ready.trimEnd(), since)).toBe(false)
  })
  it.each(['APP_EXIT code=0', 'RENDERER_GONE window=mirror', 'WINDOW_RECREATED window=mirror', 'MAIN_READY platform=darwin'])(
    'invalidates readiness after %s', event => expect(mirrorRendererReady(ready + marker(event), since)).toBe(false))
  it('accepts a recovered renderer only after load and bridge readiness return', () => {
    const crash = ready + marker('RENDERER_GONE window=mirror')
    expect(mirrorRendererReady(crash + marker('RENDERER_READY window=mirror'), since)).toBe(false)
    expect(mirrorRendererReady(crash + marker('WINDOW_LOADED window=mirror') + marker('RENDERER_READY window=mirror'), since)).toBe(true)
  })
  it('does not mistake a PID for a ready app', async () => {
    const time = clock()
    expect(await waitForMirrorReady({ ...time, state: async () => running,
      processes: async () => [{ pid: 123, started: '2026-10-17T02:00:00Z' }], isReady: async () => false })).toBe(false)
    expect(time.now()).toBe(10000)
  })
  it('checks the same Main still owns the ready markers', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValue(off)
    expect(await waitForMirrorReady({ ...clock(), state,
      processes: async () => [{ pid: 123, started: '2026-10-17T02:00:00Z' }], isReady: async () => true })).toBe(false)
  })
})

describe('button queue decisions', () => {
  const none = { action: '', at: 0 }, t = 1_800_000_000_000
  it('debounces only a direct repeat of the last successful press', () => {
    const stop1 = { action: 'stop', at: t }, music = { action: 'music', at: t + 1000 }, stop2 = { action: 'stop', at: t + 2000 }
    expect(dropReason(stop2, debounceAfter(stop1, 'stopped'), t + 2100)).toBe('debounced')
    expect(dropReason({ action: 'stop', at: t + 3000 }, debounceAfter(stop1, 'stopped'), t + 3100)).toBeNull()
    expect(dropReason({ action: 'stop', at: t - 1 }, debounceAfter(stop1, 'stopped'), t + 100)).toBeNull()
    // STOP, a MUSIC LOOP press that ran without success, STOP: the second STOP still runs.
    for (const outcome of ['music_cancelled', 'music_not_ready', 'music_mode_failed', 'tv_awake_failed', 'start_failed', 'portrait_failed']) {
      const previous = debounceAfter(music, outcome)
      expect(previous).toEqual(none)
      expect(dropReason(stop2, previous, t + 2100)).toBeNull()
      // The persisted cleared reference is no press a later worker could restore.
      expect(parseQueuedRequest(JSON.stringify(previous))).toBeNull()
    }
    expect(dropReason(stop2, debounceAfter(music, 'music_preparing'), t + 2100)).toBeNull()
    expect(dropReason({ action: 'music', at: t + 2500 }, debounceAfter(music, 'music_preparing'), t + 2600)).toBe('debounced')
    expect(Object.keys(BUTTON_SOUNDS).every(outcome => debounceAfter(music, outcome).action === 'music')).toBe(true)
  })
  it('lets a waiting STOP supersede earlier mode presses, and plays Basso for an expired press', () => {
    for (const action of ['start', 'loop', 'console', 'studio', 'magic', 'desktop', 'music', 'dance']) {
      expect(dropReason({ action, at: t }, none, t + 1000, true)).toBe('superseded_by_stop')
      expect(dropReason({ action, at: t - 121000 }, none, t, true)).toBe('superseded_by_stop') // no failure chime before the STOP
      expect(dropReason({ action, at: t }, none, t + 1000, false)).toBeNull()
    }
    expect(dropReason({ action: 'stop', at: t }, none, t + 1000, true)).toBeNull()
    expect(dropReason({ action: 'stop', at: t - 121000 }, none, t, true)).toBe('expired')
    expect(buttonChime('expired')).toBe('Basso')
    expect(buttonChime('superseded_by_stop')).toBeNull()
    expect(buttonChime('debounced')).toBeNull()
    expect(buttonChime('stopped')).toBe('Tink')
    expect(buttonChime('studio_ready')).toBe('Glass')
    expect(buttonChime('magic_ready')).toBe('Glass')
    expect(buttonChime('start_mode_failed', 'operator_command_timeout')).toBe('Basso')
  })
  it('lets a queued STOP end every mode acknowledgement wait, without a failure chime or TV wake', async () => {
    const queue = mkdtempSync(join(tmpdir(), 'mm-button-queue-'))
    try {
      writeFileSync(join(queue, `${'9'.padStart(24, '0')}-1.json`), JSON.stringify({ action: 'stop', at: Date.now() }))
      const publish = vi.fn(async () => undefined)
      const mailbox = { now: () => Date.now(), monotonicNow: () => performance.now(), uuid: () => '00000000-0000-4000-8000-000000000000',
        wait: async () => undefined, prepare: async () => undefined, publish, readResponse: async () => null, cleanup: async () => undefined,
        cancelled: () => stopQueued(queue) }
      for (const [action, command] of [['start', 'normal'], ['studio', 'studio'], ['magic', 'magic'], ['console', 'show_console'], ['desktop', 'desktop'], ['loop', 'play_loop'], ['music', 'music_loop'], ['dance', 'dance_floor']]) {
        const tv = vi.fn(), mode = vi.fn((sent: string) => sendOperatorCommand(sent, mailbox))
        const result = await operateMirrorControl(action, { app: async () => 'already_on', ready: async () => true, mode, tv, resetAudio: async () => 'jabra_output_70' })
        expect(mode).toHaveBeenCalledWith(command)
        expect(result).toMatchObject({ modeReason: 'operator_command_cancelled', tv: 'tv_wake_skipped' })
        expect(buttonChime(result.outcome, result.modeReason)).toBeNull()
        expect(tv).not.toHaveBeenCalled()
      }
      expect(publish).not.toHaveBeenCalled()
    } finally { rmSync(queue, { recursive: true, force: true }) }
    // The worker gives that cancel to every mode, not only the loop modes.
    expect(readFileSync(new URL('../../scripts/raven-button.mjs', import.meta.url), 'utf8')).toContain('cancelled: () => stopQueued(queue) })')
  })
})

describe('Raven launchd button', () => {
  it('sees only a complete, fresh queued STOP', () => {
    const queue = mkdtempSync(join(tmpdir(), 'mm-button-queue-'))
    try {
      const now = 1_800_000_000_000
      writeFileSync(join(queue, `${'1'.padStart(24, '0')}-1.json`), JSON.stringify({ action: 'music', at: now }))
      writeFileSync(join(queue, `${'2'.padStart(24, '0')}-1.json.tmp`), JSON.stringify({ action: 'stop', at: now }))
      expect(stopQueued(queue, now)).toBe(false) // a partial write is not a press yet
      writeFileSync(join(queue, `${'3'.padStart(24, '0')}-1.json`), JSON.stringify({ action: 'stop', at: now - 121000 }))
      expect(stopQueued(queue, now)).toBe(false) // an expired STOP is ignored
      writeFileSync(join(queue, `${'4'.padStart(24, '0')}-1.json`), JSON.stringify({ action: 'stop', at: now }))
      expect(stopQueued(queue, now)).toBe(true)
    } finally { rmSync(queue, { recursive: true, force: true }) }
  })
  it('rejects malformed or partial queue files instead of throwing', () => {
    expect(parseQueuedRequest('{"action":"start","at":1')).toBeNull()
    expect(parseQueuedRequest('')).toBeNull()
    expect(parseQueuedRequest('null')).toBeNull()
    expect(parseQueuedRequest('{"action":"reboot","at":1}')).toBeNull()
    expect(parseQueuedRequest('{"action":"show_console","at":1}')).toBeNull()
    expect(parseQueuedRequest('{"action":"Studio","at":1}')).toBeNull()
    expect(parseQueuedRequest('{"action":"studio","at":"1"}')).toBeNull()
    expect(parseQueuedRequest('{"action":"stop","at":5}')).toEqual({ action: 'stop', at: 5 })
    expect(parseQueuedRequest('{"action":"loop","at":6}')).toEqual({ action: 'loop', at: 6 })
    expect(parseQueuedRequest('{"action":"console","at":7}')).toEqual({ action: 'console', at: 7 })
    expect(parseQueuedRequest('{"action":"studio","at":8}')).toEqual({ action: 'studio', at: 8 })
    expect(parseQueuedRequest('{"action":"magic","at":8}')).toEqual({ action: 'magic', at: 8 })
    expect(parseQueuedRequest('{"action":"desktop","at":9}')).toEqual({ action: 'desktop', at: 9 })
  })
  it.each(['kickstart', 'bootstrap'])('starts a stopped job through %s', async operation => {
    const state = vi.fn().mockResolvedValueOnce({ loaded: operation === 'kickstart', pid: null }).mockResolvedValue({ pid: 123 })
    const launch = vi.fn(async () => true)
    expect(await operateButton('start', { state, launch, wait: vi.fn() })).toBe('started')
    expect(operations(launch)).toEqual([operation])
  })
  it('is idempotent for running starts and stopped stops', async () => {
    const launch = vi.fn(), wait = vi.fn()
    expect(await operateButton('start', { state: async () => ({ pid: 1 }), launch, wait })).toBe('already_on')
    expect(await operateButton('stop', { state: async () => off, launch, wait })).toBe('already_off')
    expect(launch).not.toHaveBeenCalled()
  })
  it('accepts a start racing a KeepAlive launch without a second launch', async () => {
    const state = vi.fn().mockResolvedValueOnce({ loaded: true, pid: null }).mockResolvedValue(running)
    const launch = vi.fn(async () => false)
    expect(await operateButton('start', { state, launch, ...clock() })).toBe('started')
    expect(operations(launch)).toEqual(['kickstart'])
  })
  it('reports a failed start when no process appeared', async () => {
    expect(await operateButton('start', { state: async () => off, launch: async () => false, ...clock() })).toBe('start_failed')
  })
  it('bounds a start that never produces a PID', async () => {
    const time = clock(), launch = vi.fn(async () => true)
    expect(await operateButton('start', { state: async () => off, launch, ...time })).toBe('start_timeout')
    expect(time.now()).toBe(10000)
    expect(operations(launch)).toEqual(['bootstrap'])
  })
  it('sends exactly one TERM, waits for exit zero, and unloads the stopped job', async () => {
    let unloaded = false
    const launch = vi.fn(async (operation: string) => { if (operation === 'bootout') unloaded = true; return true })
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce(running)
      .mockImplementation(async () => unloaded ? off : { loaded: true, pid: null, exit: 0 })
    expect(await operateButton('stop', { state, launch, ...clock() })).toBe('stopped')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('unloads a frozen job after 25 seconds without a second TERM', async () => {
    let unloaded = false
    const launch = vi.fn(async (operation: string) => { if (operation === 'bootout') unloaded = true; return true }), time = clock()
    expect(await operateButton('stop', { state: async () => unloaded ? off : running, launch, ...time })).toBe('stopped_forced')
    expect(operations(launch)).toEqual(['term', 'bootout'])
    expect(time.wait).toHaveBeenCalledTimes(50)
    expect(time.now()).toBe(25000)
  })
  it('unloads a restart that occurred during intentional stop', async () => {
    let unloaded = false
    const launch = vi.fn(async (operation: string) => { if (operation === 'bootout') unloaded = true; return true })
    const state = vi.fn().mockResolvedValueOnce(running).mockImplementation(async () => unloaded ? off : { loaded: true, pid: 456 })
    expect(await operateButton('stop', { state, launch, ...clock() })).toBe('stopped_forced')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('unloads the PID-less gap after a signal exit before KeepAlive can restart', async () => {
    let unloaded = false
    const launch = vi.fn(async (operation: string) => { if (operation === 'bootout') unloaded = true; return true })
    const state = vi.fn().mockResolvedValueOnce(running).mockImplementation(async () => unloaded ? off : { loaded: true, pid: null, exit: NaN })
    expect(await operateButton('stop', { state, launch, ...clock() })).toBe('stopped_forced')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it.each([NaN, 1, 0])('unloads an initial PID-less job with last exit %s', async exit => {
    let unloaded = false
    const launch = vi.fn(async () => { unloaded = true; return true })
    const state = async () => unloaded ? off : { loaded: true, pid: null, exit }
    expect(await operateButton('stop', { state, launch, ...clock() })).toBe(exit === 0 ? 'stopped' : 'stopped_forced')
    expect(operations(launch)).toEqual(['bootout'])
  })
  it('still unloads when TERM races the process exit and fails', async () => {
    let unloaded = false
    const launch = vi.fn(async (operation: string) => { if (operation === 'bootout') unloaded = true; return operation === 'bootout' })
    expect(await operateButton('stop', { state: async () => unloaded ? off : running, launch, ...clock() })).toBe('stopped_forced')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('still unloads after a failed state probe during shutdown', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockRejectedValueOnce(Error('probe_failed')).mockResolvedValue(off)
    const launch = vi.fn(async () => true)
    expect(await operateButton('stop', { state, launch, ...clock() })).toBe('stopped_forced')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it.each([true, false])('does not claim a stop while the job remains loaded (bootout result %s)', async accepted => {
    const state = async () => ({ loaded: true, pid: null }), launch = vi.fn(async () => accepted)
    expect(await operateButton('stop', { state, launch, ...clock() })).toBe('stop_failed')
    expect(operations(launch)).toEqual(['bootout'])
  })
  it('accepts a failed bootout only after verifying the job is absent', async () => {
    const state = vi.fn().mockResolvedValueOnce({ loaded: true, pid: null }).mockResolvedValue(off)
    expect(await operateButton('stop', { state, launch: async () => false, ...clock() })).toBe('stopped_forced')
  })
  it('counts slow launchctl calls against the stop deadline and bounds their timeouts', async () => {
    let unloaded = false
    const time = clock(), state = vi.fn(async (timeout: number) => { time.advance(Math.min(timeout, 1000)); return unloaded ? off : running })
    const launch = vi.fn(async (operation: string, timeout: number) => {
      time.advance(Math.min(timeout, operation === 'bootout' ? 20000 : 2000))
      if (operation === 'bootout') unloaded = true
      return true
    })
    expect(await operateButton('stop', { state, launch, ...time })).toBe('stopped_forced')
    expect(time.now()).toBeLessThanOrEqual(55000)
    expect(time.wait.mock.calls.length).toBeLessThan(50)
    expect(state.mock.calls.every(([timeout]) => timeout > 0 && timeout <= 1000)).toBe(true)
    expect(launch.mock.calls.every(([operation, timeout]) => timeout > 0 && timeout <= (operation === 'bootout' ? 25000 : 2000))).toBe(true)
  })
  it('waits for captured reparented children and grandchildren, without acting on unrelated processes', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ loaded: true, pid: null, exit: 0 }).mockResolvedValue(off)
    const processes = vi.fn().mockResolvedValueOnce([child(789, 456), child(123, 1), child(456, 123), child(999, 1)])
      .mockResolvedValueOnce([child(456, 1), child(789, 1), child(999, 1)]).mockResolvedValue([child(999, 1)])
    const launch = vi.fn(async () => true), time = clock()
    expect(await operateButton('stop', { state, launch, processes, ...time })).toBe('stopped')
    expect(processes).toHaveBeenCalledTimes(3)
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('reports a surviving captured child after the bounded cleanup check', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ loaded: true, pid: null, exit: 0 }).mockResolvedValue(off)
    const processes = vi.fn().mockResolvedValueOnce([child(123, 1), child(456, 123)]).mockResolvedValue([child(456, 1)])
    const launch = vi.fn(async () => true), time = clock()
    expect(await operateButton('stop', { state, launch, processes, ...time })).toBe('stop_processes_remaining')
    expect(time.now()).toBe(23500)
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('counts slow process probes against the cleanup deadline', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ loaded: true, pid: null, exit: 0 }).mockResolvedValue(off)
    const time = clock(), processes = vi.fn(async (timeout: number) => {
      time.advance(timeout)
      return [child(123, 1), child(456, 123)]
    })
    expect(await operateButton('stop', { state, processes, launch: async () => true, ...time })).toBe('stop_processes_remaining')
    expect(time.now()).toBe(24500)
    expect(processes.mock.calls.length).toBeLessThan(50)
  })
  it.each([false, true])('allows launchd its 20-second forced-exit interval (job removal delayed: %s)', async jobDelayed => {
    let unloaded = false
    const time = clock(), state = async () => unloaded && (!jobDelayed || time.now() >= 45000) ? off : running
    const launch = vi.fn(async (operation: string) => { if (operation === 'bootout') unloaded = true; return true })
    const processes = async () => time.now() < 45000 ? [child(123, 1), child(456, 123)] : []
    expect(await operateButton('stop', { state, launch, processes, ...time })).toBe('stopped_forced')
    expect(time.now()).toBe(45000)
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('also verifies the children of an observed restart before reporting a stop', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ loaded: true, pid: 789 }).mockResolvedValue(off)
    const processes = vi.fn().mockResolvedValueOnce([child(123, 1), child(456, 123)])
      .mockResolvedValueOnce([child(789, 1), child(900, 789)]).mockResolvedValue([child(900, 1)])
    const launch = vi.fn(async () => true)
    expect(await operateButton('stop', { state, processes, launch, ...clock() })).toBe('stop_processes_remaining')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('does not mistake zombies or reused PIDs for live captured children', async () => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ loaded: true, pid: null, exit: 0 }).mockResolvedValue(off)
    const processes = vi.fn().mockResolvedValueOnce([child(123, 1), child(456, 123), child(789, 123)])
      .mockResolvedValue([child(456, 1, { started: 'Sat Oct 17 11:00:00 2026' }), child(789, 1, { status: 'Z' })])
    expect(await operateButton('stop', { state, processes, launch: async () => true, ...clock() })).toBe('stopped')
  })
  it.each(['capture', 'verification'])('reports unverified cleanup on a failed %s probe but still unloads', async failure => {
    const state = vi.fn().mockResolvedValueOnce(running).mockResolvedValueOnce({ loaded: true, pid: null, exit: 0 }).mockResolvedValue(off)
    const processes = failure === 'capture' ? vi.fn().mockRejectedValue(Error('ps_failed'))
      : vi.fn().mockResolvedValueOnce([child(123, 1)]).mockRejectedValue(Error('ps_failed'))
    const launch = vi.fn(async () => true)
    expect(await operateButton('stop', { state, processes, launch, ...clock() })).toBe('stop_cleanup_unverified')
    expect(operations(launch)).toEqual(['term', 'bootout'])
  })
  it('parses only explicit launchd absence and rejects failed state probes', () => {
    expect(parseLaunchdState({ status: 0, stdout: 'state = running\n\tpid = 123\n\tlast exit code = 0\n' })).toEqual({ ...running, exit: 0 })
    expect(parseLaunchdState({ status: 0, stdout: '\tlast exit code = 0\n' })).toEqual({ loaded: true, pid: null, exit: 0 })
    expect(parseLaunchdState({ status: 113, stderr: 'Could not find service "com.magicmirror.launchagent" in domain for user gui:501' })).toEqual(off)
    for (const result of [
      { status: 1, stderr: 'Operation not permitted' },
      { status: null, error: Error('ETIMEDOUT') },
      { status: null, signal: 'SIGKILL', stderr: 'Could not find service ' },
    ]) expect(() => parseLaunchdState(result)).toThrow('launchd_state_unavailable')
  })
  it('parses process metadata with spaced paths and builds just the observed family', () => {
    const processes = parseProcessSnapshot(' 123 1 Sat Oct 17 10:00:00 2026 S /fixture/Electron App\n 789 456 Sat Oct 17 10:00:00 2026 S /fixture/grandchild\n 456 123 Sat Oct 17 10:00:00 2026 S /fixture/child\n 999 1 Sat Oct 17 10:00:00 2026 S /fixture/unrelated\n')
    expect(processTree(processes, 123).map((item: { pid: number }) => item.pid)).toEqual([123, 789, 456])
    expect(processes[0].command).toBe('/fixture/Electron App')
    expect(() => parseProcessSnapshot('partial process row')).toThrow('process_snapshot_invalid')
  })
  it.each(['start', 'stop', 'loop', 'console', 'studio', 'magic', 'desktop', 'music', 'dance'])('provides an executable canonical %s wrapper without launching it', action => {
    const path = new URL(`../../deploy/macos/magic-mirror-${action}.sh`, import.meta.url)
    expect(statSync(path).mode & 0o111).not.toBe(0)
    expect(readFileSync(path, 'utf8')).toBe(`#!/bin/zsh\nset -eu\nexec /bin/zsh /Users/novalien0424/magic-mirror/deploy/macos/raven-button.sh ${action}\n`)
  })
  it('installs a signed wrapper for every Stream Deck key, with STUDIO under START', () => {
    const installer = readFileSync(new URL('../../deploy/macos/install-stream-deck-controls.sh', import.meta.url), 'utf8')
    expect(installer.match(/^for action in (.+); do$/gm)).toEqual(Array(2).fill('for action in start stop loop console studio magic desktop music dance volume-up volume-down music-previous music-next; do'))
    for (const [action, label] of [['start', 'Start'], ['stop', 'Stop'], ['loop', 'Play Loop'], ['console', 'Console'], ['studio', 'Studio'], ['magic', 'Original'], ['desktop', 'Desktop'], ['music', 'Music Loop'], ['dance', 'Dance Floor'], ['volume-up', 'Volume Up'], ['volume-down', 'Volume Down'], ['music-previous', 'Previous Song'], ['music-next', 'Next Song']]) {
      expect(installer).toContain(`    ${action}) label='${label} Magic Mirror' ;;`)
    }
    for (const key of ['volume-up', 'volume-down', 'music-next', 'music-previous']) {
      expect(readFileSync(new URL(`../../deploy/macos/magic-mirror-${key}.sh`, import.meta.url), 'utf8')).toContain(`raven-button.sh ${key}\n`)
    }
  })
  it('packages the Controls, Playback and Music pages with their correct navigation and STOP', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'mm-deck-')))
    try {
      for (const name of ['Start', 'Stop', 'Play Loop', 'Console', 'Studio', 'Original', 'Desktop', 'Music Loop', 'Dance Floor', 'Volume Up', 'Volume Down', 'Previous Song', 'Next Song']) mkdirSync(join(root, `${name} Magic Mirror.app`))
      const built = spawnSync('/usr/bin/python3', [fileURLToPath(new URL('../../scripts/prepare-stream-deck-profile.py', import.meta.url)), root], { encoding: 'utf8' })
      expect(built.status).toBe(0)
      const listed = spawnSync('/usr/bin/unzip', ['-Z1', join(root, 'Magic Mirror.streamDeckProfile')], { encoding: 'utf8' }).stdout.split('\n')
      const read = (path: string) => JSON.parse(spawnSync('/usr/bin/unzip', ['-p', join(root, 'Magic Mirror.streamDeckProfile'), path], { encoding: 'utf8' }).stdout)
      const umbrellas = listed.filter(n => /^Profiles\/[0-9A-F-]+\.sdProfile\/manifest\.json$/.test(n)).map(n => ({ id: n.split('/')[1].replace('.sdProfile', ''), ...read(n) }))
      const keys = (name: string) => {
        const umbrella = umbrellas.find(u => u.Name === name)!
        return read(`Profiles/${umbrella.id}.sdProfile/Profiles/${umbrella.Pages.Current.toUpperCase()}/manifest.json`).Controllers[0].Actions
      }
      const target = (action: { Actions: Array<{ Actions: Array<{ UUID: string; Settings: Record<string, string> }> }> }) => {
        const [open, change] = action.Actions[0].Actions
        expect(open.UUID).toBe('com.elgato.streamdeck.system.open')
        expect(change.UUID).toBe('com.elgato.streamdeck.profile.rotate')
        return { app: open.Settings.path, profile: umbrellas.find(u => u.id === change.Settings.ProfileUUID)?.Name }
      }
      const main = keys('Magic Mirror'), playback = keys('Magic Mirror Playback')
      expect(Object.keys(main).sort()).toEqual(['0,0', '0,1', '1,0', '1,1', '2,0', '2,1', '3,0', '3,1'])
      expect([0, 1].map(y => [0, 1, 2, 3].map(x => main[`${x},${y}`].States[0].Title))).toEqual([
        ['MIRROR\nCHAT', 'MUSIC\nLOOP', 'VIDEO\nLOOP', 'CONTROLS'],
        ['MAGIC\nMIRROR', 'STUDIO', 'DANCE\nFLOOR', 'STOP'],
      ])
      for (const [position, app] of Object.entries({ '0,0': 'Start', '0,1': 'Original', '1,1': 'Studio', '2,1': 'Dance Floor', '3,1': 'Stop' })) {
        expect(main[position].UUID).toBe('com.elgato.streamdeck.system.open')
        expect(main[position].Settings.path).toBe(`"${join(root, app + ' Magic Mirror.app')}"`)
      }
      const controls = keys('Magic Mirror Controls')
      expect(main['3,0'].UUID).toBe('com.elgato.streamdeck.profile.rotate')
      expect(main['3,0'].Settings.ProfileUUID).toBe(umbrellas.find(u => u.Name === 'Magic Mirror Controls')!.id)
      expect(Object.keys(controls).sort()).toEqual(['0,0', '0,1', '1,0', '3,1'])
      expect(controls['0,0'].Settings.path).toContain('Console Magic Mirror.app')
      expect(controls['1,0'].Settings.path).toContain('Desktop Magic Mirror.app')
      expect(controls['0,1'].UUID).toBe('com.elgato.streamdeck.profile.rotate')
      expect(controls['0,1'].Settings.ProfileUUID).toBe(umbrellas.find(u => u.Name === 'Magic Mirror')!.id)
      expect(target(controls['3,1'])).toEqual({ app: `"${join(root, 'Stop Magic Mirror.app')}"`, profile: 'Magic Mirror' })
      expect(target(main['2,0'])).toEqual({ app: `"${join(root, 'Play Loop Magic Mirror.app')}"`, profile: 'Magic Mirror Playback' })
      expect(target(main['1,0'])).toEqual({ app: `"${join(root, 'Music Loop Magic Mirror.app')}"`, profile: 'Magic Mirror Music' })
      expect(Object.keys(playback).sort()).toEqual(['0,0', '0,1', '3,1'])
      expect(playback['0,0'].Settings.path).toContain('Volume Up Magic Mirror.app')
      expect(playback['0,1'].Settings.path).toContain('Volume Down Magic Mirror.app')
      expect(target(playback['3,1'])).toEqual({ app: `"${join(root, 'Stop Magic Mirror.app')}"`, profile: 'Magic Mirror' })
      // Music page: three plugin folder keys (titled at run time), Previous/Next, VOL± and STOP back.
      const music = keys('Magic Mirror Music')
      expect(Object.keys(music).sort()).toEqual(['0,0', '0,1', '1,0', '1,1', '2,0', '2,1', '3,0', '3,1'])
      expect([music['0,0'], music['1,0'], music['2,0']].map(a => [a.UUID, a.Settings.slot, a.States[0].Title]))
        .toEqual([1, 2, 3].map(slot => ['com.magicmirror.controls.folder', slot, '']))
      expect(music['0,1'].Settings.path).toContain('Previous Song Magic Mirror.app')
      expect(music['1,1'].Settings.path).toContain('Next Song Magic Mirror.app')
      expect(music['3,0'].Settings.path).toContain('Volume Up Magic Mirror.app')
      expect(music['2,1'].Settings.path).toContain('Volume Down Magic Mirror.app')
      expect(target(music['3,1'])).toEqual({ app: `"${join(root, 'Stop Magic Mirror.app')}"`, profile: 'Magic Mirror' })
      expect(JSON.parse(spawnSync('/usr/bin/unzip', ['-p', join(root, 'Magic Mirror.streamDeckProfile'), 'package.json'], { encoding: 'utf8' }).stdout).RequiredPlugins)
        .toContain('com.magicmirror.controls')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })
  it('keeps Remote Console off the button queue, the TV, the mouse and the Stream Deck', () => {
    const path = new URL('../../deploy/macos/magic-mirror-remote-console.sh', import.meta.url)
    const script = readFileSync(path, 'utf8')
    const installer = readFileSync(new URL('../../deploy/macos/install-remote-console.sh', import.meta.url), 'utf8')
    expect(statSync(path).mode & 0o111).not.toBe(0)
    expect(statSync(new URL('../../deploy/macos/install-remote-console.sh', import.meta.url)).mode & 0o111).not.toBe(0)
    expect(script).toContain('/Users/novalien0424/magic-mirror/scripts/operator-command.mjs show_console_main ')
    expect(script).not.toMatch(/raven-button|mirror-tv-control|mirror-mouse|afplay|launchctl (kickstart|bootstrap|kill)/)
    expect(installer).toContain('destination="$HOME/Desktop/$label.app"')
    expect(installer).toContain('identifier=com.magicmirror.control.remote-console')
    expect(installer).not.toMatch(/Magic Mirror Controls|prepare-stream-deck-profile/)
    expect(readFileSync(new URL('../../deploy/macos/install-stream-deck-controls.sh', import.meta.url), 'utf8')).not.toContain('remote')
  })
  it('requires the observed device address and consumes both keys only on that device', () => {
    expect(() => ravenButtonMapping(undefined)).toThrow('observed_bluetooth_device_address_required')
    const mapping = ravenButtonMapping('12:34:56:78:90:ab')
    expect(mapping.rules[0].manipulators).toHaveLength(2)
    for (const item of mapping.rules[0].manipulators) {
      expect(item.conditions).toEqual([{ type: 'device_if', identifiers: [{ device_address: '12:34:56:78:90:ab' }] }])
      expect(item.to[0]).not.toHaveProperty('key_code')
      expect(item.to[0].repeat).toBe(false)
    }
  })
})
