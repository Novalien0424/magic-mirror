import source from '../../resources/config/prompts/image-skill.v1.json' with { type: 'json' }
import type { StudioLanguage, StudioPictureType } from './portrait-studio'
import type { ToolOutcome } from './realtime-tools'

export const IMAGE_SKILL_SOURCE = 'resources/config/prompts/image-skill.v1.json'
export const IMAGE_SKILL = Object.freeze(source)
export const IMAGE_SKILL_CHANNEL = 'mirror:image-skill'
export type ImageSkillRequest =
  | { action: 'generate'; prompt: string; picture: StudioPictureType; source: 'description' | 'photo'; language: StudioLanguage }
  | { action: 'edit'; prompt: string; language: StudioLanguage }
  | { action: 'studio_photo'; language: StudioLanguage }
  | { action: 'camera_view'; language: StudioLanguage }
  | { action: 'dismiss' }
export interface ImageSkillReply { status: ToolOutcome; code: string; next?: string; runId?: string }
export type ImageSkillPhase = 'painting' | 'revising' | 'ready' | 'failed'
export interface ImageSkillView {
  id: string; phase: ImageSkillPhase; language: StudioLanguage; target: 'conversation' | 'studio'; picture: StudioPictureType
  imageUrl?: string; magic?: true
}
export type ImageSkillEvent =
  | { event: 'line'; id: string; line: string }
  | { event: 'ready'; id: string; imageUrl: string; language: StudioLanguage }
  | { event: 'closed'; id: string; outcome?: 'photo_attached' }
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const keys = (v: Record<string, unknown>, fields: string[]) => Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k))
const text = (v: unknown, max: number) => typeof v === 'string' && !!v.trim() && v.length <= max && !/[\u0000-\u001f\u007f]/u.test(v)
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9._:-]{1,128}$/.test(v)
export { id as isImageSkillId }
const language = (v: unknown) => v === 'en' || v === 'zh'
const picture = (v: unknown) => v === 'portrait' || v === 'sticker'
export const imageSkillUrl = (v: unknown): v is string => typeof v === 'string' && /^magic-mirror-media:\/\/image-skill\/[a-z0-9-]{8,64}$/.test(v)
export function parseImageSkillRequest(v: unknown): ImageSkillRequest | null {
  if (!record(v)) return null
  const ok = v.action === 'dismiss' ? keys(v, ['action'])
    : v.action === 'generate' ? keys(v, ['action', 'prompt', 'picture', 'source', 'language']) && text(v.prompt, 2000) && picture(v.picture) && ['description', 'photo'].includes(v.source as string) && language(v.language)
      : v.action === 'edit' ? keys(v, ['action', 'prompt', 'language']) && text(v.prompt, 2000) && language(v.language)
        : (v.action === 'studio_photo' || v.action === 'camera_view') && keys(v, ['action', 'language']) && language(v.language)
  return ok ? structuredClone(v) as ImageSkillRequest : null
}
export function parseImageSkillReply(v: unknown): ImageSkillReply | null {
  return record(v) && keys(v, ['status', 'code', ...['next', 'runId'].filter(field => field in v)])
    && ['accepted', 'ignored', 'rejected', 'failed'].includes(v.status as string)
    && typeof v.code === 'string' && /^image_[a-z0-9_]{1,70}$/.test(v.code) && (!('next' in v) || text(v.next, 2000))
    && (['image_photo_attached', 'image_camera_requested'].includes(v.code)
      ? v.status === 'accepted' && id(v.runId) : !('runId' in v))
    ? v as unknown as ImageSkillReply : null
}
export function parseImageSkillView(v: unknown): ImageSkillView | null {
  if (!record(v)) return null
  if ('magic' in v && (v.magic !== true || v.target !== 'conversation' || v.picture !== 'portrait')) return null
  const optional = ['imageUrl', 'magic'].filter(field => field in v)
  return keys(v, ['id', 'phase', 'language', 'target', 'picture', ...optional])
    && id(v.id) && ['painting', 'revising', 'ready', 'failed'].includes(v.phase as string)
    && language(v.language) && picture(v.picture) && ['conversation', 'studio'].includes(v.target as string)
    && (!('imageUrl' in v) || imageSkillUrl(v.imageUrl)) ? v as unknown as ImageSkillView : null
}
export function parseImageSkillEvent(v: unknown): ImageSkillEvent | null {
  if (!record(v) || !id(v.id)) return null
  const ok = v.event === 'closed' ? keys(v, ['event', 'id', ...('outcome' in v ? ['outcome'] : [])]) && (!('outcome' in v) || v.outcome === 'photo_attached')
    : v.event === 'ready' ? keys(v, ['event', 'id', 'imageUrl', 'language']) && imageSkillUrl(v.imageUrl) && language(v.language)
      : v.event === 'line' && keys(v, ['event', 'id', 'line']) && text(v.line, 2000)
  return ok ? v as unknown as ImageSkillEvent : null
}

export function buildImageSkillPrompt(prompt: string, kind: 'generate' | 'edit', type: StudioPictureType, photo = false): string {
  return [IMAGE_SKILL[kind], ...(photo ? [IMAGE_SKILL.photo] : []), ...(type === 'sticker' ? [IMAGE_SKILL.sticker] : []), JSON.stringify(prompt)].join('\n\n')
}
