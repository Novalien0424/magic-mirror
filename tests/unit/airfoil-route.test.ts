import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AIRFOIL_LOCAL_ID, AIRFOIL_SOURCE, AIRPLAY_DISCOVERY_RETRY_MS, AIRPLAY_KNOWN_MS, AIRPLAY_START_WAIT_MS, airfoilKind, createAirfoilRoute, parseAirfoilSpeakers } from '../../src/main/airfoil-route'
import { parseSpeakerLevels } from '../../src/main/speaker-levels'

const LIST = [
  `${AIRFOIL_LOCAL_ID}\tComputer\tfalse`,
  'AA-BB-CC-00-11-22:output\tA1\tfalse',
  'AABBCC001133@EDIFIER M330 Ⅱ 1133\tEDIFIER M330 Ⅱ 1133\tfalse',
  'AABBCC001144@Macmini\tMacmini\tfalse',
  'AABBCC001155@tranScreen\ttranScreen\tfalse',
].join('\n')

function fakeAirfoil(listing = LIST) {
  const connected = new Set<string>(), volumes = new Map<string, number>(), calls: string[] = []
  let failList = false
  const run = vi.fn(async (script: string, args: string[] = []) => {
    if (script.includes('every speaker') && !args.length) {
      if (failList) throw Error('not running')
      return parseAirfoilSpeakers(listing).map(s => `${s.id}\t${s.name}\t${connected.has(s.id)}`).join('\n')
    }
    if (script.includes('current audio source')) { calls.push(`source:${args[0]}`); return args[0]! }
    if (script.includes('connect to')) { connected.add(args[0]!); volumes.set(args[0]!, Number(args[1])); return 'true' }
    if (script.includes('disconnect from')) { args.forEach(id => connected.delete(id)); return '' }
    volumes.set(args[0]!, Number(args[1])); return ''
  })
  return { run, connected, volumes, calls, failList: (on: boolean) => { failList = on } }
}

