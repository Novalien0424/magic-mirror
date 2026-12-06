/** Raven's fixed DJ welcome, recorded once from her own voice and replayed at every Dance start
 * (owner ruling 2026-12-06: the live model sometimes said the line twice). Mono 16-bit PCM in a
 * canonical 44-byte WAV, before voice effects. It holds no visitor audio: the recording
 * session's microphone input is a silent stream. */
export const WELCOME_CLIP_MAX_BYTES = 2_000_000
export interface WelcomeClip { sampleRate: number; samples: Float32Array }
const HEADER = 44, MIN_SECONDS = 0.3, MAX_SECONDS = 12
const text = (view: DataView, at: number) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3))

/** Strict: only the layout encodeWelcomeClip writes. Anything else is not a clip. */
export function parseWelcomeClip(bytes: unknown): WelcomeClip | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength <= HEADER || bytes.byteLength > WELCOME_CLIP_MAX_BYTES || bytes.byteLength % 2) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), sampleRate = view.getUint32(24, true)
  const count = (bytes.byteLength - HEADER) / 2
  if (text(view, 0) !== 'RIFF' || view.getUint32(4, true) !== bytes.byteLength - 8 || text(view, 8) !== 'WAVE' || text(view, 12) !== 'fmt '
    || view.getUint32(16, true) !== 16 || view.getUint16(20, true) !== 1 || view.getUint16(22, true) !== 1
    || sampleRate < 8000 || sampleRate > 96000 || view.getUint32(28, true) !== sampleRate * 2 || view.getUint16(32, true) !== 2
    || view.getUint16(34, true) !== 16 || text(view, 36) !== 'data' || view.getUint32(40, true) !== count * 2
    || count < sampleRate * MIN_SECONDS || count > sampleRate * MAX_SECONDS) return null
  const samples = new Float32Array(count)
  for (let i = 0; i < count; i++) samples[i] = view.getInt16(HEADER + i * 2, true) / 32768
  return { sampleRate, samples }
}

/** Cuts the silence around the line (model latency before, buffer drain after) and encodes it.
 * Null when nothing audible was recorded or the result is not a plausible line. */
export function encodeWelcomeClip(recorded: Float32Array, sampleRate: number): Uint8Array | null {
  if (!Number.isFinite(sampleRate) || sampleRate < 8000 || sampleRate > 96000 || !Number.isInteger(sampleRate)) return null
  let first = 0, last = recorded.length - 1
  while (first <= last && !(Math.abs(recorded[first]!) >= 0.005)) first++
  while (last > first && !(Math.abs(recorded[last]!) >= 0.005)) last--
  if (first > last) return null
  const start = Math.max(0, first - Math.round(sampleRate * 0.03)), end = Math.min(recorded.length, last + 1 + Math.round(sampleRate * 0.2))
  const count = end - start, fade = Math.round(sampleRate * 0.005)
  if (count < sampleRate * MIN_SECONDS || count > sampleRate * MAX_SECONDS || HEADER + count * 2 > WELCOME_CLIP_MAX_BYTES) return null
  const bytes = new Uint8Array(HEADER + count * 2), view = new DataView(bytes.buffer)
  const put = (at: number, value: string) => { for (let i = 0; i < 4; i++) view.setUint8(at + i, value.charCodeAt(i)) }
  put(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); put(8, 'WAVE'); put(12, 'fmt '); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, count * 2, true)
  for (let i = 0; i < count; i++) {
    const edge = Math.min(1, (i + 1) / fade, (count - i) / fade), value = Math.max(-1, Math.min(1, (recorded[start + i] || 0) * edge))
    view.setInt16(HEADER + i * 2, Math.round(value * 32767), true)
  }
  return bytes
}
