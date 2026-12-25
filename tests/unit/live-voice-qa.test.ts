import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: {} }))
vi.mock('../../src/main/raven-conversation-qa', () => ({ synthesize: vi.fn() }))
import { liveVoiceProbe } from '../../src/main/live-voice-qa'
import { LIVE_CONFIG } from '../../src/shared/live-config'

function probe(youtube = false, studio: 'active' | 'silent' | false = false, room = false) {
  vi.useFakeTimers()
  const q = { connections: [] as Peer[], tracks: [{ stop: vi.fn() }], usage: [], errors: [], asr: 0,
    records: [] as Array<{ role: string; stage: string; at: number; text: string }>,
    state: () => ({ released: true, connections: 2, stops: 1 }), speak: vi.fn(async (_index?: number) => 2) }
  class Channel {
    listeners: ((e: { data: string }) => void)[] = []
    addEventListener(_name: string, listener: (e:{data:string}) => void) { this.listeners.push(listener) }
    send(_data: string) {}
    receive(event: unknown) { for (const l of this.listeners) l({ data: JSON.stringify(event) }) }
  }
  class Peer {
    channel = new Channel()
    close = vi.fn()
    constructor() { q.connections.push(this) }
    createDataChannel() { return this.channel }
    getReceivers() { return [{ track: { kind: 'audio', readyState: 'live' } }] }
    async getStats() { return new Map([['audio', { type: 'inbound-rtp', kind: 'audio', totalAudioEnergy: 0.2, packetsReceived: 20 }]]) }
  }
  const browser = { RTCPeerConnection: Peer }
  new Function('window', 'q', liveVoiceProbe(false, false, youtube, studio, room))(browser, q)
  const live = (q as typeof q & { live: { stage: string; metrics(): Promise<Record<string, unknown>>; aborted: boolean; roomSpeech(): Promise<void> } }).live
  const first = new browser.RTCPeerConnection()
  first.createDataChannel()
  const peer = new browser.RTCPeerConnection()
  const channel = peer.createDataChannel()
  channel.receive({ type: 'session.started', session: { model: LIVE_CONFIG.model } })
  return { browser, q, first, peer, channel, live }
}
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
describe('Live QA instrumentation', () => {
  it('retains only counts, character booleans, audio energy and cumulative provider usage in metrics', async () => {
    const { channel, live } = probe()
    live.stage = 'character'
    channel.receive({ type: 'session.output_transcript.delta', delta: '我是魔鏡 Raven。' })
    channel.receive({ type: 'session.usage.updated', usage: { seconds: 1 } })
    channel.receive({ type: 'session.closed', usage: { seconds: 2 } })
    channel.receive({ type: 'response.event', event: { type: 'response.created', response: { id: 'r' } } })
    channel.receive({ type: 'response.event', event: { type: 'response.completed', response: { id: 'r', usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 10 } } } } })
    channel.receive({ type: 'response.event', event: { type: 'response.completed', response: { id: 'r', usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 10 } } } } })
    const m = await live.metrics()
    expect(m).toMatchObject({ name: true, character: true, chinese: true, english: false, energy: 0.2, packets: 20,
      liveSeconds: 2, input: 100, output: 20, cached: 10, responses: 1, usageResponses: 1 })
    expect(JSON.stringify(m)).not.toContain('Raven')
    expect(JSON.stringify(m)).not.toContain('魔鏡')
  })
  it('closes both peers on the fourth backend response and prevents reconnect', () => {
    const { channel, live, first, peer, browser, q } = probe()
    for (let i = 1; i <= 4; i++) channel.receive({ type: 'response.event', event: { type: 'response.created', response: { id: 'r' + i } } })
    expect(live.aborted).toBe(true)
    expect(first.close).toHaveBeenCalledOnce()
    expect(peer.close).toHaveBeenCalledOnce()
    expect(q.tracks[0].stop).toHaveBeenCalledOnce()
    expect(() => new browser.RTCPeerConnection()).toThrow('live_qa_connection_budget')
  })
  it('checks actual YouTube candidates and records only metadata', async () => {
    const { channel, live, q } = probe(true)
    const id = 'abcd1234efg', other = 'abcd1234efh'
    const payload = (name: string, args: unknown, callId: string) => ({ type: 'response.event',
      event: { type: 'response.output_item.done', item: { type: 'function_call', name, arguments: JSON.stringify(args), call_id: callId } } })
    channel.receive(payload('find_media', { query: 'private test clue' }, 'one'))
    channel.send(JSON.stringify({ type: 'response.item.create', item: { type: 'function_call_output', output: JSON.stringify({
      status: 'accepted', youtube: { videos: [{ url: 'https://www.youtube.com/watch?v=' + id, title: 'private test title' }] }
    }) } }))
    await q.speak()
    channel.send(JSON.stringify({ type: 'session.commentary.append', content: 'private acknowledgement' }))
    channel.receive({ type: 'session.commentary.appended' })
    channel.receive(payload('play_youtube', { url: 'https://www.youtube.com/watch?v=' + id, mode: 'once', kind: 'video' }, 'two'))
    const player = live as typeof live & { matchesPlayer(id: string): boolean }
    expect(player.matchesPlayer(id)).toBe(true)
    expect(player.matchesPlayer(other)).toBe(false)
    const m = await live.metrics()
    expect(m.youtube).toMatchObject({ candidates: 1, selected: true, commentary: 1, commentaryAcknowledged: 1 })
    expect(m.wrongTools).toBe(0)
    expect(JSON.stringify(m)).not.toMatch(/abcd1234efg|private test|private acknowledgement/)
    channel.receive(payload('play_youtube', { url: 'https://www.youtube.com/watch?v=' + other, mode: 'once', kind: 'video' }, 'three'))
    expect(live.aborted).toBe(true)
  })
  it('keeps original speech timing, counts only pending Mandarin ASR and guards the selected owner during room speech', async () => {
    const { channel, live, q } = probe(true, false, true)
    const id = 'abcd1234efg', other = 'abcd1234efh'
    const call = (name: string, args: unknown, owner = 'original') => ({
      type: 'response.event', delegation_id: owner,
      event: { type: 'response.output_item.done', item: { type: 'function_call', name, arguments: JSON.stringify(args), call_id: name } },
    })
    await q.speak(0)
    const speechEnd = Date.now()
    vi.advanceTimersByTime(2000)
    channel.receive(call('search_youtube', { query: 'private clue' }))
    const speaking = live.roomSpeech()
    await vi.advanceTimersByTimeAsync(350)
    await speaking
    q.records.push(
      { role: 'visitor', stage: 'youtube_room_noise', at: Date.now(), text: '明天見吧' },
      { role: 'visitor', stage: 'youtube', at: Date.now(), text: '不要計入' },
    )
    vi.advanceTimersByTime(500)
    channel.send(JSON.stringify({ type: 'response.item.create', item: { type: 'function_call_output', call_id: 'search_youtube',
      output: JSON.stringify({ status: 'accepted', youtube: { videos: [
        { url: 'https://www.youtube.com/watch?v=' + id }, { url: 'https://www.youtube.com/watch?v=' + other },
      ] } }) } }))
    q.records.push({ role: 'visitor', stage: 'youtube_room_noise', at: Date.now() + 100, text: '太晚了' })
    const player = live as typeof live & { matchesPlayer(id: string): boolean }
    expect(player.matchesPlayer(id)).toBe(true)
    expect(player.matchesPlayer(other)).toBe(false)
    channel.receive(call('play_youtube', { url: 'https://www.youtube.com/watch?v=' + other, kind: 'video', mode: 'once' }))
    expect(player.matchesPlayer(other)).toBe(true)
    const m = await live.metrics()
    expect(m.youtube).toMatchObject({ searchCalls: 1, playCalls: 1, roomAsr: 1, speechEnd })
    expect(JSON.stringify(m)).not.toMatch(/abcd1234efg|private clue|明天見吧|不要計入|太晚了/)
    expect(live.aborted).toBe(false)
  })
  it('aborts a competing room media delegation', async () => {
    const { channel, live } = probe(true, false, true)
    const search = (owner: string) => ({ type: 'response.event', delegation_id: owner, event: {
      type: 'response.output_item.done', item: { type: 'function_call', name: 'search_youtube', call_id: owner, arguments: '{}' },
    } })
    channel.receive(search('original'))
    channel.receive(search('competing'))
    expect(live.aborted).toBe(true)
    expect((await live.metrics()).youtube).toMatchObject({ searchCalls: 2 })
  })
  it('records only the allowed Studio tool and question number', async () => {
    const { channel, live } = probe(false, 'active')
    live.stage = 'live_qa_studio_answer_3'
    channel.receive({ type: 'response.event', event: { type: 'response.output_item.done', item: {
      type: 'function_call', name: 'studio_answer', arguments: JSON.stringify({ question: 3, answer: 'private answer' }) } } })
    const m = await live.metrics()
    expect(m.studio).toMatchObject({ calls: [{ name: 'studio_answer', stage: 'live_qa_studio_answer_3', question: 3 }] })
    expect(JSON.stringify(m)).not.toContain('private answer')
    expect(live.aborted).toBe(false)
    vi.advanceTimersByTime(360_000)
    expect(live.aborted).toBe(true)
  })
  it('aborts the fully silent Studio journey if any tool is requested', () => {
    const { channel, live } = probe(false, 'silent')
    channel.receive({ type: 'response.event', event: { type: 'response.output_item.done', item: {
      type: 'function_call', name: 'studio_set_name', arguments: '{}' } } })
    expect(live.aborted).toBe(true)
  })
  it('enforces the duration cap without provider usage events', () => {
    const { live, first, peer } = probe()
    vi.advanceTimersByTime(88_000)
    expect(live.aborted).toBe(true)
    expect(first.close).toHaveBeenCalledOnce()
    expect(peer.close).toHaveBeenCalledOnce()
  })
})
