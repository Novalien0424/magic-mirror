import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { createInterface } from 'node:readline'

const AUDIO: Record<string, string> = { '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac',
  '.wav': 'audio/vnd.wave', '.aif': 'audio/aiff', '.aiff': 'audio/aiff', '.flac': 'audio/flac', '.caf': 'audio/x-caf' }
export const MUSIC_LOOP_MAX_BYTES = 200_000_000
/** Longest wait for the next song in name order while its on-disk source is cached. */
export const MUSIC_ORDER_WAIT_MS = 15_000
/** Consecutive 12 s playback stalls (no finished pass between them) before a song sits out the session. */
export const MUSIC_STALL_LIMIT = 3
const MUSIC_METADATA_CONCURRENCY = 4
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true })
const folderName = (name: string) => !!name && !name.startsWith('.') && !/[/\\]/.test(name) && name !== '..'

/** MusicLoop subfolders in key order (owner 2026-10-31: the first three get Stream Deck keys). */
export async function musicSubfolders(shared: string | undefined): Promise<string[]> {
  if (!shared) throw Error('operator_loop_music_shared_missing')
  const root = join(shared, 'MusicLoop'), names: string[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !folderName(entry.name)) continue
    try { if (await realpath(join(root, entry.name)) === join(root, entry.name)) names.push(entry.name) } catch { /* unreadable */ }
  }
  return names.sort(byName)
}

/** MusicLoop plays its own files by default and one chosen subfolder (with its subfolders) on request. */
export async function musicLoopFiles(shared: string | undefined, folder: 'MusicLoop' | 'DanceFloor' = 'MusicLoop',
  skipped: () => void = () => {}, subfolder?: string): Promise<string[]> {
  if (!shared) throw Error('operator_loop_music_shared_missing')
  if (subfolder !== undefined && (folder !== 'MusicLoop' || !folderName(subfolder))) throw Error('operator_loop_music_folder_invalid')
  const root = subfolder === undefined ? join(shared, folder) : join(shared, folder, subfolder), files: string[] = []
  // Only Dance walks every subfolder of its root; MusicLoop's subfolders have their own keys.
  const recursive = folder === 'DanceFloor' || subfolder !== undefined
  // Owner-supplied default may live directly in Common; extra tracks live in the subfolder.
  if (folder === 'DanceFloor') for (const extension of ['.m4a', '.mp3']) {
    const path = join(shared, `DanceFloor${extension}`)
    try { if ((await lstat(path)).isFile() && await realpath(path) === path) files.push(path) } catch { /* optional default */ }
  }
  try {
    if (await realpath(root) !== root || !(await lstat(root)).isDirectory()) throw Error()
  } catch (error) {
    // Dance's default lives in Common itself, so its extra-track folder is optional; it is
    // never created inside the shared cloud folder.
    if (folder === 'DanceFloor' && (error as NodeJS.ErrnoException).code === 'ENOENT'
      && await lstat(shared).then(stat => stat.isDirectory(), () => false)) {
      if (files.length) return files
      throw Error('operator_loop_music_empty')
    }
    throw Error('operator_loop_music_folder_missing')
  }
  let visited = 0
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > 16) throw Error('operator_loop_music_folder_limit')
    let entries
    try { entries = await readdir(directory, { withFileTypes: true }) } catch (error) {
      // A subfolder the cloud provider cannot list yet (EDEADLK for a not-downloaded
      // Google Drive folder) is skipped; the rest of the playlist still plays.
      if (depth === 0) throw subfolder !== undefined ? Error('operator_loop_music_folder_unavailable') : error
      skipped(); return
    }
    visited += entries.length
    if (visited > 10000) throw Error('operator_loop_music_folder_limit')
    entries.sort((a, b) => byName(a.name, b.name))
    for (let i = 0; i < entries.length; i += MUSIC_METADATA_CONCURRENCY) {
      const paths = await Promise.all(entries.slice(i, i + MUSIC_METADATA_CONCURRENCY).map(async entry => {
        if (entry.name.startsWith('.') || entry.isSymbolicLink()) return
        const descend = entry.isDirectory() && recursive
        if (!descend && !(entry.isFile() && AUDIO[extname(entry.name).toLowerCase()])) return
        const path = join(directory, entry.name)
        try { if (await realpath(path) === path) return { path, descend } } catch { skipped() }
      }))
      for (const item of paths) {
        if (!item) continue
        if (item.descend) await walk(item.path, depth + 1)
        else files.push(item.path)
      }
    }
  }
  await walk(root, 0)
  if (!files.length) throw Error('operator_loop_music_empty')
  return files
}

