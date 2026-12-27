import { describe, expect, it, vi } from 'vitest'
import { createLiveSessionBroker, parseLiveSessionOffer } from '../../src/main/realtime/live-session-broker'
import { LIVE_CONFIG } from '../../src/shared/live-config'

const sdp = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const offer = { identity: { realtimeSessionId: 'synthetic-visit', sessionGeneration: 1 },
  sdp, voice: 'cedar', instructions: 'Synthetic persona', backendInstructions: 'Synthetic tools',
  tools: [{ name: 'play_media', description: 'Play media', parameters: { type: 'object', properties: {} } }] }
const credentialSource = { get: async () => 'synthetic-key' }

describe('Main-owned Live WebRTC broker', () => {
  it('rejects video, extra fields, duplicate tools, and oversized prompts', () => {
    expect(parseLiveSessionOffer(offer)).toEqual(offer)
    expect(parseLiveSessionOffer({ ...offer, studio: true })).toEqual({ ...offer, studio: true })
    expect(parseLiveSessionOffer({ ...offer, studio: false })).toBeUndefined()
    expect(parseLiveSessionOffer({ ...offer, studio: 'studio' })).toBeUndefined()
    expect(parseLiveSessionOffer({ ...offer, sdp: sdp + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' })).toBeUndefined()
    expect(parseLiveSessionOffer({ ...offer, model: 'unapproved' })).toBeUndefined()
    expect(parseLiveSessionOffer({ ...offer, tools: [offer.tools[0], offer.tools[0]] })).toBeUndefined()
    expect(parseLiveSessionOffer({ ...offer, instructions: 'x'.repeat(70000) })).toBeUndefined()
  })

  it.each([undefined, 'low'] as const)('uses the configured audio session with QA override %s and only returns SDP', async qaSpeechEagerness => {
    const fetchImpl = vi.fn(async (_url, _init) => Response.json({ session: { id: 'opaque-id' },
      transport: { type: 'webrtc', sdp } }, { status: 201 }))
    const open = createLiveSessionBroker({ credentialSource, fetchImpl, qaSpeechEagerness })
    const answer = await open(offer, new AbortController().signal)
    expect(answer).toEqual({ ok: true, sdp })
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/live/sessions')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer synthetic-key' } })
    expect(JSON.parse(init.body)).toEqual({ transport: { type: 'webrtc', sdp },
      session: { model: LIVE_CONFIG.model, store: false, instructions: offer.instructions,
        speech_eagerness: qaSpeechEagerness ?? LIVE_CONFIG.speechEagerness, audio: { output: { voice: offer.voice } },
        delegation: { type: 'responses', responses: { model: LIVE_CONFIG.backendModel, instructions: offer.backendInstructions,
          reasoning: { effort: LIVE_CONFIG.reasoningEffort }, max_output_tokens: LIVE_CONFIG.maxOutputTokens,
          parallel_tool_calls: false, tools: [{ ...offer.tools[0], type: 'function', strict: false }] } } } })
  })

  it('rejects stale visits, provider response content and error details', async () => {
    const controller = new AbortController()
    controller.abort()
    const fetchImpl = vi.fn()
    expect(await createLiveSessionBroker({ credentialSource, fetchImpl })(offer, controller.signal))
      .toEqual({ ok: false, reason: 'live_session_stale' })
    expect(fetchImpl).not.toHaveBeenCalled()
    fetchImpl.mockResolvedValueOnce(new Response('sensitive error', { status: 429 }))
      .mockResolvedValueOnce(Response.json({ session: { id: 'opaque-id' }, transport: { type: 'webrtc', sdp: 'video-only' } }))
    const open = createLiveSessionBroker({ credentialSource, fetchImpl })
    const signal = new AbortController().signal
    expect(await open(offer, signal)).toEqual({ ok: false, reason: 'live_session_rate_limited' })
    expect(await open(offer, signal)).toEqual({ ok: false, reason: 'live_session_invalid_answer' })
  })
})
