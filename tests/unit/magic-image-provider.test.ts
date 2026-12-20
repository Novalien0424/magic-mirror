import { describe, expect, it, vi } from 'vitest'
import { createMagicImageProvider, MAGIC_IMAGE_CONFIG } from '../../src/main/studio/magic-image-provider'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const credentials = { get: async () => 'test-key' }
const request = { prompt: 'The visitor as an astronaut', image: PNG, mimeType: 'image/png', quality: 'medium', picture: 'portrait' } as const
const success = () => new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))

describe('Magic Mirror public Images API provider', () => {
  it('edits the supplied photo through the configured model with the API credential', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => success())
    const provider = createMagicImageProvider({ credentials, fetchImpl })
    expect(await provider.usable()).toBe(true)
    expect(await provider.edit(request)).toMatchObject({ ok: true, image: PNG, mimeType: 'image/png' })
    expect(fetchImpl).toHaveBeenCalledOnce()
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(url).toBe('https://api.openai.com/v1/images/edits')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' } })
    expect(JSON.parse(init!.body as string)).toEqual({
      model: MAGIC_IMAGE_CONFIG.modelId, prompt: request.prompt,
      images: [{ image_url: `data:image/png;base64,${PNG.toString('base64')}` }],
      n: 1, quality: 'medium', size: '1024x1536', background: 'opaque', output_format: 'png',
    })
  })

  it('rejects missing credentials or mismatched input images without submitting a photo', async () => {
    const fetchImpl = vi.fn(async () => success())
    const provider = createMagicImageProvider({ credentials: { get: async () => null }, fetchImpl })
    expect(await provider.usable()).toBe(false)
    expect(await provider.edit(request)).toMatchObject({ ok: false, code: 'studio_auth_required' })
    expect(await createMagicImageProvider({ credentials, fetchImpl }).edit({ ...request, mimeType: 'image/jpeg' }))
      .toMatchObject({ ok: false, code: 'studio_provider_contract' })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('returns metadata-only failures and does not repeat a possibly billed request', async () => {
    const fetchImpl = vi.fn(async () => new Response('private provider message', { status: 503 }))
    const result = await createMagicImageProvider({ credentials, fetchImpl }).edit(request)
    expect(result).toMatchObject({ ok: false, code: 'studio_image_unavailable', httpStatus: 503 })
    expect(JSON.stringify(result)).not.toContain('private provider message')
    expect(fetchImpl).toHaveBeenCalledOnce()
    const refused = await createMagicImageProvider({ credentials, fetchImpl: async () => new Response('moderation_blocked', { status: 400 }) }).edit(request)
    expect(refused).toMatchObject({ ok: false, code: 'studio_image_refused', httpStatus: 400 })
  })

  it('rejects malformed responses and limits response buffering', async () => {
    for (const content of ['not-json', '{"data":[]}', JSON.stringify({ data: [{ b64_json: PNG.toString('base64') + '!' }] })]) {
      expect(await createMagicImageProvider({ credentials, fetchImpl: async () => new Response(content) }).edit(request))
        .toMatchObject({ ok: false, code: 'studio_provider_contract' })
    }
    const cancel = vi.fn()
    const body = new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(25 * 1024 * 1024 + 1)) }, cancel,
    })
    expect(await createMagicImageProvider({ credentials, fetchImpl: async () => new Response(body) }).edit(request))
      .toMatchObject({ ok: false, code: 'studio_provider_contract' })
    expect(cancel).toHaveBeenCalledOnce()
  })

  it('propagates caller cancellation and the provider deadline', async () => {
    const caller = new AbortController()
    const deadline = new AbortController()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
    const hanging = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      if (init?.signal?.aborted) throw new Error('aborted')
      return await new Promise<Response>((_resolve, reject) => init!.signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))
    })
    const provider = createMagicImageProvider({ credentials, fetchImpl: hanging })
    try {
      const cancelled = provider.edit({ ...request, signal: caller.signal })
      await vi.waitFor(() => expect(hanging).toHaveBeenCalledOnce())
      caller.abort()
      expect(await cancelled).toMatchObject({ ok: false, code: 'studio_cancelled' })
      const timedOut = provider.edit(request)
      await vi.waitFor(() => expect(hanging).toHaveBeenCalledTimes(2))
      deadline.abort()
      expect(await timedOut).toMatchObject({ ok: false, code: 'studio_image_timeout' })
    } finally { timeout.mockRestore() }
  })
})