/** Single Main-owned player and background download owner; diagnostics contain no paths. */
export function createMusicLoop(input: {
  executable: string
  sharedRoot(): Promise<string | undefined>
  prepare(path: string, size: number, mtime: number, signal: AbortSignal): Promise<string>
  cached?(path: string, size: number, mtime: number): Promise<string | undefined>
  isLocal?(path: string, signal: AbortSignal): Promise<boolean>
  state?(status: 'preparing' | 'playing', pending: number, oversized: number): void
  report(reason: string, details?: Record<string, number>): void
  failed(reason: string): void
  gain?: number
  folder?: 'DanceFloor'
  select?(path: string): boolean
  beforePlay?(path: string, mime: string, id: number, signal: AbortSignal): Promise<void>
  danceVolume?(): number
  nativeEvent?(event: Record<string, unknown>): void
  /** Silence after a finished song (0 = none): the Bluetooth streams suspend and their buffers drain. */
  resyncGapMs?(): number
  /** MusicLoop subfolder to play instead of the folder's own files (Stream Deck folder key). */
  subfolder?(): string | undefined
}) {
  let revision = 0, child: ChildProcessWithoutNullStreams | undefined, abort: AbortController | undefined
  let skipper: ((delta: 1 | -1) => boolean) | undefined
  let settle: ((success: boolean) => void) | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let stopping: Promise<void> = Promise.resolve(), preparation: Promise<void> = Promise.resolve()
  const report = (reason: string, details?: Record<string, number>) => input.report(reason, details)
  const stop = (): Promise<void> => {
    ++revision; abort?.abort(); abort = undefined
    clearTimeout(deadline); settle?.(false); settle = undefined
    const previous = child; child = undefined
    const release = !previous?.pid || previous.exitCode !== null || previous.signalCode !== null ? stopping : new Promise<void>((resolve, reject) => {
      const force = setTimeout(() => previous.kill('SIGKILL'), 1500)
      const timeout = setTimeout(() => { cleanup(); reject(Error('operator_loop_music_stop_failed')) }, 3500)
      const cleanup = () => { clearTimeout(force); clearTimeout(timeout) }
      previous.once('exit', () => { cleanup(); resolve() })
      previous.stdin.end(); previous.kill('SIGTERM')
    })
    const attempt = Promise.all([release, preparation]).then(() => undefined)
    // Report a timed-out release once; a later stop with no live helper must not
    // inherit the rejection, or every mode switch would stay locked until restart.
    stopping = attempt.catch(() => undefined)
    return attempt
  }
  // Automatic helper restarts since the last song that played to its end (one per failure streak).
  let streak = 0
  const fail = (reason: string, restart?: () => void) => {
    report(reason)
    if (restart && streak === 0) { streak++; report('operator_loop_music_player_restarting'); restart(); return }
    input.failed(reason)
    void stop().catch(() => report('operator_loop_music_stop_failed'))
  }
  /** `resume` is the song a restarted helper was playing: playback continues after it. */
  const launch = async (resume?: string): Promise<boolean> => {
    const release = stop()
    const run = revision
    try { await release } catch (error) {
      if (run !== revision) return false
      throw error
    }
    if (run !== revision) return false
    const cancellation = new AbortController(); abort = cancellation
    // onDisk: the source is already on this Mac (Google Drive "Available offline"), so its cache copy is quick.
    // stalls: consecutive playback stalls; a stalled song is retried later, not banned at once.
    type Track = { path: string; size: number; mtime: number; local?: string; status: 'pending' | 'ready' | 'failed'; onDisk?: boolean; stalls?: number }
    const tracks: Track[] = []
    let oversized = 0
    try {
      const files = (await musicLoopFiles(await input.sharedRoot(), input.folder, () => report('operator_loop_music_folder_skipped'), input.subfolder?.()))
        .filter(path => input.select?.(path) ?? true)
      const inspect = async (path: string): Promise<Track | undefined> => {
        try {
          const stat = await lstat(path)
          if (run !== revision) return
          if (!stat.isFile() || stat.size === 0 || await realpath(path) !== path) throw Error()
          if (run !== revision) return
          if (stat.size > MUSIC_LOOP_MAX_BYTES) {
            oversized++; report('operator_loop_music_oversize_skipped', { bytes: stat.size, limit: MUSIC_LOOP_MAX_BYTES }); return
          }
          const local = await input.cached?.(path, stat.size, stat.mtimeMs)
          return { path, size: stat.size, mtime: stat.mtimeMs, local, status: local ? 'ready' : 'pending' }
        } catch { if (run === revision) report('operator_loop_music_file_skipped') }
      }
      for (let i = 0; i < files.length; i += MUSIC_METADATA_CONCURRENCY) {
        if (run !== revision) return false
        const inspected = await Promise.all(files.slice(i, i + MUSIC_METADATA_CONCURRENCY).map(inspect))
        for (const track of inspected) if (track) tracks.push(track)
      }
      if (run !== revision) return false
      if (!tracks.length) throw Error(oversized === files.length ? 'operator_loop_music_all_oversize' : 'operator_loop_music_no_playable_tracks')
    } catch (error) {
      if (run !== revision) return false
      fail(error instanceof Error && /^operator_loop_music_[a-z_]+$/.test(error.message) ? error.message : 'operator_loop_music_scan_failed')
      return false
    }
    if (run !== revision) return false
    report('operator_loop_music_playlist_loaded', { tracks: tracks.length })
    const firstPlayed = new Promise<boolean>(resolve => { settle = resolve })
    // Only native route startup is bounded here. Download deadlines belong to the preparer.
    deadline = setTimeout(() => { if (run === revision) fail('operator_loop_music_start_timeout') }, 35000)
    const process = spawn(input.executable, [], { stdio: ['pipe', 'pipe', 'pipe'] }); child = process
    process.stderr.resume()
    let current: number | undefined, last: number | undefined, trackId = 0, cycles = 0
    let routeReady = false, picking = false, audible = false, skipped = false, jumping = false, lastState = ''
    if (resume !== undefined) { const index = tracks.findIndex(t => t.path === resume); if (index >= 0) { last = index; skipped = true } }
    // A restarted helper keeps the first-play acknowledgement of the start that is still waiting for it.
    const restart = () => {
      const carry = settle, playing = tracks[current ?? last ?? -1]?.path; settle = undefined
      void launch(playing).then(success => carry?.(success), () => { carry?.(false); fail('operator_loop_music_stop_failed') })
    }
    const pendingCount = () => tracks.filter(t => t.status === 'pending').length
    const state = () => {
      if (run !== revision) return
      const pending = pendingCount(), status = audible ? 'playing' : 'preparing'
      const key = status + ':' + pending
      if (key !== lastState) {
        lastState = key; input.state?.(status, pending, oversized)
        report('operator_loop_music_download_status', { ready: tracks.filter(t => t.status === 'ready').length, pending })
      }
    }
    const unchanged = async (track: Track) => {
      const stat = await lstat(track.path)
      return stat.isFile() && stat.size === track.size && stat.mtimeMs === track.mtime && await realpath(track.path) === track.path
    }
    const orderWaits = new Map<number, number>()
    let waiting = false
    const next = async () => {
      if (picking || !routeReady || current !== undefined || run !== revision) return
      picking = true; waiting = false
      try {
        for (let offset = 1; offset <= tracks.length; offset++) {
          const index = ((last ?? -1) + offset) % tracks.length, track = tracks[index]!
          // File-name order (owner 2026-10-31): wait briefly for the next song while its
          // on-disk source is copied into the cache; only cloud-only songs are skipped.
          // A Previous/Next press jumps to a ready song at once instead of waiting.
          if (track.status === 'pending' && track.onDisk !== false && !jumping) {
            let deadline = orderWaits.get(index)
            if (deadline === undefined) {
              orderWaits.set(index, deadline = Date.now() + MUSIC_ORDER_WAIT_MS)
              setTimeout(() => { if (run === revision) void next() }, MUSIC_ORDER_WAIT_MS)
            }
            if (Date.now() < deadline) { waiting = true; return }
          }
          if (track.status !== 'ready') continue
          try {
            if (!await unchanged(track) || !track.local) throw Error()
            const cached = await lstat(track.local)
            if (!cached.isFile() || cached.size !== track.size || await realpath(track.local) !== track.local) throw Error()
            if (run !== revision) return
            // A Previous/Next jump is not a completed pass through the playlist.
            if (!skipped && last !== undefined && index <= last) { cycles++; report('operator_loop_music_playlist_repeated', { cycles }) }
            skipped = false
            const id = ++trackId, mime = AUDIO[extname(track.path).toLowerCase()]!
            await input.beforePlay?.(track.local, mime, id, cancellation.signal)
            if (run !== revision) return
            current = last = index
            process.stdin.write(JSON.stringify({ action: 'play', id, path: track.local, mime, gain: input.gain ?? 1,
              ...(input.danceVolume ? { danceVolume: input.danceVolume() } : {}) }) + '\n')
            return
          } catch { track.status = 'failed'; report('operator_loop_music_file_skipped') }
        }
        if (run !== revision) return
        if (tracks.some(t => t.status === 'ready')) return // a download completed during validation
        if (!pendingCount()) fail('operator_loop_music_no_playable_tracks')
        else state()
      } finally {
        picking = false; jumping = false
        if (!waiting && run === revision && current === undefined && tracks.some(t => t.status === 'ready')) void next()
      }
    }
    skipper = delta => {
      const from = current ?? last
      // A press always acts or is refused with a reason: the nearest ready song that way, never
      // one still caching while the old song plays on.
      let target: number | undefined
      for (let step = 1; from !== undefined && step < tracks.length && target === undefined; step++) {
        const index = ((from + delta * step) % tracks.length + tracks.length) % tracks.length
        if (tracks[index]!.status === 'ready') target = index
      }
      if (run !== revision || !routeReady || picking || target === undefined) { report('operator_loop_music_skip_unavailable'); return false }
      // next() starts after `last`.
      last = (target - 1 + tracks.length) % tracks.length
      current = undefined; audible = false; skipped = true; jumping = true
      report(delta === 1 ? 'operator_loop_music_next' : 'operator_loop_music_previous')
      void next()
      return true
    }
    createInterface({ input: process.stdout }).on('line', line => {
      try {
        if (line.length > 2048) throw Error()
        const event = JSON.parse(line)
        // Shutdown read-back is useful after revision invalidation too.
        if (run !== revision) {
          if (event.event === 'volume_restore_failed') input.nativeEvent?.(event)
          return
        }
        input.nativeEvent?.(event)
        if (event.event === 'ready' && Number.isSafeInteger(event.outputs) && event.outputs > 0) {
          clearTimeout(deadline); routeReady = true
          report('operator_loop_music_outputs_ready', { outputs: event.outputs, wireless: Number.isSafeInteger(event.wireless) ? event.wireless : 0 })
          void next()
        } else if (event.event === 'playing' && event.id === trackId && current !== undefined) {
          audible = true; settle?.(true); settle = undefined; state()
          report('operator_loop_music_playing', { tracks: tracks.length, outputs: event.outputs, track: current + 1, cycles })
        } else if (['ended', 'track_failed'].includes(event.event) && event.id === trackId && current !== undefined) {
          const track = tracks[current]!
          if (event.event === 'ended') { streak = 0; track.stalls = 0 }
          // A stalled song (Dance plays one) is tried again; only repeated stalls or a decode failure retire it.
          else if (event.reason === 'operator_loop_music_stalled' && (track.stalls = (track.stalls ?? 0) + 1) < MUSIC_STALL_LIMIT) {
            report('operator_loop_music_stall_skipped', { stalls: track.stalls })
          } else {
            track.status = 'failed'
            report(event.reason === 'operator_loop_music_stalled' ? 'operator_loop_music_stall_failed' : 'operator_loop_music_decode_skipped')
          }
          current = undefined; audible = false
          const gap = event.event === 'ended' ? input.resyncGapMs?.() ?? 0 : 0
          if (gap > 0) {
            // The finished player is already released, so every output is idle for the gap.
            report('operator_loop_music_resync_gap', { ms: gap })
            setTimeout(() => { if (run === revision) void next() }, gap)
          } else void next()
        } else if (event.event === 'route_kept' && Number.isSafeInteger(event.outputs)) {
          // A speaker could not join yet; playback continued on the previous speakers.
          report('operator_loop_music_route_kept', { outputs: event.outputs })
        } else if (event.event === 'failed') {
          fail(typeof event.reason === 'string' && /^operator_loop_music_[a-z_]+$/.test(event.reason) ? event.reason : 'operator_loop_music_player_failed', restart)
        }
      } catch { if (run === revision) fail('operator_loop_music_protocol_invalid') }
    })
    process.on('error', () => { if (run === revision) fail('operator_loop_music_player_unavailable', restart) })
    process.stdin.on('error', () => { if (run === revision) fail('operator_loop_music_player_unavailable', restart) })
    process.on('exit', () => { if (run === revision) fail('operator_loop_music_player_exited', restart) })
    preparation = (async () => {
      const copy = async (track: Track) => {
        if (run !== revision) return
        try {
          if (!await unchanged(track)) throw Error()
          if (run !== revision) return
          const prepared = await input.prepare(track.path, track.size, track.mtime, cancellation.signal)
          if (run !== revision) return
          if (!await unchanged(track)) throw Error()
          track.local = prepared; track.status = 'ready'
          report('operator_loop_music_file_ready')
        } catch {
          if (run !== revision) return
          track.status = 'failed'; report('operator_loop_music_download_failed')
        }
        state(); void next()
      }
      const probe = async (track: Track) => {
        try { track.onDisk = await input.isLocal?.(track.path, cancellation.signal) ?? false }
        catch {
          if (run === revision) report('operator_loop_music_availability_unknown')
          track.onDisk = false
        }
        return track
      }
      const pending = tracks.filter(track => track.status === 'pending'), remote: Track[] = []
      let localCopies = Promise.resolve(), firstCloudCopy = Promise.resolve(), localFound = false
      for (let i = 0; i < pending.length; i += MUSIC_METADATA_CONCURRENCY) {
        if (run !== revision) break
        const probes = pending.slice(i, i + MUSIC_METADATA_CONCURRENCY).map(probe)
        // Keep filename order for local copies, and start each as its result
        // arrives so a slow probe of a later file cannot delay the first song.
        for (const result of probes) {
          const track = await result
          if (run !== revision) continue
          if (track.onDisk) {
            localFound = true
            localCopies = localCopies.then(() => copy(track))
          } else remote.push(track)
        }
        if (run === revision && !localFound) void next()
        // A cloud-only opening can start one download while later sources are
        // still being classified. Local preparation has its own serial queue.
        if (i === 0 && run === revision && !localFound && !tracks.some(track => track.status === 'ready')) {
          const firstCloud = remote.shift()
          if (firstCloud) firstCloudCopy = copy(firstCloud)
        }
      }
      await Promise.all([localCopies, firstCloudCopy])
      for (const track of remote) {
        if (run !== revision) break
        await copy(track)
      }
    })().catch(() => { if (run === revision) fail('operator_loop_music_prepare_failed') })
    return firstPlayed
  }
  return {
    stop,
    /** Previous/Next key: replace the current song at once (no re-sync pause). */
    skip(delta: 1 | -1): boolean { return skipper?.(delta) ?? false },
    setVolume(value: number) {
      if (child && Number.isFinite(value) && value >= 0 && value <= 1) child.stdin.write(JSON.stringify({ action: 'volume', value }) + '\n')
    },
    start(): Promise<boolean> { streak = 0; return launch() },
  }
}
