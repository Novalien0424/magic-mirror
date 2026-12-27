import { LIVE_CONFIG } from '../../shared/live-config'
import { LIVE_PROMPTS, livePrompts } from '../../shared/live-prompts'
import type { AvatarSessionSettings } from '../../shared/avatar-prompt'
import type { MirrorBridge, RealtimeSessionIdentity } from '../../shared/bridge'
import type { RealtimeToolSpec } from '../../shared/realtime-tools'
import type { StudioPhase } from '../../shared/portrait-studio'
import { createLiveDelegation, type LiveTaskHooks } from './live-delegation'

export type LiveExchange = NonNullable<MirrorBridge['openLiveSession']>
export type LiveOutput = (stream: MediaStream, enabled: () => boolean, speaking: (active: boolean) => void) => () => void
export interface LiveOptions {
  studio?: boolean
  identity: RealtimeSessionIdentity
  avatar: AvatarSessionSettings
  tools: readonly RealtimeToolSpec[]
  voice: string
  stream: MediaStream
  open: LiveExchange
  output: LiveOutput
  speaking(active: boolean): void
  listen(): boolean
  audible(): boolean
  invoke(name: string, args: string, turn?: number): Promise<unknown>
  finalized?(turn?: number): void
  task?: LiveTaskHooks
  visitorTurn?(): number
  report(reason: string): void
  disconnected(): void
  createPeer?: () => RTCPeerConnection
}

const microphoneClones = new WeakMap<MediaStreamTrack, Set<MediaStreamTrack>>()

/** A browser capture source stays open until its original and all clones stop. */
export function releaseLiveMicrophoneClones(source: MediaStreamTrack): void {
  const clones = microphoneClones.get(source)
  if (clones) {
    for (const clone of clones) { clone.enabled = false; clone.stop() }
    clones.clear()
  }
  microphoneClones.delete(source)
}

