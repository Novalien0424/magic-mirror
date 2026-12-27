import { IMAGE_SKILL } from '../../shared/image-skill'

/** Realtime speaks camera answers and reveals. Live gets one bounded, silent
 * reference only after the matching audio actually played. Never forward pixels. */
export function visualPlaybackContext(input: {
  deliver(text: string): void
  dropped(): void
}) {
  let sequence = 0
  let pending: {
    key: string; current(): boolean; response?: string; text?: string
    started: boolean; done: boolean; drained: boolean
  } | undefined
  function clear() { pending = undefined }
  function check() {
    const p = pending
    if (!p || !p.done || !p.started || !p.drained || !p.text) return
    // The stopped event ends the spoken words. Do not wait for reverb to
    // fade before sending silent context, since the guest can reply immediately.
    clear()
    if (p.current()) input.deliver(IMAGE_SKILL.visualContext + JSON.stringify(p.text))
    else input.dropped()
  }
  return {
    clear,
    begin(current: () => boolean) {
      const key = String(++sequence)
      pending = { key, current, started: false, done: false, drained: false }
      return { mirror_visual: key }
    },
    created(key: unknown, id: string) {
      if (pending && key === pending.key && !pending.response) pending.response = id
    },
    started(id: string) {
      if (pending?.response === id) pending.started = true
    },
    transcript(id: string, text: string) {
      if (pending?.response !== id || pending.text) return
      pending.text = Array.from(text.trim()).slice(0, 240).join('')
      check()
    },
    completed(id: string, ok: boolean) {
      if (pending?.response !== id) return
      if (!ok) { clear(); input.dropped(); return }
      pending.done = true
      check()
    },
    drained(id: string, stopped: boolean) {
      if (pending?.response !== id) return
      if (!stopped || !pending.started) { clear(); input.dropped(); return }
      pending.drained = true
      check()
    },
  }
}
