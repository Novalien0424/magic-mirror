import { afterEach, describe, expect, it, vi } from 'vitest'
vi.mock('electron', () => ({ app: {} }))
vi.mock('../../src/main/raven-conversation-qa', () => ({ synthesize: vi.fn() }))
import { liveVoiceProbe } from '../../src/main/live-voice-qa'
import { LIVE_CONFIG } from '../../src/shared/live-config'

function probe() {
  vi.useFakeTimers()
  const q = { connections: [] as Peer[], tracks: [{ stop: vi.fn() }], usage: [], errors: [], asr: 0,
    state: () => ({ released: true, connections: 2, stops: 1 }) }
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
  new Function('window', 'q', liveVoiceProbe())(browser, q)
  const live = (q as typeof q & { live: { stage: string; metrics(): Promise<Record<string, unknown>>; aborted: boolean } }).live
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
  it('enforces the duration cap without provider usage events', () => {
    const { live, first, peer } = probe()
    vi.advanceTimersByTime(88_000)
    expect(live.aborted).toBe(true)
    expect(first.close).toHaveBeenCalledOnce()
    expect(peer.close).toHaveBeenCalledOnce()
  })
})