describe('Airfoil venue route', () => {
  it('drives only the venue speakers: Computer, Bluetooth outputs and EDIFIER AirPlay speakers', () => {
    expect(parseAirfoilSpeakers(LIST).map(airfoilKind)).toEqual(['local', 'bluetooth', 'airplay', undefined, undefined])
    expect(airfoilKind({ id: 'x@EDIFIER M330 Ⅱ 1234', name: 'Edifier M330 Ⅱ 1234' })).toBe('airplay')
  })

  it('sets the music source, connects, then raises the flag and reports counts only', async () => {
    const airfoil = fakeAirfoil(), flags: boolean[] = [], report = vi.fn(), degraded = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async on => { flags.push(on) }, pollMs: 5 })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.calls).toContain(`source:${AIRFOIL_SOURCE}`)
    expect([...airfoil.connected].sort()).toEqual(['AABBCC001133@EDIFIER M330 Ⅱ 1133', 'AA-BB-CC-00-11-22:output', AIRFOIL_LOCAL_ID].sort())
    expect(airfoil.volumes.get('AABBCC001133@EDIFIER M330 Ⅱ 1133')).toBe(0.7)
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1)
    expect(flags).toEqual([false, true])
    // A dropped speaker (A1 leaving Bluetooth) is reconnected on the next poll.
    airfoil.connected.delete('AA-BB-CC-00-11-22:output')
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_speaker_reconnected', { speakers: 1 }))
    // AirPlay speakers follow the group level; local and Bluetooth stay at 1 (device volumes rule).
    route.setLevel(0.42)
    await vi.waitFor(() => expect(airfoil.volumes.get('AABBCC001133@EDIFIER M330 Ⅱ 1133')).toBe(0.42))
    route.stop()
    expect(flags.at(-1)).toBe(false)
    expect(degraded).not.toHaveBeenCalled()
  })

  it('keeps the calibrated AirPlay offset from the Jabra level, with a floor while the Jabra plays', async () => {
    const airfoil = fakeAirfoil(), report = vi.fn()
    const levels = parseSpeakerLevels(JSON.stringify({ normal: { 'Jabra Speak2 75': 0.7, A1: 0.55, EDIFIER: 0.4 } }))
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, levels })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    const edifier = 'AABBCC001133@EDIFIER M330 Ⅱ 1133'
    // Connected at the Jabra's normal 70%: the Edifier gets its normal 40%; Computer and Bluetooth stay at 1.
    expect(airfoil.volumes.get(edifier)).toBe(0.4)
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1)
    // A freshly connected Bluetooth speaker stays silent while Airfoil syncs it (next test).
    expect(airfoil.volumes.get('AA-BB-CC-00-11-22:output')).toBe(0)
    route.setLevel(0.9)
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(0.6))
    route.setLevel(0.3)
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(0.05))
    route.setLevel(0)
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(0))
    // Above the Jabra's 100% the group level keeps rising until the Edifier reaches 100%.
    route.setLevel(1.1)
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(0.8))
    route.setLevel(1.5)
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(1))
    route.stop()
  })

  it('keeps a freshly connected Bluetooth speaker silent until Airfoil has synced it, again after a reconnect', async () => {
    let t = 0
    const airfoil = fakeAirfoil(), report = vi.fn(), a1 = 'AA-BB-CC-00-11-22:output'
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 1000, now: () => t })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.volumes.get(a1)).toBe(0)
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1)
    expect(report).toHaveBeenCalledWith('music_output_bluetooth_settling', { speakers: 1, seconds: 1 })
    t = 1000
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(1))
    expect(report).toHaveBeenCalledWith('music_output_bluetooth_joined', { speakers: 1 })
    // A1 leaves Bluetooth and returns: silent again until it has settled.
    airfoil.connected.delete(a1)
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(0))
    t = 1999
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(airfoil.volumes.get(a1)).toBe(0)
    t = 2500
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(1))
    route.stop()
  })

  it('plays a Bluetooth speaker at once when it and Computer were already connected before Main started', async () => {
    const airfoil = fakeAirfoil(), report = vi.fn(), a1 = 'AA-BB-CC-00-11-22:output'
    airfoil.connected.add(a1); airfoil.connected.add(AIRFOIL_LOCAL_ID)
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 60_000, now: () => 0 })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.volumes.get(a1)).toBe(1)
    expect(report).not.toHaveBeenCalledWith('music_output_bluetooth_settling', expect.anything())
    route.stop()
  })

  it('re-settles a connected Bluetooth speaker whenever Computer joins (Airfoil restarts its glide), at start or mid-run', async () => {
    let t = 0
    const airfoil = fakeAirfoil(), report = vi.fn(), a1 = 'AA-BB-CC-00-11-22:output'
    airfoil.connected.add(a1)
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 1000, now: () => t })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.volumes.get(a1)).toBe(0)
    expect(report).toHaveBeenCalledWith('music_output_bluetooth_resync_computer_joined', { speakers: 1, seconds: 1 })
    expect(report).not.toHaveBeenCalledWith('music_output_bluetooth_settling', expect.anything())
    t = 1000
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(1))
    // Computer drops and rejoins while A1 stays connected: A1 sits out the glide again.
    airfoil.connected.delete(AIRFOIL_LOCAL_ID)
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(0))
    expect(airfoil.connected.has(AIRFOIL_LOCAL_ID)).toBe(true)
    t = 1999
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(airfoil.volumes.get(a1)).toBe(0)
    t = 2500
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(1))
    // An Edifier reconnect leaves A1 in sync (measured 2026-11-08): no new settle.
    const resyncs = report.mock.calls.filter(([reason]) => reason === 'music_output_bluetooth_resync_computer_joined').length
    expect(resyncs).toBe(2)
    airfoil.connected.delete('AABBCC001133@EDIFIER M330 Ⅱ 1133')
    await vi.waitFor(() => expect(airfoil.connected.has('AABBCC001133@EDIFIER M330 Ⅱ 1133')).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(airfoil.volumes.get(a1)).toBe(1)
    expect(report.mock.calls.filter(([reason]) => reason === 'music_output_bluetooth_resync_computer_joined').length).toBe(resyncs)
    route.stop()
  })

  it('keeps every speaker connected at stop (a new Edifier session can hang ~2 min), so the next start has nothing to join', async () => {
    const airfoil = fakeAirfoil(), a1 = 'AA-BB-CC-00-11-22:output', edifier = 'AABBCC001133@EDIFIER M330 Ⅱ 1133'
    const options = { flagPath: '/flag', degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 60_000, now: () => 0 }
    const first = createAirfoilRoute({ ...options, report: vi.fn() })
    await first.start()
    await vi.waitFor(() => expect(airfoil.connected.size).toBe(3))
    await new Promise(resolve => setTimeout(resolve, 20))
    first.stop()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect([...airfoil.connected].sort()).toEqual([AIRFOIL_LOCAL_ID, a1, edifier].sort())
    expect(airfoil.run.mock.calls.some(([script]) => script.includes('disconnect'))).toBe(false)
    // The next run finds every speaker still connected and in sync: the route settles on its first
    // look, with the Edifier already counted, and A1 plays at once.
    const report = vi.fn(), second = createAirfoilRoute({ ...options, report })
    await second.start()
    await expect(second.ready()).resolves.toBe('airfoil')
    expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 })
    expect(airfoil.volumes.get(a1)).toBe(1)
    expect(report).not.toHaveBeenCalledWith('music_output_bluetooth_settling', expect.anything())
    second.stop()
  })

  it('resumes the settle time of a Bluetooth speaker kept connected through a quick stop and start', async () => {
    let t = 0, state: Record<string, number> = {}
    const airfoil = fakeAirfoil(), a1 = 'AA-BB-CC-00-11-22:output'
    const options = { flagPath: '/flag', degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 1000, now: () => t,
      settleState: { load: () => state, save: (next: Record<string, number>) => { state = { ...next } } } }
    const first = createAirfoilRoute({ ...options, report: vi.fn() })
    await first.start()
    await vi.waitFor(() => expect(state[a1]).toBe(0))
    first.stop()
    t = 400
    const report = vi.fn(), second = createAirfoilRoute({ ...options, report })
    await second.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.volumes.get(a1)).toBe(0)
    t = 1000
    await vi.waitFor(() => expect(airfoil.volumes.get(a1)).toBe(1))
    expect(state).toEqual({})
    second.stop()
  })

  it('keeps the Jabras out of the music while their microphone is open (it then plays ~150 ms early)', async () => {
    let micOpen = true
    const airfoil = fakeAirfoil(), report = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 0, localMusic: () => !micOpen })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(0)
    micOpen = false; route.refreshLocal()
    await vi.waitFor(() => expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1))
    expect(report).toHaveBeenCalledWith('music_output_jabra_music_on')
    // Each poll re-checks, so a missed notification is corrected within one poll.
    micOpen = true
    await vi.waitFor(() => expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(0))
    expect(report).toHaveBeenCalledWith('music_output_jabra_music_off')
    route.stop()
  })

  it('commits a Jabra music change only after Airfoil applied it, retries a failed write on the next poll, one write at a time', async () => {
    let micOpen = false, failWrites = false, inFlight = 0, overlapped = false
    const airfoil = fakeAirfoil(), report = vi.fn(), degraded = vi.fn()
    const run = vi.fn(async (script: string, args: string[] = []) => {
      if (args[0] !== AIRFOIL_LOCAL_ID || script.includes('every speaker')) return airfoil.run(script, args)
      if (inFlight++) overlapped = true
      try {
        await new Promise(resolve => setTimeout(resolve, 15))
        if (failWrites && !script.includes('connect to')) throw Error('osascript timeout')
        return await airfoil.run(script, args)
      } finally { inFlight-- }
    })
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, bluetoothSettleMs: 0, localMusic: () => !micOpen })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1)
    failWrites = true; micOpen = true; route.refreshLocal(); route.refreshLocal()
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_jabra_music_failed'))
    expect(report).not.toHaveBeenCalledWith('music_output_jabra_music_off')
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1)
    // The failed write is not recorded as applied: a later poll writes it again and only then reports.
    // Keep the failure active until the assertion: a finite two-failure window
    // could finish before waitFor's 50 ms observation, making this test race.
    failWrites = false
    await vi.waitFor(() => expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(0))
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_jabra_music_off'))
    expect(degraded.mock.calls.filter(([reason]) => reason === 'music_output_jabra_music_failed')).toHaveLength(1)
    // A microphone change during a write is applied right after it.
    micOpen = false; route.refreshLocal(); micOpen = true; route.refreshLocal(); micOpen = false; route.refreshLocal()
    await vi.waitFor(() => expect(report.mock.calls.filter(([reason]) => reason === 'music_output_jabra_music_on')).toHaveLength(1))
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(airfoil.volumes.get(AIRFOIL_LOCAL_ID)).toBe(1)
    expect(overlapped).toBe(false)
    route.stop()
  })

  it('retries a failed AirPlay level on the next poll and applies only the latest level, in order', async () => {
    let failNext = 0, inFlight = 0, overlapped = false
    const airfoil = fakeAirfoil(), report = vi.fn(), degraded = vi.fn(), edifier = 'AABBCC001133@EDIFIER M330 Ⅱ 1133'
    const run = vi.fn(async (script: string, args: string[] = []) => {
      if (args[0] !== edifier) return airfoil.run(script, args)
      if (inFlight++) overlapped = true
      try {
        await new Promise(resolve => setTimeout(resolve, 10))
        if (failNext > 0 && !script.includes('connect to')) { failNext--; throw Error('osascript timeout') }
        return await airfoil.run(script, args)
      } finally { inFlight-- }
    })
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5 })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
    failNext = 1; route.setLevel(0.42)
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_airplay_level_failed'))
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(0.42))
    route.setLevel(0.5); route.setLevel(0.6); route.setLevel(0.3)
    await vi.waitFor(() => expect(airfoil.volumes.get(edifier)).toBe(0.3))
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(airfoil.volumes.get(edifier)).toBe(0.3)
    expect(overlapped).toBe(false)
    expect(degraded).toHaveBeenCalledTimes(1)
    route.stop()
  })

  it('falls back to the direct speakers with one reason when Airfoil stops answering', async () => {
    const airfoil = fakeAirfoil(), flags: boolean[] = [], degraded = vi.fn(), launch = vi.fn(async () => {})
    const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded, run: airfoil.run, launch, installed: () => true,
      writeFlag: async on => { flags.push(on) }, pollMs: 5 })
    await route.start()
    await vi.waitFor(() => expect(flags).toContain(true))
    airfoil.failList(true)
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_airfoil_unavailable'))
    expect(launch).toHaveBeenCalledTimes(2) // start + one relaunch attempt
    expect(flags.at(-1)).toBe(false)
    await new Promise(done => setTimeout(done, 30))
    expect(degraded).toHaveBeenCalledTimes(1)
    airfoil.failList(false)
    await vi.waitFor(() => expect(flags.at(-1)).toBe(true))
    route.stop()
  })

  it('reports once when no AirPlay speaker plays for 30 s, unreachable or not found, and when it returns', async () => {
    let t = 0, refuse = true
    const edifier = 'AABBCC001133@EDIFIER M330 Ⅱ 1133', airfoil = fakeAirfoil(), report = vi.fn(), degraded = vi.fn()
    // The Edifier is listed but Airfoil cannot connect it (off the network after a reboot, 2026-11-08).
    const run = vi.fn(async (script: string, args: string[] = []) =>
      script.includes('connect to') && args[0] === edifier && refuse ? 'false' : airfoil.run(script, args))
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, now: () => t })
    await route.start()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 2, airplay: 0, bluetooth: 1 }))
    t = 29_999
    await new Promise(done => setTimeout(done, 30))
    expect(degraded).not.toHaveBeenCalled()
    t = 30_000
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_airplay_unreachable'))
    await new Promise(done => setTimeout(done, 30))
    expect(degraded).toHaveBeenCalledTimes(1)
    refuse = false
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airplay_restored', { speakers: 1 }))
    route.stop()
    // A fresh Airfoil that does not list the Edifier at all.
    t = 0
    const hidden = fakeAirfoil(LIST.split('\n').filter(line => !line.includes('EDIFIER')).join('\n')), missing = vi.fn(), ready = vi.fn()
    const second = createAirfoilRoute({ flagPath: '/flag', report: ready, degraded: missing, run: hidden.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, now: () => t })
    await second.start()
    await vi.waitFor(() => expect(ready).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 2, airplay: 0, bluetooth: 1 }))
    t = 30_000
    await vi.waitFor(() => expect(missing).toHaveBeenCalledWith('music_output_airplay_not_found'))
    second.stop()
  })

  it('keeps direct speakers when the Jabra (Computer) cannot join, or Airfoil is not installed', async () => {
    const airfoil = fakeAirfoil(LIST.split('\n').slice(1).join('\n')), degraded = vi.fn(), flags: boolean[] = []
    const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded, run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async on => { flags.push(on) }, pollMs: 5 })
    await route.start()
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_airfoil_local_failed'))
    expect(flags).not.toContain(true)
    route.stop()
    const report = vi.fn(), run = vi.fn()
    await createAirfoilRoute({ flagPath: '/flag', report, degraded: vi.fn(), run, installed: () => false }).start()
    expect(report).toHaveBeenCalledWith('music_output_airfoil_not_installed')
    expect(run).not.toHaveBeenCalled()
  })

  it('starts from state files holding null, an array, truncated JSON or an object, and saves valid state', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'airfoil-state-')), edifier = 'AABBCC001133@EDIFIER M330 Ⅱ 1133'
    const airplayFile = join(dir, 'airplay-speakers.json')
    try {
      for (const contents of ['null', '[]', `{"${edifier}": 17`, JSON.stringify({ [edifier]: Date.now() })]) {
        writeFileSync(airplayFile, contents)
        writeFileSync(join(dir, 'bluetooth-settle.json'), contents)
        const airfoil = fakeAirfoil(), report = vi.fn(), degraded = vi.fn()
        const route = createAirfoilRoute({ flagPath: join(dir, 'flag'), report, degraded, run: airfoil.run, launch: async () => {},
          installed: () => true, writeFlag: async () => {}, pollMs: 5 })
        await expect(route.start()).resolves.toBeUndefined()
        await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 3, airplay: 1, bluetooth: 1 }))
        await vi.waitFor(() => expect(Object.keys(JSON.parse(readFileSync(airplayFile, 'utf8')) as object)).toEqual([edifier]))
        route.stop()
        expect(degraded).not.toHaveBeenCalled()
      }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe('the route a start waits for (owner 2026-11-09: a clean start on every speaker)', () => {
  const edifier = 'AABBCC001133@EDIFIER M330 Ⅱ 1133'
  // Airfoil answers a connect request before an AirPlay speaker has joined (measured ~0.9 s later).
  function slowAirplay(joinOnList: number) {
    const airfoil = fakeAirfoil()
    let lists = 0, connects = 0
    const run = vi.fn(async (script: string, args: string[] = []) => {
      if (script.includes('connect to') && args[0] === edifier) { connects++; return 'false' }
      if (script.includes('every speaker') && !args.length && ++lists === joinOnList) airfoil.connected.add(edifier)
      return airfoil.run(script, args)
    })
    return { airfoil, run, lists: () => lists, connects: () => connects }
  }

  it('settles once Airfoil has joined the Edifier, watching without asking it to connect again', async () => {
    const fake = slowAirplay(3), report = vi.fn(), degraded = vi.fn(), settled = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run: fake.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 60_000, probeMs: 5 })
    await route.start()
    void route.ready().then(value => settled(value, fake.lists()))
    await vi.waitFor(() => expect(settled).toHaveBeenCalled())
    // Ready came first without the Edifier; the probe saw it join on its second look (list 3) and
    // the immediate poll (list 4) set its level and settled, long before the 60 s poll.
    expect(report).toHaveBeenCalledWith('music_output_airfoil_ready', { speakers: 2, airplay: 0, bluetooth: 1 })
    expect(settled).toHaveBeenCalledWith('airfoil', 4)
    expect(fake.connects()).toBe(1)
    expect(report).toHaveBeenCalledWith('music_output_airfoil_speaker_reconnected', { speakers: 1 })
    expect(fake.airfoil.volumes.get(edifier)).toBe(0.7)
    expect(degraded).not.toHaveBeenCalled()
    route.stop()
  })

  it('starts without an Edifier that never joins, and says why', async () => {
    let time = 0
    const fake = slowAirplay(Infinity), degraded = vi.fn(), settled = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded, run: fake.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 60_000, probeMs: 5, now: () => time })
    await route.start()
    void route.ready().then(settled)
    await vi.waitFor(() => expect(fake.lists()).toBeGreaterThan(2))
    expect(settled).not.toHaveBeenCalled()
    time = AIRPLAY_START_WAIT_MS
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('airfoil'))
    expect(degraded).toHaveBeenCalledWith('music_output_airplay_start_wait_expired')
    expect(fake.connects()).toBe(1)
    route.stop()
  })

  it('waits for an Edifier that answers on the network but Airfoil lists late (announced locally), then connects it once', async () => {
    const NO_EDIFIER = LIST.split('\n').filter(line => !line.includes('EDIFIER')).join('\n')
    let listing = NO_EDIFIER, time = 0
    const airfoil = fakeAirfoil(), connects: string[] = [], settled = vi.fn()
    const run = vi.fn(async (script: string, args: string[] = []) => {
      if (script.includes('every speaker') && !args.length) return parseAirfoilSpeakers(listing).map(s => `${s.id}\t${s.name}\t${airfoil.connected.has(s.id)}`).join('\n')
      if (script.includes('connect to')) connects.push(args[0]!)
      return airfoil.run(script, args)
    })
    const discovery = { refresh: vi.fn(async () => ({ speakers: 1 })), active: () => false, stop: vi.fn() }
    const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded: vi.fn(), run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 60_000, probeMs: 5, now: () => time, discovery })
    await route.start()
    void route.ready().then(settled)
    await vi.waitFor(() => expect(discovery.refresh).toHaveBeenCalledTimes(1))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(settled).not.toHaveBeenCalled()
    listing = LIST
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('airfoil'))
    expect(connects.filter(id => id === edifier)).toHaveLength(1)
    expect(discovery.refresh).toHaveBeenCalledTimes(1)
    route.stop()
    expect(discovery.stop).toHaveBeenCalled()
  })

  it('starts at once when no Edifier answers anywhere, and asks again only after a minute', async () => {
    const NO_EDIFIER = LIST.split('\n').filter(line => !line.includes('EDIFIER')).join('\n')
    let time = 0
    const airfoil = fakeAirfoil(NO_EDIFIER), settled = vi.fn()
    const discovery = { refresh: vi.fn(async () => ({ speakers: 0 })), active: () => false, stop: vi.fn() }
    const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded: vi.fn(), run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, now: () => time, discovery })
    await route.start()
    void route.ready().then(settled)
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('airfoil'))
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(discovery.refresh).toHaveBeenCalledTimes(1)
    time = AIRPLAY_DISCOVERY_RETRY_MS
    await vi.waitFor(() => expect(discovery.refresh).toHaveBeenCalledTimes(2))
    route.stop()
  })

  // Two Edifiers; the second joins Airfoil only when `join()` is called (owner 2026-12-06: music
  // began with one Edifier and the other joined later).
  const second = 'AABBCC001166@EDIFIER M330 Ⅱ 1166'
  function twoEdifiers() {
    const airfoil = fakeAirfoil(`${LIST}\n${second}\tEDIFIER M330 Ⅱ 1166\tfalse`)
    let joins = false
    const run = vi.fn(async (script: string, args: string[] = []) => {
      if (script.includes('connect to') && args[0] === second && !joins) return 'false'
      return airfoil.run(script, args)
    })
    return { airfoil, run, join: () => { joins = true } }
  }

  it('waits for every Edifier Airfoil lists, not the first one to join', async () => {
    const fake = twoEdifiers(), settled = vi.fn(), degraded = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded, run: fake.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, probeMs: 5, now: () => 0 })
    await route.start()
    void route.ready().then(settled)
    await vi.waitFor(() => expect(fake.airfoil.connected.has(edifier)).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(settled).not.toHaveBeenCalled()
    fake.join()
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('airfoil'))
    expect(fake.airfoil.connected.has(second)).toBe(true)
    expect(degraded).not.toHaveBeenCalled()
    route.stop()
  })

  it('starts without an Edifier that does not join in time, says one is missing, and says when all play again', async () => {
    let time = 0
    const fake = twoEdifiers(), settled = vi.fn(), degraded = vi.fn(), report = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run: fake.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, probeMs: 5, now: () => time })
    await route.start()
    void route.ready().then(settled)
    await vi.waitFor(() => expect(fake.airfoil.connected.has(edifier)).toBe(true))
    time = AIRPLAY_START_WAIT_MS
    await vi.waitFor(() => expect(settled).toHaveBeenCalledWith('airfoil'))
    expect(degraded).toHaveBeenCalledWith('music_output_airplay_start_wait_expired')
    expect(degraded).not.toHaveBeenCalledWith('music_output_airplay_partial')
    time = 30_000
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_airplay_partial'))
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(degraded.mock.calls.filter(([reason]) => reason === 'music_output_airplay_partial')).toHaveLength(1)
    fake.join()
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airplay_restored', { speakers: 2 }))
    route.stop()
  })

  it('says an Edifier that played here before is missing when Airfoil no longer lists it, until it is forgotten', async () => {
    let time = 1_000_000
    const saved: Array<Record<string, number>> = []
    const airplayState = { load: () => ({ [edifier]: 900_000, [second]: 900_000 }), save: (state: Record<string, number>) => { saved.push(state) } }
    const airfoil = fakeAirfoil(), degraded = vi.fn(), report = vi.fn()
    const route = createAirfoilRoute({ flagPath: '/flag', report, degraded, run: airfoil.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 5, now: () => time, airplayState })
    await route.start()
    // The listed Edifier joined, so the start does not wait for the one that is not there.
    await expect(route.ready()).resolves.toBe('airfoil')
    time += 30_000
    await vi.waitFor(() => expect(degraded).toHaveBeenCalledWith('music_output_airplay_partial'))
    expect(report).not.toHaveBeenCalledWith('music_output_airplay_restored', expect.anything())
    // Two weeks without it: forgotten, and the remaining speaker counts as the whole set again.
    time = 900_000 + AIRPLAY_KNOWN_MS
    await vi.waitFor(() => expect(report).toHaveBeenCalledWith('music_output_airplay_restored', { speakers: 1 }))
    expect(Object.keys(saved.at(-1)!)).toEqual([edifier])
    route.stop()
  })

  it('settles on the direct speakers when Airfoil is missing, cannot take the source, or the app stops', async () => {
    await expect((async () => {
      const route = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded: vi.fn(), run: vi.fn(), installed: () => false })
      await route.start(); return route.ready()
    })()).resolves.toBe('direct')
    const airfoil = fakeAirfoil(), degraded = vi.fn()
    const run = vi.fn(async (script: string, args: string[] = []) => {
      if (script.includes('current audio source')) throw Error('no such source')
      return airfoil.run(script, args)
    })
    const missing = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded, run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 60_000 })
    await missing.start()
    await expect(missing.ready()).resolves.toBe('direct')
    expect(degraded).toHaveBeenCalledWith('music_output_airfoil_source_missing')
    missing.stop()
    const fake = slowAirplay(Infinity)
    const stopping = createAirfoilRoute({ flagPath: '/flag', report: vi.fn(), degraded: vi.fn(), run: fake.run, launch: async () => {}, installed: () => true,
      writeFlag: async () => {}, pollMs: 60_000, probeMs: 5 })
    await stopping.start()
    await vi.waitFor(() => expect(fake.lists()).toBeGreaterThan(1))
    stopping.stop()
    await expect(stopping.ready()).resolves.toBe('direct')
  })
})
