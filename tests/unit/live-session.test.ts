import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveSession, releaseLiveMicrophoneClones, type LiveOptions } from '../../src/renderer/realtime/live-session'
import { LIVE_CONFIG } from '../../src/shared/live-config'
import { livePrompts } from '../../src/shared/live-prompts'
import { avatarRealtimeTools, studioToolSpecs } from '../../src/shared/avatar-prompt'
import { defaultExperience, sessionExperience } from '../../src/shared/portrait-studio'

const avatar = { name: 'Raven', personality: 'A dry and observant sage.', speakingStyle: 'Measured delivery.', wakeGreeting: 'Awake', sleepFarewell: 'Sleep' }
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function fixture(studio = false) {
  vi.useFakeTimers()
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} })
  const clone = { enabled: true, stop: vi.fn() }
  const mic = { enabled: true, stop: vi.fn(), clone: () => clone }
  const sender = { replaceTrack: vi.fn() }
  const channel = { readyState: 'open', send: vi.fn(), close: vi.fn(), onmessage: undefined as any }
  const receive = (payload: unknown) => channel.onmessage({ data: JSON.stringify(payload) })
  const peer = { addTrack: vi.fn(() => sender), close: vi.fn(), createDataChannel: vi.fn(() => channel),
    iceGatheringState: 'complete', localDescription: { sdp: 'gathered' },
    createOffer: async () => ({ sdp: 'initial' }), setLocalDescription: vi.fn(),
    setRemoteDescription: vi.fn(() => receive({ type: 'session.started', session: { model: LIVE_CONFIG.model } })),
    ontrack: undefined as any }
  const detach = vi.fn(), output = vi.fn<LiveOptions['output']>(() => detach)
  const options = { createPeer: () => peer as unknown as RTCPeerConnection, output, speaking: vi.fn(), listen: vi.fn(() => true),
    audible: vi.fn(() => true), disconnected: vi.fn(), invoke: vi.fn(), report: vi.fn(),
    stream: { getAudioTracks: () => [mic] } as unknown as MediaStream,
    avatar, voice: 'cedar', identity: { realtimeSessionId: 'synthetic', sessionGeneration: 1 },
    studio, tools: studio ? studioToolSpecs(avatar) : avatarRealtimeTools(avatar), open: vi.fn<LiveOptions['open']>().mockResolvedValue({ ok: true, sdp: 'answer' }) }
  const client = createLiveSession(options)
  return { client, options, peer, channel, receive, detach, sender, mic, clone }
}

