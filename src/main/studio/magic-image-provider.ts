import source from '../../../resources/config/magic-image.v1.json' with { type: 'json' }
import { createEnvironmentCredentialSource, type EnvironmentCredentialSource } from '../environment-credential-source'
import { classifyImageFailure, imageMimeType, type PortraitImageProvider, type PortraitImageResult } from './image-provider'
import type { StudioImageFailure } from '../../shared/portrait-studio'

export const MAGIC_IMAGE_CONFIG = Object.freeze(source)
const MAX_DATA_URL_LENGTH = 20 * 1024 * 1024
const MAX_RESPONSE_BYTES = 25 * 1024 * 1024
const MAX_ERROR_BYTES = 16 * 1024

async function readBounded(response: Response, limit: number): Promise<Buffer | null> {
  if (!response.body) return Buffer.alloc(0)
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.byteLength
      if (size > limit) {
        await reader.cancel()
        return null
      }
      chunks.push(part.value)
    }
  } finally { reader.releaseLock() }
  return Buffer.concat(chunks)
}

/** Main-owned photo editing for Magic Mirror through the public OpenAI Images API. */
export function createMagicImageProvider(deps: {
  credentials?: EnvironmentCredentialSource
  fetchImpl?: typeof fetch
  now?: () => number
} = {}): Pick<PortraitImageProvider, 'edit'> & { usable(): Promise<boolean> } {
  const credentials = deps.credentials ?? createEnvironmentCredentialSource()
  const now = deps.now ?? Date.now

  return {
    usable: async () => !!await credentials.get().catch(() => null),
    async edit({ prompt, image, mimeType, quality, picture, signal: callerSignal }) {
      const started = now()
      const failure = (code: StudioImageFailure, httpStatus?: number): PortraitImageResult => ({
        ok: false, code, elapsedMs: now() - started, ...(httpStatus === undefined ? {} : { httpStatus }),
      })
      const deadline = AbortSignal.timeout(source.timeoutMs)
      const signal = callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline
      const interruption = () => callerSignal?.aborted ? failure('studio_cancelled') : deadline.aborted ? failure('studio_image_timeout') : null
      let response: Response | undefined
      try {
        const cancelled = interruption()
        if (cancelled) return cancelled
        const prefix = `data:${mimeType};base64,`
        if (!prompt.trim() || prompt.length > 32000 || imageMimeType(image) !== mimeType
          || prefix.length + 4 * Math.ceil(image.length / 3) > MAX_DATA_URL_LENGTH) {
          return failure('studio_provider_contract')
        }
        const credential = await credentials.get().catch(() => null)
        const afterCredential = interruption()
        if (afterCredential) return afterCredential
        if (!credential) return failure('studio_auth_required')
        // GPT Image 2.6 uses high input fidelity without the legacy input_fidelity option.
        // The encoded photo goes directly to the edit endpoint without uploading a File object.
        // A paid edit may have reached the provider before a network failure. Let the visitor retry explicitly.
        response = await (deps.fetchImpl ?? fetch)('https://api.openai.com/v1/images/edits', {
          method: 'POST', signal, redirect: 'error',
          headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: source.modelId, prompt, images: [{ image_url: prefix + image.toString('base64') }],
            n: 1, quality, size: picture === 'sticker' ? source.stickerSize : source.size,
            background: picture === 'sticker' ? 'transparent' : 'opaque', output_format: 'png' }),
        })
        if (!response.ok) {
          const body = await readBounded(response, MAX_ERROR_BYTES)
          return interruption() ?? failure(classifyImageFailure(response.status, body?.toString('utf8') ?? ''), response.status)
        }
        const raw = await readBounded(response, MAX_RESPONSE_BYTES)
        const afterResponse = interruption()
        if (afterResponse) return afterResponse
        if (!raw) return failure('studio_provider_contract', response.status)
        const payload: unknown = JSON.parse(raw.toString('utf8'))
        const images = (payload as { data?: { b64_json?: unknown }[] } | null)?.data
        const encoded = Array.isArray(images) && images.length === 1 ? images[0]?.b64_json : undefined
        if (typeof encoded !== 'string' || !encoded) return failure('studio_provider_contract', response.status)
        const edited = Buffer.from(encoded, 'base64')
        if (imageMimeType(edited) !== 'image/png' || edited.toString('base64') !== encoded) {
          return failure('studio_provider_contract', response.status)
        }
        return { ok: true, image: edited, mimeType: 'image/png', elapsedMs: now() - started }
      } catch {
        return interruption() ?? (response ? failure('studio_provider_contract', response.status) : failure('studio_image_unavailable'))
      }
    },
  }
}
