import type { DanceWelcomeBundle } from '../../shared/dance-floor'
import { encodeWelcomeClip } from '../../shared/dance-welcome-clip'
import { createRealtimeSession, type RealtimeSessionHandle } from '../realtime/realtime-session-adapter'

/** The model sometimes repeats or changes the fixed line; an inexact take is never heard or kept. */
const TAKES = 3

/** Records Raven saying the DJ welcome, inaudibly: the session plays into a muted element that
 * reaches no speaker, and its microphone input is a silent stream. Only a take whose own
 * transcript equals the line becomes a clip. Rejects when no take is exact or it is cancelled. */
export async function recordDanceWelcome(input: {
  bundle: DanceWelcomeBundle & { clientSecret: string }; signal: AbortSignal; degraded(): void
}): Promise<Uint8Array> {
  const { bundle, signal } = input
  const element = document.createElement('audio'); element.autoplay = true; element.muted = true; element.volume = 0
  const context = new AudioContext(), microphone = context.createMediaStreamDestination()
  let session: RealtimeSessionHandle | undefined, recorder: MediaRecorder | undefined
  const cancelled = new Promise<never>((_resolve, reject) => {
    const abort = (): void => reject(Error('dance_cancelled'))
    if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true })
  })
  cancelled.catch(() => undefined)
  const pause = (ms: number) => Promise.race([new Promise<void>(resolve => setTimeout(resolve, ms)), cancelled])
  try {
    await Promise.race([context.resume(), cancelled])
    const failed = new Promise<never>((_resolve, reject) => {
      session = createRealtimeSession({ preview: true, snapshot: bundle.snapshot, clientSecret: bundle.clientSecret,
        mediaStream: microphone.stream, audioElement: element, sessionId: `dance-${bundle.generation}`, sessionGeneration: bundle.generation + 1,
        avatar: { ...bundle.avatar, wakeGreeting: '', sleepFarewell: '' },
        eventSink: event => { if (event.status === 'failed' || event.status === 'degraded') input.degraded() },
        onFailure: () => reject(Error('dance_welcome_session_failed')),
      })
    })
    failed.catch(() => undefined)
    await Promise.race([session!.connect(), failed, cancelled])
    for (let wait = 0; !(element.srcObject instanceof MediaStream) && wait < 60; wait++) await pause(50)
    const stream = element.srcObject
    if (!(stream instanceof MediaStream) || !session!.danceWelcome) throw Error('dance_welcome_unavailable')
    for (let take = 0; take < TAKES; take++) {
      const chunks: Blob[] = [], active = recorder = new MediaRecorder(stream, { audioBitsPerSecond: 256000 })
      const stopped = new Promise<void>(resolve => { active.onstop = () => resolve() })
      active.ondataavailable = event => { if (event.data.size) chunks.push(event.data) }
      active.start()
      const exact = await Promise.race([new Promise<boolean>(resolve =>
        session!.danceWelcome!(bundle.language, signal, (completed, same) => resolve(completed && same))), failed, cancelled])
      // The provider reports the end of playback before the last received audio leaves the jitter buffer.
      await pause(400); active.stop(); await Promise.race([stopped, cancelled])
      if (!exact) continue
      const decoded = await context.decodeAudioData(await new Blob(chunks, { type: active.mimeType }).arrayBuffer())
      const clip = encodeWelcomeClip(decoded.getChannelData(0), decoded.sampleRate)
      if (clip) return clip
    }
    throw Error('dance_welcome_inexact')
  } finally {
    if (recorder && recorder.state !== 'inactive') try { recorder.stop() } catch { /* already stopped */ }
    for (const track of microphone.stream.getTracks()) track.stop()
    await Promise.allSettled([session?.close('dance_finished'), context.close()])
    element.pause(); element.srcObject = null
  }
}
