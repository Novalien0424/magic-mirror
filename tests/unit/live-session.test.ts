import { afterEach, describe, expect, it, vi } from 'vitest'
import { createLiveSession, type LiveOptions } from '../../src/renderer/realtime/live-session'
import { LIVE_CONFIG } from '../../src/shared/live-config'
import { livePrompts } from '../../src/shared/live-prompts'
import { avatarRealtimeTools } from '../../src/shared/avatar-prompt'
import { defaultExperience, sessionExperience } from '../../src/shared/portrait-studio'

const avatar = { name: 'Raven', personality: 'A dry and observant sage.', speakingStyle: 'Measured delivery.', wakeGreeting: 'Awake', sleepFarewell: 'Sleep' }
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

function fixture() {
  vi.useFakeTimers()
  vi.stubGlobal('MediaStream', class { constructor(readonly tracks: unknown[]) {} })
  const mic = { enabled: true, stop: vi.fn() }, clone = { enabled: true, stop: vi.fn() }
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
    stream: { getAudioTracks: () => [{ ...mic, clone: () => clone }] } as unknown as MediaStream,
    avatar, voice: 'cedar', identity: { realtimeSessionId: 'synthetic', sessionGeneration: 1 },
    tools: avatarRealtimeTools(avatar), open: vi.fn<LiveOptions['open']>().mockResolvedValue({ ok: true, sdp: 'answer' }) }
  const client = createLiveSession(options)
  return { client, options, peer, channel, receive, detach, sender, mic, clone }
}

describe('Live voice session', () => {
  it('keeps the published persona in both prompts and uses only enabled Magic Mirror tools', () => {
    const prompts = livePrompts({ ...avatar, experience: { ...sessionExperience(defaultExperience()), defaultMode: 'magic' } })
    for (const prompt of [prompts.instructions, prompts.backendInstructions]) {
      expect(prompt).toContain(avatar.name)
      expect(prompt).toContain(avatar.personality)
      expect(prompt).toContain(avatar.speakingStyle)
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
    expect(next.stop).not.toHaveBeenCalled()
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
