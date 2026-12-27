import type { MediaSkillRequest } from '../../shared/media-skill'
import { matchPlayRequest } from '../../shared/spoken-command'

export interface MediaOrigin {
  turn: number
  item: string
  online: boolean
  youtube: boolean
  clue?: string
}
export interface MediaWork extends MediaOrigin {
  playbackRequested: boolean
  candidates: Set<string>
  fallback?: MediaSkillRequest
  dispatching: boolean
  submitted: boolean
  lookupStarted: boolean
}

const lookup = new Set(['find_media', 'search_youtube'])
const playback = new Set(['play_media', 'play_youtube'])
export const mediaAction = (name: string) => lookup.has(name) || playback.has(name)

/**
 * One foreground effect per Mirror Chat session. A speech detector sees the
 * entire room. Its turn counter is useful for classifying new requests, but
 * never cancels a job. Keep the original authorization and results in RAM.
 */
export class LiveChatWork {
  private current?: MediaWork
  private delegated?: number
  private retiredThrough = -1
  private blockedThrough = -1
  private deadline?: ReturnType<typeof setTimeout>
  private progress?: ReturnType<typeof setTimeout>
  private fallbackTimer?: ReturnType<typeof setTimeout>
  private painting = false

  constructor(private readonly callbacks: {
    progress(kind: 'media' | 'image'): void
    timeout(): void
    finished(): void
  }) {}

  get media() { return this.current }
  get imagePending() { return this.painting }
  get busy() { return !!this.current || this.painting }
  competing(turn: number) { return turn <= this.blockedThrough && turn !== this.current?.turn }

  begin(turn: number) {
    if (this.busy && this.current?.turn !== turn) this.blockedThrough = Math.max(this.blockedThrough, turn)
    this.delegated = turn
  }
  /** Cover the gap between delegation and the first function item. */
  confirmed(origin: MediaOrigin) {
    if (this.delegated === origin.turn && origin.clue && matchPlayRequest(origin.clue)) this.acquire(origin)
  }
  acquire(origin: MediaOrigin) {
    if (this.current?.turn === origin.turn) return this.current
    if (this.busy || !origin.item || origin.turn <= Math.max(this.retiredThrough, this.blockedThrough)) return
    const job = this.current = { ...origin, candidates: new Set<string>(), dispatching: false, submitted: false,
      lookupStarted: false, playbackRequested: !!origin.clue && matchPlayRequest(origin.clue) }
    this.deadline = setTimeout(() => {
      if (this.current !== job) return
      this.finish(job)
      this.callbacks.timeout()
    }, 45000)
    return job
  }
  preserves(turn: number, name: string) {
    const job = this.current
    return !!job && job.turn === turn && !job.dispatching &&
      (lookup.has(name) || playback.has(name) && job.playbackRequested && job.lookupStarted)
  }
  lookup(job: MediaWork) {
    if (job !== this.current || job.lookupStarted) return
    job.lookupStarted = true
    this.progress = setTimeout(() => {
      if (job === this.current && !job.dispatching) this.callbacks.progress('media')
    }, 8000)
  }
  schedule(job: MediaWork, delay: number, play: (request: MediaSkillRequest) => void) {
    if (job !== this.current || job.dispatching || !job.fallback) return
    clearTimeout(this.fallbackTimer)
    this.fallbackTimer = setTimeout(() => {
      if (this.current === job && job.fallback && !job.dispatching) play(job.fallback)
    }, delay)
  }
  claim(job: MediaWork) {
    if (job !== this.current || job.dispatching) return false
    job.dispatching = true
    job.fallback = undefined
    clearTimeout(this.fallbackTimer)
    clearTimeout(this.progress)
    return true
  }
  finish(job: MediaWork) {
    if (this.current !== job) return
    this.retiredThrough = Math.max(this.retiredThrough, job.turn)
    clearTimeout(this.deadline)
    clearTimeout(this.progress)
    clearTimeout(this.fallbackTimer)
    this.current = undefined
    this.callbacks.finished()
  }
  setImage(active: boolean) {
    if (this.painting === active) return
    this.painting = active
    clearTimeout(this.progress)
    if (active) this.progress = setTimeout(() => {
      if (this.painting) this.callbacks.progress('image')
    }, 15000)
  }
  reset() {
    if (this.current) this.finish(this.current)
    this.setImage(false)
    this.delegated = undefined
  }
}
