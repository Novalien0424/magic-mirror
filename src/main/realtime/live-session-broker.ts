import { z } from 'zod'
import { LIVE_CONFIG } from '../../shared/live-config'
import type { LiveSessionOffer, LiveSessionAnswer } from '../../shared/bridge'
import type { RealtimeCredentialSource } from './client-secret-broker'

const MAX_SDP_LENGTH = 64 * 1024
const MAX_REQUEST_BYTES = 256 * 1024
const MAX_RESPONSE_BYTES = 128 * 1024

function audioOnlySdp(sdp: string): boolean {
  const media = sdp.split(/\r?\n/).filter(line => line.startsWith('m=')).map(line => line.split(' ', 1)[0])
  return sdp.startsWith('v=0') && media.includes('m=audio') && media.every(kind => kind === 'm=audio' || kind === 'm=application')
}

const offerSchema = z.strictObject({
  studio: z.literal(true).optional(),
  identity: z.strictObject({
    realtimeSessionId: z.string().min(1).max(128),
    sessionGeneration: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  }),
  sdp: z.string().min(1).max(MAX_SDP_LENGTH).refine(audioOnlySdp),
  instructions: z.string().min(1).max(64 * 1024),
  backendInstructions: z.string().min(1).max(64 * 1024),
  voice: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  tools: z.array(z.strictObject({
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    description: z.string().max(8192),
    parameters: z.record(z.string(), z.unknown()),
  })).max(64).refine(tools => new Set(tools.map(tool => tool.name)).size === tools.length),
})

export function parseLiveSessionOffer(value: unknown): LiveSessionOffer | undefined {
  try {
    if (Buffer.byteLength(JSON.stringify(value) ?? '') > MAX_REQUEST_BYTES) return
    const parsed = offerSchema.safeParse(value)
    if (parsed.success) return parsed.data
  } catch { /* Reject unserializable IPC payloads. */ }
}

async function readAnswer(response: Response): Promise<LiveSessionAnswer> {
  const reader = response.body?.getReader()
  if (!reader) return { ok: false, reason: 'live_session_invalid_answer' }
  try {
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel()
        return { ok: false, reason: 'live_session_invalid_answer' }
      }
      chunks.push(part.value)
    }
    const dto = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { session?: { id?: unknown }; transport?: { type?: unknown; sdp?: unknown } }
    const sdp = dto.transport?.sdp
    if (dto.transport?.type !== 'webrtc' || typeof dto.session?.id !== 'string' || !dto.session.id.trim()
      || typeof sdp !== 'string' || sdp.length > MAX_SDP_LENGTH || !audioOnlySdp(sdp)) {
      return { ok: false, reason: 'live_session_invalid_answer' }
    }
    return { ok: true, sdp }
  } catch {
    return { ok: false, reason: 'live_session_invalid_answer' }
  } finally { reader.releaseLock() }
}

/** Main alone authenticates the Live offer exchange, with the fixed model pins. */
export function createLiveSessionBroker(options: {
  qaSpeechEagerness?: 'low'
  credentialSource: RealtimeCredentialSource
  fetchImpl?: typeof fetch
  timeoutMs?: number
}) {
  return async (offer: LiveSessionOffer, signal: AbortSignal): Promise<LiveSessionAnswer> => {
    const deadline = AbortSignal.timeout(options.timeoutMs ?? 20_000)
    const combined = AbortSignal.any([signal, deadline])
    const failure = (reason: string): LiveSessionAnswer => ({ ok: false, reason:
      signal.aborted ? 'live_session_stale' : deadline.aborted ? 'live_session_timeout' : reason })
    let credential: string | null
    try { credential = await options.credentialSource.get() }
    catch { return failure('live_session_credential_unavailable') }
    if (combined.aborted) return failure('live_session_stale')
    if (!credential) return failure('live_session_credential_unavailable')
    try {
      const response = await (options.fetchImpl ?? fetch)('https://api.openai.com/v1/live/sessions', {
        method: 'POST',
        redirect: 'error',
        signal: combined,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` },
        body: JSON.stringify({
          session: {
            model: LIVE_CONFIG.model,
            store: false,
            instructions: offer.instructions,
            speech_eagerness: options.qaSpeechEagerness ?? LIVE_CONFIG.speechEagerness,
            audio: { output: { voice: offer.voice } },
            delegation: {
              type: 'responses',
              responses: {
                model: LIVE_CONFIG.backendModel,
                instructions: offer.backendInstructions,
                reasoning: { effort: LIVE_CONFIG.reasoningEffort },
                max_output_tokens: LIVE_CONFIG.maxOutputTokens,
                parallel_tool_calls: false,
                tools: offer.tools.map(tool => ({ ...tool, type: 'function', strict: false })),
              },
            },
          },
          transport: { type: 'webrtc', sdp: offer.sdp },
        }),
      })
      if (!response.ok) {
        await response.body?.cancel()
        return failure(response.status === 401 || response.status === 403 ? 'live_session_auth_failed'
          : response.status === 429 ? 'live_session_rate_limited' : response.status < 500 ? 'live_session_request_rejected'
            : 'live_session_service_unavailable')
      }
      const answer = await readAnswer(response)
      return combined.aborted ? failure('live_session_stale') : answer
    } catch { return failure('live_session_connection_failed') }
  }
}