/** Owns only an audio sender cloned from the existing mic, never another device acquisition. */
export function createLiveSession(options: LiveOptions) {
  let peer: RTCPeerConnection | undefined, events: RTCDataChannel | undefined, sender: RTCRtpSender | undefined
  let track: MediaStreamTrack | undefined, detach: (() => void) | undefined
  let ready = false, closed = false, speaking = false, silenced = false
  let lookupTimer: ReturnType<typeof setTimeout> | undefined
  let replyTimer: ReturnType<typeof setTimeout> | undefined
  let speechEnded = 0, acknowledged = false
  let gateTimer: ReturnType<typeof setInterval> | undefined
  const ownedClones = new Map<MediaStreamTrack, Set<MediaStreamTrack>>()
  function cloneInput(source: MediaStreamTrack): MediaStreamTrack {
    const clone = source.clone()
    clone.enabled = false
    const clones = microphoneClones.get(source) ?? new Set<MediaStreamTrack>()
    microphoneClones.set(source, clones)
    clones.add(clone)
    ownedClones.set(clone, clones)
    return clone
  }
  function stopClone(clone: MediaStreamTrack): void {
    const clones = ownedClones.get(clone)
    if (clones?.delete(clone)) clone.stop()
    ownedClones.delete(clone)
  }
  let rejectStart: (() => void) | undefined, resolveEnd: (() => void) | undefined
  let closing: Promise<void> | undefined
  const prompts = livePrompts(options.avatar, options.tools, options.studio)
  const pendingContext = new Set<string>()
  let nextContext = 0, drained: (() => void) | undefined
  function send(event: Record<string, unknown>) {
    if (!ready || closed || events?.readyState !== 'open') throw Error('live_channel_unavailable')
    events.send(JSON.stringify(event))
  }
  let structuredStep = false
  let waitingForGuest = false
  const delegation = createLiveDelegation({ send, invoke: options.invoke, report: options.report, finalized: options.finalized, visitorTurn: options.visitorTurn,
    applicationOwnsReply: () => structuredStep, task: options.task })
  let gatheringDone: (() => void) | undefined
  function fail() {
    if (closed) return
    if (ready) options.disconnected()
    else rejectStart?.()
    void close()
  }
  function sync() {
    if (track && ownedClones.get(track)?.has(track)) track.enabled = !closed && ready && options.listen()
  }
  function context(content: string, type: 'session.thinking.append' | 'session.instructions.append' | 'session.commentary.append' = 'session.thinking.append') {
    if (!ready || closed) return
    // A Unicode scalar can take up to four tokens. Keep each fragment below the 500-token limit.
    const chars = Array.from(content)
    try {
      for (let i = 0; i < chars.length; i += 120) {
        const event_id = 'mirror_context_' + (++nextContext)
        send({ type, event_id, delegation_id: null, content: chars.slice(i, i + 120).join('') })
        pendingContext.add(event_id)
      }
    } catch { options.report('live_context_failed') }
  }
  // The scripted prompts are out of band. Give both the voice and its backend
  // the current application step, including transitions made entirely by silence.
  function studioStep(guidance: string, phase: StudioPhase, skippedQuestion = false) {
    clearTimeout(replyTimer)
    if (!ready || closed || !options.studio) return
    structuredStep = ['name', 'confirm', 'question', 'reveal'].includes(phase)
    const update = skippedQuestion ? LIVE_PROMPTS.studioTimeout.replace('{{guidance}}', () => guidance) : guidance
    // Guidance is application state. Requiring a tool before the visitor
    // replies can turn the opening or a reaction into a fabricated answer.
    waitingForGuest = structuredStep
    try {
      send({ type: 'session.update', session: { delegation: { type: 'responses',
        responses: { instructions: prompts.backendInstructions + '\n\n' + update, tool_choice: structuredStep ? 'none' : 'auto' } } } })
      context(update)
      // Timeouts and image arrivals have no corresponding tool result. Put
      // these after the obsolete step in history without requesting a turn.
      if (skippedQuestion || phase === 'reveal') send({ type: 'response.item.create', item: {
        type: 'message', role: 'developer', content: [{ type: 'input_text', text: update }],
      } })
    } catch { options.report('live_context_failed') }
  }
  function armStudioReply() {
    if (!waitingForGuest || !ready || closed || !options.listen()) return
    try {
      send({ type: 'session.update', session: { delegation: { type: 'responses',
        responses: { tool_choice: 'required' } } } })
      waitingForGuest = false
    } catch { options.report('live_context_failed') }
  }
  // Live can treat a short confirmation as a backchannel. Give its normal
  // delegation the first opportunity, then queue the actual final words once.
  function studioReply(text: string, current: () => boolean) {
    if (!options.studio || closed || !ready || !text.trim() || !current()) return
    armStudioReply()
    clearTimeout(replyTimer)
    replyTimer = setTimeout(() => {
      if (!closed && options.listen() && delegation.requestReply(text, current)) {
        options.report('live_studio_reply_forwarded')
      }
    }, 2500)
  }
  function endLookup() {
    clearTimeout(lookupTimer)
    lookupTimer = undefined
  }
  function beginLookup(line: string) {
    if (closed || !ready || acknowledged || lookupTimer || silenced || speaking) return
    // Count from the end of speech, including backend routing. Never block the lookup.
    const delay = speechEnded ? Math.max(0, speechEnded + 1000 - Date.now()) : 1000
    lookupTimer = setTimeout(() => {
      lookupTimer = undefined
      if (closed || silenced || speaking || acknowledged || !options.listen() || !options.audible()) return
      acknowledged = true
      context(line, 'session.commentary.append')
    }, delay)
  }
  function interrupt() {
    endLookup()
    if (closed || silenced) return
    silenced = true
    context(LIVE_PROMPTS.interrupt, 'session.instructions.append')
  }
  async function connect() {
    if (peer || closed) throw Error('live_session_unavailable')
    const connection = peer = options.createPeer?.() ?? new RTCPeerConnection()
    const original = options.stream.getAudioTracks()[0]
    if (!original) throw Error('live_microphone_missing')
    track = cloneInput(original)
    sender = connection.addTrack(track, new MediaStream([track]))
    const channel = events = connection.createDataChannel('oai-events')
    let timer: ReturnType<typeof setTimeout> | undefined
    const started = new Promise<void>((resolve, reject) => {
      rejectStart = () => reject(Error('live_start_failed'))
      timer = setTimeout(rejectStart, 15000)
      channel.onmessage = ({ data }) => {
        let event: Record<string, unknown>
        try { event = JSON.parse(data) } catch { options.report('live_event_invalid'); return }
        if (!event || typeof event !== 'object') { options.report('live_event_invalid'); return }
        if (event.type === 'session.commentary.appended' || event.type === 'session.instructions.appended' || event.type === 'session.thinking.appended') {
          if (typeof event.client_event_id === 'string') pendingContext.delete(event.client_event_id)
          if (!pendingContext.size) drained?.()
          return
        }
        if (event.type === 'session.closed') { if (closed) resolveEnd?.(); else fail(); return }
        if (closed) return
        if (event.type === 'session.started') {
          const session = event.session as { model?: string } | undefined
          if (session?.model !== LIVE_CONFIG.model) { fail(); return }
          ready = true; sync(); resolve()
        } else if (event.type === 'error') {
          const error = event.error as {code?: string} | undefined
          if (error?.code === 'responses_validation_failed') { options.report('live_backend_rejected'); fail() }
          else options.report('live_event_rejected')
        } else if (ready) delegation.handle(event)
      }
      channel.onclose = () => { if (!closed) fail() }
      channel.onerror = fail
      connection.onconnectionstatechange = () => { if (connection.connectionState === 'failed') fail() }
      connection.ontrack = event => {
        if (closed || event.track.kind !== 'audio') return
        detach?.()
        try {
          detach = options.output(new MediaStream([event.track]), () => ready && !closed && !silenced && options.audible(), active => {
            if (active) { acknowledged = true; endLookup() }
            if (!closed && active !== speaking) { speaking = active; options.speaking(active) }
          })
        } catch { fail() }
      }
    })
    try {
      const negotiate = async () => {
        const offer = await connection.createOffer()
        if (closed || !offer.sdp) throw Error('live_offer_failed')
        await connection.setLocalDescription(offer)
        if (closed) return
        // The HTTP exchange is the only SDP exchange, so include gathered ICE candidates.
        if (connection.iceGatheringState !== 'complete') await new Promise<void>(resolve => {
          const done = () => {
            if (!closed && connection.iceGatheringState !== 'complete') return
            connection.removeEventListener('icegatheringstatechange', done)
            gatheringDone = undefined
            resolve()
          }
          gatheringDone = done
          connection.addEventListener('icegatheringstatechange', done)
          done()
        })
        if (closed) return
        const sdp = connection.localDescription?.sdp
        if (!sdp) throw Error('live_offer_failed')
        const result = await options.open({ identity: options.identity, sdp, voice: options.voice,
          ...(options.studio ? { studio: true as const } : {}), ...prompts })
        if (closed) return
        if (!result.ok) { options.report(result.reason); throw Error('live_exchange_failed') }
        await connection.setRemoteDescription({ type: 'answer', sdp: result.sdp })
      }
      await Promise.all([started, negotiate()])
      if (closed) throw Error('live_session_closed')
      gateTimer = setInterval(sync, 20)
      options.report('live_ready')
    } catch (error) { void close(); throw error }
    finally { clearTimeout(timer); rejectStart = undefined }
  }
  async function replaceTrack(value: MediaStreamTrack) {
    if (!sender || closed) return
    const next = cloneInput(value)
    try { await sender.replaceTrack(next) } catch (error) { stopClone(next); throw error }
    if (closed) { stopClone(next); return }
    if (track) stopClone(track)
    track = next; sync()
  }
  function close() {
    if (closing) return closing
    closed = true
    clearTimeout(replyTimer)
    clearInterval(gateTimer)
    endLookup()
    gatheringDone?.()
    rejectStart?.()
    delegation.close()
    // Release capture immediately, while keeping the timeline alive until session.closed.
    if (track) track.enabled = false
    for (const clone of ownedClones.keys()) stopClone(clone)
    detach?.()
    closing = (async () => {
      if (ready && events?.readyState === 'open') {
        // Closing with a context update in flight causes context_injection_incomplete.
        // The disabled track carries silence while the provider acknowledges the last cue.
        const deadline = Date.now() + 5000
        if (pendingContext.size) await new Promise<void>(resolve => {
          const timeout = setTimeout(() => { options.report('live_context_failed'); resolve() }, 2000)
          drained = () => { clearTimeout(timeout); resolve() }
        })
        await new Promise<void>(resolve => {
          const timeout = setTimeout(() => { options.report('live_close_unconfirmed'); resolve() }, Math.max(0, deadline - Date.now()))
          resolveEnd = () => { clearTimeout(timeout); resolve() }
          try { events!.send(JSON.stringify({ type: 'session.close' })) } catch { options.report('live_close_unconfirmed'); resolveEnd() }
        })
      }
      events?.close(); peer?.close()
    })()
    return closing
  }
  return { connect, replaceTrack, close, sync, context, studioStep, studioReply, interrupt, get speaking() { return speaking },
    beginLookup, endLookup,
    visitorStarted() { clearTimeout(replyTimer); endLookup(); speechEnded = 0; acknowledged = false; silenced = false; armStudioReply(); sync() },
    visitorStopped() { speechEnded = Date.now() },
    reset() { clearTimeout(replyTimer); delegation.reset(); interrupt(); sync() } }
}
