import type { RealtimeSessionHandle } from './realtime-session-adapter'

export type RealtimeRuntimeStartStage =
  | 'media_stream'
  | 'audio_output'
  | 'session_create'
  | 'mic_owner_create'
  | 'mic_acquire'
  | 'playback_transport'
  | 'cleanup_factory'
  | 'connect'

export const START_FAILURE_REASON_BY_STAGE: Readonly<
  Record<RealtimeRuntimeStartStage, string>
> = Object.freeze({
  media_stream: 'start_media_stream_failed',
  audio_output: 'start_audio_output_failed',
  session_create: 'start_session_create_failed',
  mic_owner_create: 'start_mic_owner_create_failed',
  mic_acquire: 'start_mic_acquire_failed',
  playback_transport: 'start_playback_transport_failed',
  cleanup_factory: 'start_cleanup_factory_failed',
  connect: 'start_connect_failed',
})

const START_CONNECT_FAILURE_TOKENS = Object.freeze([
  'start_connect_credential_missing',
  'start_connect_ephemeral_key_required',
  'start_connect_setup_closed',
  'start_connect_sdp_offer_failed',
  'start_connect_sdp_answer_failed',
  'start_connect_bad_request',
  'start_connect_auth_failed',
  'start_connect_permission_failed',
  'start_connect_not_found',
  'start_connect_rate_limited',
  'start_connect_service_unavailable',
  'start_connect_network_failed',
  'start_connect_transport_failed',
] as const)

export function readValidatedConnectFailureToken(
  session: RealtimeSessionHandle,
): string | undefined {
  try {
    const getToken = session.getLastConnectFailureToken
    if (typeof getToken !== 'function') return undefined
    const token = getToken()
    return typeof token === 'string' &&
      (START_CONNECT_FAILURE_TOKENS as readonly string[]).includes(token)
      ? token
      : undefined
  } catch {
    return undefined
  }
}

const ACQUIRE_TIMEOUT_MS = 8_000
const CAPTURE_RELEASE_GRACE_MS = 2_000
// Live session close can take up to five seconds to confirm.
const STARTUP_RELEASE_GRACE_MS = 7_000

export class InitialMicrophoneTimeout extends Error {}

export async function waitForStartupRelease(
  operation: Promise<boolean>,
  timeoutMs = STARTUP_RELEASE_GRACE_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), timeoutMs) })
  try { return await Promise.race([operation, deadline]) }
  finally { clearTimeout(timer) }
}

export async function connectUntilAborted(connect: () => Promise<void>, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  let cancel: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
  })
  try { await Promise.race([connect(), aborted]) }
  finally { if (cancel) signal.removeEventListener('abort', cancel) }
}

/**
 * getUserMedia cannot be aborted after dispatch. Keep ownership until a late
 * request rejects or every track it returns has actually stopped.
 */
export function createInitialMicrophone(
  acquire: (signal: AbortSignal) => MediaStream | PromiseLike<MediaStream>,
  release: (stream: MediaStream) => Promise<boolean>,
) {
  let releasing: Promise<boolean> | undefined

  return {
    async acquire(startSignal: AbortSignal): Promise<MediaStream> {
      const captureAbort = new AbortController()
      const signal = AbortSignal.any([startSignal, captureAbort.signal])
      const request = Promise.resolve().then(() => acquire(signal))
      let timer: ReturnType<typeof setTimeout> | undefined
      let cancel: (() => void) | undefined
      const deadline = new Promise<null>(resolve => {
        cancel = () => resolve(null)
        timer = setTimeout(cancel, ACQUIRE_TIMEOUT_MS)
        if (signal.aborted) cancel()
        else signal.addEventListener('abort', cancel, { once: true })
      })
      try {
        const stream = await Promise.race([request, deadline])
        if (stream !== null) return stream

        const cleanup = request.then(release, () => true).catch(() => false)
        releasing = cleanup
        void cleanup.then(released => { if (released) releasing = undefined })
        startSignal.throwIfAborted()
        captureAbort.abort()
        throw new InitialMicrophoneTimeout()
      } finally {
        clearTimeout(timer)
        if (cancel) signal.removeEventListener('abort', cancel)
      }
    },

    get pending(): boolean { return releasing !== undefined },

    waitForRelease: (): Promise<boolean> => releasing
      ? waitForStartupRelease(releasing, CAPTURE_RELEASE_GRACE_MS)
      : Promise.resolve(true),
  }
}
