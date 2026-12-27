import type { CameraSnapshot } from '../../shared/camera-tracking'
import type { StudioIdentity } from '../studio/studio-runtime'
import { selectPhotoFace } from './photo-subject'

/** BGRA, downsampled to a fixed face size so a bigger crop doesn't win on pixel count alone. */
export function faceQuality(pixels: Uint8Array, width: number, facePixels: number): number {
  let edges = 0, exposed = 0
  const light = (i: number) => (pixels[i]! + 2 * pixels[i + 1]! + pixels[i + 2]!) / 4
  const n = pixels.length / 4
  for (let i = 0; i < n; ++i) {
    const y = light(i * 4)
    if (y > 20 && y < 240) exposed++
    if (i >= width && i % width) {
      edges += Math.min(60, Math.abs(y - light((i - 1) * 4)) + Math.abs(y - light((i - width) * 4)))
    }
  }
  return (edges + 12 * exposed) / n + Math.min(1, facePixels / 320) * 6
}

interface Sample { frame: CameraSnapshot; score: number; at: number }
const same = (a: StudioIdentity, b: StudioIdentity) => a.sessionGeneration === b.sessionGeneration && a.realtimeSessionId === b.realtimeSessionId
const face = (frame: CameraSnapshot) => selectPhotoFace(frame.faces ?? [])

// Never reuse an earlier group, edge-clipped face, or unrelated part of the room.
function continuous(previous: CameraSnapshot, current: CameraSnapshot) {
  const a = face(previous), b = face(current)
  if (!a || !b || previous.faceCount !== 1 || current.faceCount !== 1) return false
  const size = Math.min(a.width, b.width)
  return Math.max(a.width, b.width) < size * 1.5 && Math.abs(a.x - b.x) < size * 0.65
    && Math.abs(a.y - b.y) < Math.min(a.height, b.height) * 0.65
}

/** Short, visit-local rolling selection. A fresh still at the wish anchors the subject.
 * Stop sampling during generation. A later wish always starts with a fresh frame. */
export function magicPortraitPicker(input: {
  capture(isCurrent: () => boolean): Promise<CameraSnapshot | null>
  active(owner: StudioIdentity): boolean
  score(frame: CameraSnapshot): number | null
  report(reason: string): void
}) {
  let visit: { owner: StudioIdentity; recent: Sample[]; timer?: ReturnType<typeof setTimeout>; taken: boolean } | undefined
  const reset = () => {
    clearTimeout(visit?.timer)
    if (visit) visit.recent.length = 0
    visit = undefined
  }
  const sample = async (current: () => boolean): Promise<Sample | null> => {
    if (!current()) return null
    const at = Date.now()
    try {
      const frame = await input.capture(current)
      if (!frame || !current() || Date.now() - at > 2500) return null
      const score = input.score(frame)
      return score === null ? null : { frame, score, at }
    } catch { input.report('image_sample_failed'); return null }
  }
  const sync = (owner: StudioIdentity | null) => {
    if (!owner || !input.active(owner)) return reset()
    if (visit && same(visit.owner, owner)) return
    reset()
    const v: NonNullable<typeof visit> = { owner, recent: [], taken: false }
    visit = v
    const tick = async () => {
      if (visit !== v || v.taken) return
      if (!input.active(owner)) return reset()
      const next = await sample(() => visit === v && !v.taken && input.active(owner))
      if (visit !== v || v.taken) return
      if (!input.active(owner)) return reset()
      if (!next || next.frame.faceCount !== 1) v.recent.length = 0
      else {
        if (v.recent.some(s => !continuous(s.frame, next.frame))) v.recent.length = 0
        v.recent = [...v.recent, next].slice(-3)
      }
      v.timer = setTimeout(tick, 1100)
    }
    v.timer = setTimeout(tick, 400)
  }
  const take = async (owner: StudioIdentity, isCurrent = () => true) => {
    if (!isCurrent() || !input.active(owner)) return null
    sync(owner)
    const v = visit
    if (!v) return null
    v.taken = true
    clearTimeout(v.timer)
    const current = () => visit === v && isCurrent() && input.active(owner)
    const recent = v.recent.splice(0)
    let latest = await sample(current)
    if (!current()) return null
    if (!latest) return null
    // Subsequent wishes and very early requests have no warm samples. Compare
    // two consecutive fresh frames without resuming polling behind the artwork.
    if (!recent.length && latest.frame.faceCount === 1) {
      recent.push(latest)
      latest = await sample(current)
      if (!latest || !current()) return null
    }
    const anchor = latest.frame
    const compatible = recent.filter(s => Date.now() - s.at < 4200 && continuous(s.frame, anchor))
    const best = compatible.reduce((a, b) => b.score > a.score ? b : a, latest)
    input.report(compatible.length ? 'image_best_frame_selected' : 'image_current_frame_selected')
    return best.frame
  }
  return { sync, take, reset }
}
