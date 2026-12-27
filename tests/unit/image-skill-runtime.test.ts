import { SAMPLE_STUDIO_CONCEPT } from '../../src/shared/studio-concept'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createImageSkillRuntime, type SkillImage } from '../../src/main/studio/image-skill-runtime'
import { parseImageSkillEvent, parseImageSkillReply, parseImageSkillRequest, parseImageSkillView, type ImageSkillEvent, type ImageSkillView } from '../../src/shared/image-skill'
import type { PortraitImageProvider, PortraitImageResult } from '../../src/main/studio/image-provider'
import { createStudioRuntime } from '../../src/main/studio/studio-runtime'
import { defaultExperience } from '../../src/shared/portrait-studio'

const ID = { realtimeSessionId: 'visit-a', sessionGeneration: 1 }
const ok = (): PortraitImageResult => ({ ok: true, image: Buffer.from('synthetic-png'), mimeType: 'image/png', elapsedMs: 1 })
function harness(enabled = true, magic = false, useSelectedStill = false) {
  const views: (ImageSkillView | null)[] = [], events: ImageSkillEvent[] = [], reports: string[] = []
  let current: typeof ID | null = ID
  const provider = { generate: vi.fn<PortraitImageProvider['generate']>(async () => ok()), edit: vi.fn<PortraitImageProvider['edit']>(async () => ok()) }
  const capture = vi.fn(async () => ({ bytes: Buffer.from('synthetic-photo'), mimeType: 'image/jpeg' as const }))
  const selectedStill = vi.fn<(identity: typeof ID, isCurrent: () => boolean) => Promise<SkillImage | null>>(async () => ({
    bytes: Buffer.from('selected-still'), mimeType: 'image/jpeg',
  }))
  const studioUsePhoto = vi.fn<(identity: typeof ID, photo: SkillImage) => boolean>(() => true), studioActive = vi.fn(() => false), studioCanUsePhoto = vi.fn(() => true)
  const activity = vi.fn(), quality = vi.fn(async () => 'medium' as const), usable = vi.fn(async () => true)
  const api = { usable: vi.fn(async () => true), edit: vi.fn<PortraitImageProvider['edit']>(async () => ok()) }
  const runtime = createImageSkillRuntime({ magic: { active: () => magic, provider: api, ...(useSelectedStill ? { capture: selectedStill } : {}) }, provider, usable, quality, enabled: () => enabled, current: () => current, capture,
    studioActive, studioCanUsePhoto, studioUsePhoto, dispatch: view => views.push(view), event: event => events.push(event), report: reason => reports.push(reason), activity })
  return { runtime, api, provider, capture, selectedStill, studioUsePhoto, studioActive, studioCanUsePhoto, activity, quality, usable, views, events, reports,
    request: (source: 'description' | 'photo' = 'description') => runtime.handle({ action: 'generate', prompt: 'A wizard in a forest', picture: 'portrait', source, language: 'en' }, ID),
    viewCamera: () => runtime.handle({ action: 'camera_view', language: 'en' }, ID),
    studioPhoto: () => runtime.handle({ action: 'studio_photo', language: 'en' }, ID),
    end() { current = null; runtime.syncIdentity(null) } }
}
afterEach(() => vi.useRealTimers())
describe('shared image skill ownership and direct capture', () => {
  it.each(['FAIREST', 'an astronaut'])('paints directly from the selected still for a Magic Mirror wish (%s)', async prompt => {
    const h = harness(true, true, true)
    let generated!: (result: PortraitImageResult) => void
    h.api.edit.mockImplementationOnce(() => new Promise(resolve => { generated = resolve }))
    expect(await h.request('description')).toEqual({ status: 'rejected', code: 'image_magic_photo_required' })
    expect(await h.runtime.handle({ action: 'generate', prompt, picture: 'portrait', source: 'photo', language: 'en' }, ID))
      .toEqual({ status: 'accepted', code: 'image_started' })
    await vi.waitFor(() => expect(h.api.edit).toHaveBeenCalledOnce())
    expect(h.views).toMatchObject([{ phase: 'painting', magic: true }])
    expect(h.events).toEqual([])
    expect(h.selectedStill).toHaveBeenCalledExactlyOnceWith(ID, expect.any(Function))
    expect(h.capture).not.toHaveBeenCalled()
    const call = h.api.edit.mock.calls[0]![0]
    expect(call.image).toEqual(Buffer.from('selected-still'))
    expect(call.prompt).toContain('Preserve their actual face')
    expect(call.prompt).toContain(prompt === 'FAIREST' ? 'golden light' : '"an astronaut"')
    generated(ok())
    await vi.waitFor(() => expect(h.events).toMatchObject([{ event: 'ready' }]))
    expect(h.views).toMatchObject([{ phase: 'painting', magic: true }, { phase: 'ready', magic: true, imageUrl: expect.any(String) }])
    expect(await h.runtime.handle({ action: 'edit', prompt: 'change the lighting', language: 'en' }, ID))
      .toEqual({ status: 'accepted', code: 'image_revising' })
    expect(h.api.edit.mock.calls[1]![0].image).toEqual(Buffer.from('synthetic-png'))
    expect(h.selectedStill).toHaveBeenCalledOnce()
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.provider.edit).not.toHaveBeenCalled()
    expect(h.provider.generate).not.toHaveBeenCalled()
    expect(h.usable).not.toHaveBeenCalled()
    h.end()
  })
  it('captures a still immediately when configured without a Magic Mirror selector', async () => {
    const h = harness(true, true)
    expect(await h.request('photo')).toEqual({ status: 'accepted', code: 'image_started' })
    expect(h.capture).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(h.api.edit).toHaveBeenCalledWith(expect.objectContaining({ image: Buffer.from('synthetic-photo') })))
    h.end()
  })
  it('keeps the avatar visible when the selector has no clear photo', async () => {
    const h = harness(true, true, true)
    h.selectedStill.mockResolvedValueOnce(null)
    expect(await h.request('photo')).toEqual({ status: 'accepted', code: 'image_started' })
    await vi.waitFor(() => expect(h.events).toMatchObject([{ event: 'line' }]))
    expect(h.views).toEqual([null])
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.api.edit).not.toHaveBeenCalled()
    expect(h.reports).toContain('image_camera_unavailable')
    h.end()
  })
  it('clears the Magic Mirror painting effect if generation fails', async () => {
    const h = harness(true, true, true)
    h.api.edit.mockResolvedValueOnce({ ok: false, code: 'studio_image_unavailable', elapsedMs: 1 })
    await h.request('photo')
    await vi.waitFor(() => expect(h.events).toMatchObject([{ event: 'line' }]))
    expect(h.views).toMatchObject([{ phase: 'painting', magic: true }, null])
    h.end()
  })
  it('does not obtain a still without access to the image service', async () => {
    const h = harness(true, true, true)
    h.api.usable.mockResolvedValue(false)
    expect(await h.request('photo')).toMatchObject({ code: 'image_auth_required' })
    expect(h.events).toMatchObject([{ event: 'line' }])
    expect(h.selectedStill).not.toHaveBeenCalled()
    expect(h.capture).not.toHaveBeenCalled()
    expect(h.usable).not.toHaveBeenCalled()
  })
  it.each(['capture', 'generation'] as const)('cancels a Magic Mirror wish during %s', async phase => {
    const h = harness(true, true, true)
    let captured: ((photo: SkillImage) => void) | undefined
    let generated: ((v: PortraitImageResult) => void) | undefined
    if (phase === 'capture') h.selectedStill.mockImplementationOnce(() => new Promise(resolve => { captured = resolve }))
    else h.api.edit.mockImplementationOnce(() => new Promise(resolve => { generated = resolve }))
    await h.request('photo')
    if (phase === 'capture') expect(captured).toBeDefined()
    else await vi.waitFor(() => expect(generated).toBeDefined())
    h.end()
    captured?.({ bytes: Buffer.from('late'), mimeType: 'image/jpeg' }); generated?.(ok())
    await vi.waitFor(() => expect(h.reports).toContain(phase === 'capture' ? 'image_capture_stale' : 'image_result_stale'))
    expect(h.views.at(-1)).toBeNull()
    expect(h.events.some(e => e.event === 'ready')).toBe(false)
    if (phase === 'capture') expect(h.api.edit).not.toHaveBeenCalled()
    else expect(h.api.edit.mock.calls[0]![0].signal?.aborted).toBe(true)
  })
  it('denies image effects when disabled and still allows an ordinary camera question', async () => {
    const h = harness(false)
    for (const source of ['description', 'photo'] as const) expect(await h.request(source)).toMatchObject({ code: 'image_skill_disabled' })
    expect(await h.runtime.handle({ action: 'edit', prompt: 'a sky', language: 'en' }, ID)).toMatchObject({ code: 'image_skill_disabled' })
    expect(await h.studioPhoto()).toMatchObject({ code: 'image_skill_disabled' })
    expect(h.provider.generate).not.toHaveBeenCalled(); expect(h.provider.edit).not.toHaveBeenCalled()
    expect(h.capture).not.toHaveBeenCalled(); expect(h.usable).not.toHaveBeenCalled()
    expect(await h.viewCamera()).toMatchObject({ code: 'image_camera_requested', runId: expect.any(String) })
    expect(await h.runtime.handle({ action: 'dismiss' }, ID)).toMatchObject({ code: 'image_dismissed' })
  })
  it('reserves one immediate camera capture and rejects stale, expired and consumed IDs', async () => {
    vi.useFakeTimers(); const h = harness()
    const request = async () => {
      const response = await h.viewCamera()
      expect(response).toMatchObject({ status: 'accepted', code: 'image_camera_requested', runId: expect.any(String) })
      expect(h.views).toEqual([])
      expect(h.events).toEqual([])
      expect(h.quality).not.toHaveBeenCalled()
      expect(h.capture).not.toHaveBeenCalled()
      return response.runId!
    }
    const replacedId = await request()
    const id = await request()
    expect(h.runtime.consumeCameraPermit(ID, replacedId)).toBeNull()
    expect(h.runtime.consumeCameraPermit({ ...ID, sessionGeneration: 2 }, id)).toBeNull()
    const claim = h.runtime.consumeCameraPermit(ID, id)
    expect(claim?.live()).toBe(true)
    expect(h.runtime.consumeCameraPermit(ID, id)).toBeNull()
    expect(await h.viewCamera()).toMatchObject({ code: 'image_busy' })
    expect(await h.request('photo')).toMatchObject({ code: 'image_busy' })
    expect(claim!.finish()).toBe(true)
    expect(claim!.live()).toBe(false)
    expect(claim!.finish()).toBe(false)
    expect(h.runtime.consumeCameraPermit(ID, id)).toBeNull()
    const expiredId = await request()
    await vi.advanceTimersByTimeAsync(15001)
    expect(h.runtime.consumeCameraPermit(ID, expiredId)).toBeNull()
    const unusedId = await request()
    h.runtime.close('scene_changed')
    expect(h.runtime.consumeCameraPermit(ID, unusedId)).toBeNull()
    const late = h.runtime.consumeCameraPermit(ID, await request())!
    h.runtime.close('image_mode_changed')
    expect(late.live()).toBe(false)
    expect(late.finish()).toBe(false)
    const stale = h.runtime.consumeCameraPermit(ID, await request())!
    h.end()
    expect(stale.finish()).toBe(false)
  })
  it('keeps displayed artwork intact during an ordinary camera view', async () => {
    const h = harness()
    await h.request()
    await vi.waitFor(() => expect(h.views.at(-1)?.phase).toBe('ready'))
    const view = h.views.at(-1)!, count = h.views.length
    const { runId } = await h.viewCamera()
    expect(h.runtime.consumeCameraPermit(ID, runId!)?.finish()).toBe(true)
    expect(h.views).toHaveLength(count)
    expect(h.runtime.image(view.imageUrl!.split('/').at(-1)!)).toBeDefined()
    expect(h.events.map(event => event.event)).toEqual(['ready'])
  })
  it('revokes an unused camera view when a requested photo starts', async () => {
    const h = harness(), { runId } = await h.viewCamera()
    expect(await h.request('photo')).toMatchObject({ code: 'image_started' })
    expect(h.runtime.consumeCameraPermit(ID, runId!)).toBeNull()
    expect(h.capture).toHaveBeenCalledOnce()
  })
  it('uses the Studio provider for text generation, edits its bytes, and releases the previous image URL', async () => {
    const h = harness(); await h.request(); await vi.waitFor(() => expect(h.views.at(-1)?.phase).toBe('ready'))
    const oldId = h.views.at(-1)!.imageUrl!.split('/').at(-1)!
    expect(h.runtime.image(oldId)).toBeDefined(); expect(h.capture).not.toHaveBeenCalled()
    await h.runtime.handle({ action: 'edit', prompt: 'Purple sky', language: 'en' }, ID)
    await vi.waitFor(() => expect(h.provider.edit).toHaveBeenCalledOnce())
    expect(h.provider.edit.mock.calls[0]![0]).toMatchObject({ image: Buffer.from('synthetic-png') })
    await vi.waitFor(() => expect(h.runtime.image(oldId)).toBeUndefined())
    h.runtime.close('image_dismissed'); expect(h.views.at(-1)).toBeNull()
  })
  it('starts a requested photo immediately and rejects competing captures', async () => {
    const h = harness()
    let captured!: (v: Awaited<ReturnType<typeof h.capture>>) => void
    h.capture.mockImplementationOnce(() => new Promise(resolve => { captured = resolve }))
    expect(await h.request('photo')).toMatchObject({ status: 'accepted', code: 'image_started' })
    expect(h.capture).toHaveBeenCalledOnce()
    expect(h.views).toEqual([])
    expect(h.events).toEqual([])
    expect(await h.request('photo')).toMatchObject({ code: 'image_busy' })
    expect(await h.viewCamera()).toMatchObject({ code: 'image_busy' })
    captured({ bytes: Buffer.from('synthetic-photo'), mimeType: 'image/jpeg' })
    await vi.waitFor(() => expect(h.views.at(-1)?.phase).toBe('ready'))
    expect(h.capture).toHaveBeenCalledOnce(); expect(h.provider.generate).not.toHaveBeenCalled()
    expect(h.provider.edit).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      image: Buffer.from('synthetic-photo'), signal: expect.any(AbortSignal),
    }))
  })
  it.each(['capture', 'generation'] as const)('cancels at %s and ignores late completions', async phase => {
    const h = harness()
    let captured: ((v: Awaited<ReturnType<typeof h.capture>>) => void) | undefined
    let generated: ((v: PortraitImageResult) => void) | undefined
    if (phase === 'capture') h.capture.mockImplementation(() => new Promise(resolve => { captured = resolve }))
    if (phase === 'generation') h.provider.edit.mockImplementation(() => new Promise(resolve => { generated = resolve }))
    await h.request('photo')
    await vi.waitFor(() => expect(captured ?? generated).toBeTypeOf('function'))
    h.end(); captured?.({ bytes: Buffer.from('photo'), mimeType: 'image/jpeg' }); generated?.(ok())
    await vi.waitFor(() => expect(h.reports).toContain(phase === 'capture' ? 'image_capture_stale' : 'image_result_stale'))
    expect(h.views.at(-1)).toBeNull(); expect(h.events.some(e => e.event === 'ready')).toBe(false)
    expect(h.activity.mock.calls.filter(c => c[0] === 'started')).toHaveLength(1)
    expect(h.activity.mock.calls.filter(c => c[0] === 'finished')).toHaveLength(1)
  })
  it('cancels asynchronous startup without reviving it, and rejects duplicate jobs', async () => {
    const h = harness(); let resolve!: (q: 'medium') => void
    h.quality.mockImplementation(() => new Promise(r => { resolve = r }))
    const first = h.request(); expect(await h.request()).toMatchObject({ code: 'image_busy' })
    h.runtime.close('image_dismissed'); resolve('medium')
    expect(await first).toMatchObject({ code: 'image_start_stale' }); expect(h.provider.generate).not.toHaveBeenCalled()
  })
  it('reserves the Studio step during capture and discards the photo after exit', async () => {
    const h = harness()
    let captured!: (v: Awaited<ReturnType<typeof h.capture>>) => void
    h.capture.mockImplementationOnce(() => new Promise(resolve => { captured = resolve }))
    const result = h.studioPhoto()
    expect(h.runtime.photoPending()).toBe(true)
    expect(await h.studioPhoto()).toMatchObject({ code: 'image_busy' })
    expect(h.capture).toHaveBeenCalledOnce()
    expect(h.quality).not.toHaveBeenCalled()
    h.runtime.close('image_studio_changed')
    captured({ bytes: Buffer.from('late'), mimeType: 'image/jpeg' })
    await vi.waitFor(() => expect(h.reports).toContain('image_capture_stale'))
    expect(h.runtime.photoPending()).toBe(false)
    expect(h.studioUsePhoto).not.toHaveBeenCalled()
    expect(await result).toMatchObject({ status: 'ignored', code: 'image_studio_photo_ended' })
    expect(h.events).toEqual([{ event: 'closed', id: expect.any(String) }])
  })
  it('keeps the successful picture after a provider edit failure', async () => {
    const h = harness(); await h.request(); await vi.waitFor(() => expect(h.views.at(-1)?.phase).toBe('ready'))
    const url = h.views.at(-1)!.imageUrl
    h.provider.edit.mockResolvedValue({ ok: false, code: 'studio_image_unavailable', elapsedMs: 1 })
    await h.runtime.handle({ action: 'edit', prompt: 'Purple sky', language: 'en' }, ID)
    await vi.waitFor(() => expect(h.reports).toContain('image_image_unavailable'))
    expect(h.views.at(-1)).toMatchObject({ phase: 'ready', imageUrl: url })
  })
  it('attaches a requested Studio photo silently without launching another image', async () => {
    const h = harness(); h.studioActive.mockReturnValue(true)
    const response = await h.studioPhoto()
    expect(response).toMatchObject({ status: 'accepted', code: 'image_photo_attached', runId: expect.any(String) })
    expect(parseImageSkillReply(response)).toEqual(response)
    expect(h.studioUsePhoto).toHaveBeenCalledOnce(); expect(h.provider.edit).not.toHaveBeenCalled()
    expect(h.quality).not.toHaveBeenCalled()
    expect(h.views).toEqual([null])
    expect(h.events).toEqual([{ event: 'closed', id: response.runId, outcome: 'photo_attached' }])
    expect(parseImageSkillEvent(h.events[0])).toEqual(h.events[0])
  })
  it('Studio preserves its normal question/reveal/change flow when a photo is attached', async () => {
    const h = harness(); const commands: unknown[] = []
    const runtime = createStudioRuntime({ concepts: { select: async () => ({ ok: true, concept: SAMPLE_STUDIO_CONCEPT, elapsedMs: 0 }) }, provider: () => h.provider, dispatch: command => { commands.push(command); return true }, activity: vi.fn(), report: vi.fn() })
    const experience = defaultExperience(); experience.studio.askName = false; experience.studio.questions = [experience.studio.questions[0]!]
    runtime.start(ID, experience, 'visitor')
    expect(runtime.usePhoto(ID, { bytes: Buffer.from('guest-photo'), mimeType: 'image/jpeg' })).toBe(true)
    runtime.handle({ action: 'answer', question: 1, answer: 'a wizard', language: 'en' }, ID)
    const paint = () => {
      const event = commands.findLast(c => (c as { type: string; event?: { event: string } }).event?.event === 'step') as { event: { step: { id: string } } }
      runtime.handle({ action: 'paint', stepId: event.event.step.id }, ID)
    }
    paint()
    await vi.waitFor(() => expect(runtime.phase()).toBe('reveal'))
    expect(h.provider.generate).not.toHaveBeenCalled(); expect(h.provider.edit).toHaveBeenCalledWith(expect.objectContaining({ image: Buffer.from('guest-photo') }))
    runtime.handle({ action: 'revise', change: 'purple sky' }, ID)
    paint()
    await vi.waitFor(() => expect(h.provider.edit).toHaveBeenCalledTimes(2))
    expect(h.provider.edit.mock.calls[1]![0]).toMatchObject({ image: Buffer.from('synthetic-png') })
    runtime.close('studio_exited')
  })
  it('captures again for a Studio retake and paints with the replacement reference', async () => {
    vi.useFakeTimers()
    const h = harness(), commands: unknown[] = []
    const studio = createStudioRuntime({ concepts: { select: async () => ({ ok: true, concept: SAMPLE_STUDIO_CONCEPT, elapsedMs: 0 }) }, provider: () => h.provider, dispatch: command => { commands.push(command); return true }, activity: vi.fn(), report: vi.fn() })
    const experience = defaultExperience(); experience.studio.askName = false; experience.studio.questions = [experience.studio.questions[0]!]
    studio.start(ID, experience, 'visitor')
    h.studioActive.mockReturnValue(true)
    h.studioUsePhoto.mockImplementation((_identity, photo) => studio.usePhoto(ID, photo))
    h.capture.mockResolvedValueOnce({ bytes: Buffer.from('original'), mimeType: 'image/jpeg' })
    const first = await h.studioPhoto()
    h.capture.mockResolvedValueOnce({ bytes: Buffer.from('retake'), mimeType: 'image/jpeg' })
    const second = await h.studioPhoto()
    expect(first.code).toBe('image_photo_attached')
    expect(second.code).toBe('image_photo_attached')
    expect(first.runId).not.toBe(second.runId)
    expect(h.capture).toHaveBeenCalledTimes(2)
    expect(studio.phase()).toBe('question')
    studio.handle({ action: 'answer', question: 1, answer: 'a forest', language: 'en' }, ID)
    const event = commands.findLast(c => (c as { event?: { event: string } }).event?.event === 'step') as { event: { step: { id: string } } }
    studio.handle({ action: 'paint', stepId: event.event.step.id }, ID)
    await vi.advanceTimersByTimeAsync(0)
    expect(h.provider.edit).toHaveBeenCalledOnce()
    expect(h.provider.edit.mock.calls[0]![0].image).toEqual(Buffer.from('retake'))
    expect(studio.usePhoto(ID, { bytes: Buffer.from('late'), mimeType: 'image/jpeg' })).toBe(false)
    studio.close('test_completed'); h.end()
  })
  it('rejects malformed commands, URLs and event payloads', () => {
    expect(parseImageSkillRequest({ action: 'generate', prompt: 'x', source: 'photo', picture: 'portrait', language: 'en', confirmed: true })).toBeNull()
    expect(parseImageSkillView({ id: 'a', phase: 'ready', language: 'en', target: 'conversation', picture: 'portrait', imageUrl: 'https://example.com/private' })).toBeNull()
    expect(parseImageSkillRequest({ action: 'photo_reply', ticket: 't', text: 'yes', itemId: 'turn' })).toBeNull()
    expect(parseImageSkillEvent({ event: 'consent', id: 'a', ticket: 't', line: 'Question?' })).toBeNull()
    expect(parseImageSkillReply({ status: 'accepted', code: 'image_camera_requested' })).toBeNull()
    expect(parseImageSkillReply({ status: 'accepted', code: 'image_camera_requested', runId: '../private' })).toBeNull()
  })
})
