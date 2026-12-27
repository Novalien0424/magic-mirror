import { nativeImage } from 'electron'
import { IMAGE_SKILL_CHANNEL, parseImageSkillRequest, type ImageSkillReply } from '../../shared/image-skill'
import { isCameraSnapshotDimensions, type CameraSnapshot } from '../../shared/camera-tracking'
import { magicPortraitPicker, faceQuality } from '../camera/magic-portrait'
import { selectPhotoFace, selectPhotoSubject } from '../camera/photo-subject'
import type { AvatarControlCommand } from '../../shared/bridge'
import type { StudioQuality } from '../../shared/portrait-studio'
import type { StudioIpc } from './studio-ipc'
import type { AvatarImageService } from '../avatar/image-service'
import type { StudioIdentity } from './studio-runtime'
import { createMagicImageProvider } from './magic-image-provider'
import { createImageSkillRuntime, type SkillImage } from './image-skill-runtime'
type Snapshot = { lifecycle: string; realtimeSessionId: string | null; sessionGeneration: number }
export function registerImageSkillIpc(deps: {
  ipcMain: { handle(channel: string, handler: (event: unknown, ...args: unknown[]) => unknown): void }
  authorize(event: unknown): boolean
  snapshot(): Snapshot
  subscribe?(listener: (value: Snapshot) => void): unknown
  studio: StudioIpc
  images: AvatarImageService
  magicMode?(identity: StudioIdentity): boolean
  enabled(identity: StudioIdentity): boolean
  quality(): Promise<StudioQuality>
  capture(isCurrent: () => boolean): Promise<CameraSnapshot | null>
  dispatch(command: AvatarControlCommand): boolean
  report(reason: string): void
  activity(kind: 'started' | 'finished', id: string): void
}) {
  const identity = (s: Snapshot) => s.lifecycle === 'active' && s.realtimeSessionId ? { realtimeSessionId: s.realtimeSessionId, sessionGeneration: s.sessionGeneration } : null
  const prepare = (frame: CameraSnapshot | null): SkillImage | null => {
    // The native helper selects the camera's best mode and checks every delivered frame;
    // here only the snapshot bounds and a clear face apply. Several people are allowed:
    // the photo follows the nearest person with a whole face. Never upscale.
    const subject = frame && isCameraSnapshotDimensions(frame.width, frame.height) ? selectPhotoSubject(frame) : null
    if (!frame || !subject) { deps.report('image_photo_quality_rejected'); return null }
    const decoded = nativeImage.createFromDataURL(frame.dataUrl)
    const size = decoded.getSize()
    if (decoded.isEmpty() || size.width !== frame.width || size.height !== frame.height) { deps.report('image_photo_decode_rejected'); return null }
    if (!subject.crop) return { bytes: Buffer.from(frame.dataUrl.slice('data:image/jpeg;base64,'.length), 'base64'), mimeType: 'image/jpeg' }
    const person = decoded.crop(subject.crop)
    if (person.isEmpty()) { deps.report('image_photo_decode_rejected'); return null }
    deps.report('image_photo_nearest_person_selected')
    return { bytes: person.toJPEG(95), mimeType: 'image/jpeg' }
  }
  const picker = magicPortraitPicker({
    capture: deps.capture, report: deps.report,
    active: owner => {
      const current = identity(deps.snapshot())
      return !!current && current.realtimeSessionId === owner.realtimeSessionId && current.sessionGeneration === owner.sessionGeneration
        && !!deps.magicMode?.(owner) && deps.enabled(owner)
    },
    score: frame => {
      if (!isCameraSnapshotDimensions(frame.width, frame.height)) return null
      const face = selectPhotoFace(frame.faces ?? [])
      if (!face || face.x < 0.01 || face.y < 0.01 || face.x + face.width > 0.99 || face.y + face.height > 0.99) return null
      const width = Math.round(face.width * frame.width), height = Math.round(face.height * frame.height)
      if (Math.min(width, height) < 48) return null
      const decoded = nativeImage.createFromDataURL(frame.dataUrl)
      if (decoded.isEmpty() || decoded.getSize().width !== frame.width || decoded.getSize().height !== frame.height) return null
      const crop = decoded.crop({ x: Math.round(face.x * frame.width), y: Math.round(face.y * frame.height), width, height })
      if (crop.isEmpty()) return null
      const pixels = crop.resize({ width: 80, height: 80, quality: 'good' }).toBitmap()
      return pixels.length === 80 * 80 * 4 ? faceQuality(pixels, 80, width) : null
    },
  })
  const runtime = createImageSkillRuntime({
    ...(deps.magicMode ? { magic: { active: deps.magicMode, provider: createMagicImageProvider(),
      capture: async (owner, isCurrent) => prepare(await picker.take(owner, isCurrent)) } } : {}),
    provider: deps.images.provider, usable: deps.images.usable, enabled: deps.enabled, quality: deps.quality,
    current: () => identity(deps.snapshot()), studioActive: deps.studio.active, studioCanUsePhoto: deps.studio.canUsePhoto, studioUsePhoto: deps.studio.usePhoto, studioClearPhoto: deps.studio.clearPhoto,
    capture: async isCurrent => {
      const frame = await deps.capture(isCurrent)
      return isCurrent() ? prepare(frame) : null
    },
    dispatch: view => { if (!deps.dispatch({ type: 'image_view', view })) deps.report('image_view_delivery_failed') },
    event: (event, owner) => { if (!deps.dispatch({ type: 'image_event', event, identity: owner })) deps.report('image_event_delivery_failed') }, report: deps.report, activity: deps.activity })
  deps.subscribe?.(snapshot => {
    const owner = identity(snapshot)
    runtime.syncIdentity(owner)
    picker.sync(owner)
  })
  deps.ipcMain.handle(IMAGE_SKILL_CHANNEL, async (event, ...args): Promise<ImageSkillReply> => {
    if (!deps.authorize(event)) { deps.report('image_sender_rejected'); return { status: 'rejected', code: 'image_sender_rejected' } }
    const envelope = args[0] as { request?: unknown; identity?: { realtimeSessionId?: unknown; sessionGeneration?: unknown } } | null
    const request = parseImageSkillRequest(envelope?.request), owner = envelope?.identity
    if (args.length !== 1 || !envelope || Object.keys(envelope).sort().join(',') !== 'identity,request' || !request || !owner
      || Object.keys(owner).sort().join(',') !== 'realtimeSessionId,sessionGeneration' || typeof owner.realtimeSessionId !== 'string'
      || !Number.isSafeInteger(owner.sessionGeneration) || (owner.sessionGeneration as number) <= 0) {
      deps.report('image_request_invalid'); return { status: 'rejected', code: 'image_request_invalid' }
    }
    return runtime.handle(request, { realtimeSessionId: owner.realtimeSessionId, sessionGeneration: owner.sessionGeneration as number })
  })
  return { ...runtime, resetPicker: picker.reset }
}