describe('Live voice session', () => {
  it('releases every clone of the old capture before replacement and keeps it muted', async () => {
    const chat = fixture()
    const studio = fixture(true)
    const source = chat.mic as unknown as MediaStreamTrack
    const clone = vi.fn().mockReturnValueOnce(chat.clone).mockReturnValueOnce(studio.clone)
    chat.mic.clone = clone
    studio.options.stream.getAudioTracks = () => [source]
    await Promise.all([chat.client.connect(), studio.client.connect()])
    releaseLiveMicrophoneClones(source)
    chat.client.sync(); studio.client.sync()
    expect(chat.clone.stop).toHaveBeenCalledOnce()
    expect(studio.clone.stop).toHaveBeenCalledOnce()
    expect(chat.clone.enabled).toBe(false)
    expect(studio.clone.enabled).toBe(false)
    const closing = Promise.all([chat.client.close(), studio.client.close()])
    chat.receive({ type: 'session.closed' }); studio.receive({ type: 'session.closed' })
    await closing
    expect(chat.clone.stop).toHaveBeenCalledOnce()
    expect(studio.clone.stop).toHaveBeenCalledOnce()
  })
  it('forwards a missed Studio reply once, never silence, a superseded reply or in-flight work', async () => {
    const f = fixture(true)
    await f.client.connect()
    f.client.studioReply(' ', () => true)
    await vi.advanceTimersByTimeAsync(3000)
    f.client.studioReply('superseded', () => true)
    f.client.visitorStarted()
    await vi.advanceTimersByTimeAsync(3000)
    f.client.studioReply('already answered', () => false)
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.channel.send).not.toHaveBeenCalled()
    f.client.studioReply('yes', () => true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(f.channel.send.mock.calls.map(([data]) => JSON.parse(data))).toMatchObject([
      { type: 'response.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'yes' }] } },
      { type: 'response.create' },
    ])
    f.receive({ type: 'response.event', event: { type: 'response.created', response: { id: 'in-flight' } } })
    f.client.studioReply('in progress', () => true)
    await vi.advanceTimersByTimeAsync(3000)
    expect(f.channel.send).toHaveBeenCalledTimes(2)
    const closing = f.client.close()
    f.receive({ type: 'session.closed' })
    await closing
  })
  it('isolates Studio tools, uses the Studio character and supplies each new step to voice and reasoning', async () => {
    const experience = sessionExperience(defaultExperience())
    const configured = { ...avatar, experience: { ...experience, studio: { ...experience.studio, character: 'A poetic painter.' } } }
    const spec = livePrompts(configured, studioToolSpecs(configured), true)
    expect(spec.instructions).toContain('A poetic painter.')
    expect(spec.backendInstructions).not.toContain('A poetic painter.')
    const f = fixture(true)
    await f.client.connect()
    const offer = f.options.open.mock.calls[0]![0]
    expect(offer.studio).toBe(true)
    const tools = offer.tools.map(t => t.name)
    expect(tools).toContain('studio_answer')
    for (const name of ['find_media','memory','play_youtube','start_portrait_studio']) expect(tools).not.toContain(name)
    f.client.studioStep('The next answer belongs to question 3.', 'question')
    const updates = f.channel.send.mock.calls.map(([data]) => JSON.parse(data))
    expect(updates[0].session.delegation.responses.tool_choice).toBe('none')
    expect(updates[1]).toMatchObject({ type: 'session.thinking.append', content: 'The next answer belongs to question 3.' })
    expect(updates[0].session.delegation.responses.instructions).toContain('question 3.')
    f.receive({ type: 'session.thinking.appended', client_event_id: updates[1].event_id })
    f.client.studioStep('Question 4', 'question', true)
    const timeout = f.channel.send.mock.calls.slice(2).map(([data]) => JSON.parse(data))
    expect(timeout.at(-1)).toMatchObject({ type: 'response.item.create', item: { role: 'developer',
      content: [{ text: expect.stringContaining('Question 4') }] } })
    expect(timeout.some(e => e.type === 'response.create')).toBe(false)
    for (const e of timeout) if (e.type === 'session.thinking.append')
      f.receive({ type: 'session.thinking.appended', client_event_id: e.event_id })
    f.channel.send.mockClear()
    f.client.studioStep('Still painting', 'painting')
    f.client.studioStep('Picture displayed', 'reveal')
    const reveal = f.channel.send.mock.calls.map(([data]) => JSON.parse(data))
    expect(reveal.filter(e => e.type === 'session.update').map(e => e.session.delegation.responses.tool_choice)).toEqual(['auto', 'none'])
    expect(reveal.at(-1)).toMatchObject({ type: 'response.item.create', item: { role: 'developer',
      content: [{ text: 'Picture displayed' }] } })
    f.options.listen.mockReturnValue(false)
    f.client.visitorStarted()
    expect(f.channel.send).toHaveBeenCalledTimes(reveal.length)
    f.options.listen.mockReturnValue(true)
    f.client.visitorStarted()
    f.client.visitorStarted()
    expect(f.channel.send).toHaveBeenCalledTimes(reveal.length + 1)
    expect(JSON.parse(f.channel.send.mock.calls.at(-1)![0]).session.delegation.responses.tool_choice).toBe('required')
    for (const e of reveal) if (e.type === 'session.thinking.append')
      f.receive({ type: 'session.thinking.appended', client_event_id: e.event_id })
    const closing = f.client.close()
    f.receive({ type: 'session.closed' })
    await closing
  })
  it('keeps the published persona with the voice and uses only enabled Magic Mirror tools', () => {
    const prompts = livePrompts({ ...avatar, experience: { ...sessionExperience(defaultExperience()), defaultMode: 'magic' } })
    for (const content of [avatar.name, avatar.personality, avatar.speakingStyle]) {
      expect(prompts.instructions).toContain(content)
      expect(prompts.backendInstructions).not.toContain(content)
    }
    expect(prompts.tools.map(t => t.name).sort()).toEqual(['create_image','dismiss_image','edit_image','return_to_dormant','set_reply_language'])
    expect(prompts.backendInstructions).toContain('FAIREST')
    expect(prompts.instructions).not.toContain('FAIREST')
  })
  it('offers only the shared audio source and keeps cues, tool state and close under application control', async () => {
    const f = fixture()
    await f.client.connect()
    expect(f.peer.addTrack).toHaveBeenCalledOnce()
    expect(f.options.open.mock.calls[0]![0]).toMatchObject({ voice: 'cedar', sdp: 'gathered' })
    f.peer.ontrack({ track: { kind: 'audio' } })
    const [, audible, speak] = f.options.output.mock.calls[0]!
    speak(true); expect(f.client.speaking).toBe(true)
    f.options.listen.mockReturnValue(false)
    f.client.sync()
    expect(f.clone.enabled).toBe(false)
    expect(f.mic.enabled).toBe(true)
    f.client.interrupt()
    expect(audible()).toBe(false)
    const update = JSON.parse(f.channel.send.mock.calls.at(-1)![0])
    f.receive({ type: 'session.instructions.appended', client_event_id: update.event_id })
    f.client.visitorStarted()
    expect(audible()).toBe(true)
    const next = { enabled: true, stop: vi.fn() }
    await f.client.replaceTrack({ clone: () => next } as unknown as MediaStreamTrack)
    expect(f.clone.stop).toHaveBeenCalledOnce()
    expect(next.enabled).toBe(false)
    const closed = f.client.close()
    expect(next.enabled).toBe(false)
    expect(next.stop).toHaveBeenCalledOnce()
    expect(f.mic.stop).not.toHaveBeenCalled()
    expect(f.detach).toHaveBeenCalledOnce()
    expect(f.channel.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'session.close' }))
    f.receive({ type: 'session.closed' })
    await closed
    expect(next.stop).toHaveBeenCalledOnce()
    await f.client.close()
    expect(f.peer.close).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('silences the mic immediately and drains only matching context acknowledgments before closing', async () => {
    const f = fixture()
    await f.client.connect()
    f.client.context('synthetic')
    const update = JSON.parse(f.channel.send.mock.calls[0]![0])
    const closing = f.client.close()
    expect(f.clone.enabled).toBe(false)
    f.receive({ type: 'session.thinking.appended', client_event_id: 'unrelated' })
    await vi.advanceTimersByTimeAsync(100)
    expect(f.channel.send).toHaveBeenCalledOnce()
    f.receive({ type: 'session.thinking.appended', client_event_id: update.event_id })
    await vi.advanceTimersByTimeAsync(10)
    expect(f.channel.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'session.close' }))
    f.receive({ type: 'session.closed' })
    await closing
    expect(vi.getTimerCount()).toBe(0)
  })

  it('offers one progress cue after a second of waiting, including time spent routing', async () => {
    const f = fixture()
    await f.client.connect()
    f.client.visitorStopped()
    await vi.advanceTimersByTimeAsync(750)
    f.client.beginLookup('checking')
    await vi.advanceTimersByTimeAsync(249)
    expect(f.channel.send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    const update = JSON.parse(f.channel.send.mock.calls[0]![0])
    expect(update).toMatchObject({ type: 'session.commentary.append', delegation_id: null, content: 'checking' })
    f.receive({ type: 'session.commentary.appended', client_event_id: update.event_id })
    f.client.beginLookup('duplicate')
    await vi.advanceTimersByTimeAsync(1500)
    expect(f.channel.send).toHaveBeenCalledOnce()
    const ending = f.client.close()
    f.receive({ type: 'session.closed' })
    await ending
  })
  it('skips progress after fast completion, interruption, a spoken reply or a blocked cue', async () => {
    const f = fixture()
    await f.client.connect()
    f.client.beginLookup('fast')
    f.client.endLookup()
    await vi.advanceTimersByTimeAsync(1100)
    f.client.beginLookup('interrupted')
    f.client.visitorStarted()
    await vi.advanceTimersByTimeAsync(1100)
    f.client.beginLookup('answered')
    f.peer.ontrack({ track: { kind: 'audio' } })
    const speak = f.options.output.mock.calls[0]![2]
    speak(true); speak(false)
    await vi.advanceTimersByTimeAsync(1100)
    f.client.visitorStarted()
    f.client.beginLookup('muted')
    f.options.audible.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(1100)
    expect(f.channel.send).not.toHaveBeenCalled()
    const ending = f.client.close()
    f.receive({ type: 'session.closed' })
    await ending
  })

  it('fails closed on a mismatched provider model', async () => {
    const f = fixture()
    f.peer.setRemoteDescription.mockImplementation(() => f.receive({ type: 'session.started', session: { model: 'wrong' } }))
    await expect(f.client.connect()).rejects.toThrow()
    expect(f.clone.stop).toHaveBeenCalledOnce()
    expect(f.peer.close).toHaveBeenCalledOnce()
    expect(f.options.invoke).not.toHaveBeenCalled()
  })
  it('reports unconfirmed close and releases a disconnected peer', async () => {
    const f = fixture()
    await f.client.connect()
    const closed = f.client.close()
    await vi.advanceTimersByTimeAsync(5100)
    await closed
    expect(f.options.report).toHaveBeenCalledWith('live_close_unconfirmed')
    expect(f.peer.close).toHaveBeenCalledOnce()
  })
})
