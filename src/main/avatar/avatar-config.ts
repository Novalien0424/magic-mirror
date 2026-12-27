import { z } from 'zod'
import { AVATAR_VOICES, canUseAvatarResource, type AvatarCatalog } from '../../shared/avatar-profiles'
import { avatarWakeSettings, WAKE_TUNING_FIELDS } from '../../shared/avatar-wake-settings'
import { DEFAULT_VOICE_EFFECTS } from '../../shared/voice-effects'
import { DEFAULT_MEDIA_SKILL } from '../../shared/media-skill'
import { DEFAULT_AVATAR_SKILLS } from '../../shared/avatar-skills'
import { defaultExperience, parseAvatarExperience, type AvatarExperience } from '../../shared/portrait-studio'
import { isFolderMediaId } from '../../shared/media-folders'
import { voiceEffectsSchema } from '../../shared/voice-effects-schema'
import { validSpokenPhrase } from '../../shared/avatar-commands'
import { parsePresentation, type PresentationConfig } from '../../shared/presentation'
import type { MirrorConfig } from '../../shared/types'
import { sceneCollectionsSchema, sceneDefinitionSchema, spellConfigSchema } from '../scenes/scene-config'

const id = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,95}$/)
const relativeFile = z.string().max(256).refine(value => value.split('/').every(
  part => /^[a-zA-Z0-9_][a-zA-Z0-9_. -]*$/.test(part) && !part.endsWith('.') && !part.endsWith(' '),
))
const mediaSpokenName = z.string().trim().min(1).max(120).refine(value => !/[\u0000-\u001f\u007f]/u.test(value), 'Invalid spoken name')
const mediaSkillSchema = z.object({
  enabled: z.boolean().default(DEFAULT_MEDIA_SKILL.enabled),
  fadeMs: z.number().int().min(0).max(10000).default(DEFAULT_MEDIA_SKILL.fadeMs),
  gain: z.number().finite().min(0).max(1).default(DEFAULT_MEDIA_SKILL.gain),
  resources: z.array(z.object({
    kind: z.enum(['video', 'music', 'image']), assetId: id, name: mediaSpokenName,
    aliases: z.array(z.string()).transform(values => values.filter(value => value.trim() !== '')).pipe(z.array(mediaSpokenName).max(16)).default([]),
  }).strict()).max(512).default([]),
}).strict().superRefine((value, context) => {
  const resources = new Set<string>(), spokenNames = new Set<string>()
  value.resources.forEach((resource, index) => {
    const key = `${resource.kind}:${resource.assetId}`
    if (resources.has(key)) context.addIssue({ code: 'custom', path: ['resources', index, 'assetId'], message: 'Duplicate media resource' })
    resources.add(key)
    const names = [{ value: resource.name, path: ['resources', index, 'name'] },
      ...resource.aliases.map((value, alias) => ({ value, path: ['resources', index, 'aliases', alias] }))]
    for (const name of names) {
      const normalized = name.value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase()
      if (spokenNames.has(normalized)) context.addIssue({ code: 'custom', path: name.path, message: 'Duplicate media spoken name or alias' })
      spokenNames.add(normalized)
    }
  })
})
const wakeTuningSchema = z.object({
  phrase: z.string().trim().refine(validSpokenPhrase, 'Invalid wake tuning phrase'),
  enabled: z.boolean(),
  threshold: z.number().finite().min(0).max(1).optional(),
  score: z.number().finite().positive().max(100).optional(),
  numTrailingBlanks: z.number().int().min(1).max(100).optional(),
}).strict().optional()

export const avatarCatalogSchema = z.object({
  activeAvatarId: id,
  avatars: z.array(z.object({
    id, name: z.string().trim().min(1).max(80), personality: z.string().min(1).max(12000),
    speakingStyle: z.string().max(2000), voice: z.enum(AVATAR_VOICES),
    idleSeconds: z.number().int().min(1).max(86400), modelId: id,
    presentation: z.custom<PresentationConfig>(value => value !== undefined && parsePresentation(value) !== null)
      .transform(value => parsePresentation(value)!),
    scenes: z.array(sceneDefinitionSchema).max(128), spells: z.array(spellConfigSchema).max(128),
    voiceSpeed: z.number().finite().min(0.5).max(1.5).default(1),
    voiceEffects: voiceEffectsSchema.default(DEFAULT_VOICE_EFFECTS),
    mediaSkill: mediaSkillSchema.default(() => structuredClone(DEFAULT_MEDIA_SKILL)),
    skills: z.object({ imageGeneration: z.boolean() }).strict().default(() => ({ ...DEFAULT_AVATAR_SKILLS })),
    // Stored normalized, so retired fields (e.g. Studio holdSeconds) leave the files on the next save.
    experience: z.custom<AvatarExperience>(value => parseAvatarExperience(value) !== null, 'Invalid experience settings')
      .transform(value => parseAvatarExperience(value)!).default(() => defaultExperience()),
    wakePhrase: z.string().trim().refine(validSpokenPhrase, 'Invalid wake phrase').optional(),
    magicWakePhrase: z.string().refine(validSpokenPhrase, 'Invalid Magic Mirror wake phrase').transform(value => value.trim()).optional(),
    sleepPhrase: z.string().trim().refine(validSpokenPhrase, 'Invalid sleep phrase').optional(),
    cloudSearchPhrase: z.string().trim().refine(validSpokenPhrase, 'Invalid online search phrase').optional(),
    wakeTuning: wakeTuningSchema,
    magicWakeTuning: wakeTuningSchema,
    studioWakeTuning: wakeTuningSchema,
  }).strict()).min(1).max(32),
  locks: z.array(z.object({ kind: z.enum(['visual', 'music', 'action']), resourceId: id, avatarId: id }).strict()).max(1024),
  models: z.array(z.object({ id, name: z.string().trim().min(1).max(80),
    manifestFileName: relativeFile.refine(value => value.endsWith('.model3.json')),
    files: z.array(relativeFile).min(1).max(256),
  }).strict()).max(32),
}).strict().superRefine((value, context) => {
  const fail = (path: (string | number)[]) => context.addIssue({ code: 'custom', path, message: 'Invalid avatar reference' })
  const ids = new Set(value.avatars.map(a => a.id))
  if (ids.size !== value.avatars.length) fail(['avatars'])
  if (!ids.has(value.activeAvatarId)) fail(['activeAvatarId'])
  const models = new Set(['builtin-ren', ...value.models.map(model => model.id)])
  if (models.size !== value.models.length + 1) fail(['models'])
  value.models.forEach((model, index) => {
    if (!model.files.includes(model.manifestFileName) || new Set(model.files).size !== model.files.length) fail(['models', index, 'files'])
  })
  value.avatars.forEach((avatar, index) => { if (!models.has(avatar.modelId)) fail(['avatars', index, 'modelId']) })
  const locks = new Set<string>()
  value.locks.forEach((lock, index) => {
    const key = `${lock.kind}:${lock.resourceId}`
    if (!ids.has(lock.avatarId) || locks.has(key)) fail(['locks', index])
    locks.add(key)
  })
})

export function validateAvatarReferences(config: Pick<MirrorConfig, 'wake' | 'visualAssets' | 'musicAssets' | 'sceneActions'>,
  catalog: AvatarCatalog, context: z.RefinementCtx): void {
  const resources = { visual: config.visualAssets, music: config.musicAssets, action: config.sceneActions }
  const fail = (path: (string | number)[]) => context.addIssue({ code: 'custom', path: ['avatarCatalog', ...path], message: 'Unavailable avatar resource' })
  catalog.locks.forEach((lock, index) => {
    if (!resources[lock.kind].some(item => item.id === lock.resourceId)) fail(['locks', index])
  })
  catalog.avatars.forEach((avatar, index) => {
    for (const mode of ['conversation', 'magic', 'studio'] as const) {
      const { phrase, tuning } = avatarWakeSettings(avatar, mode, config.wake.phrase)
      if (tuning && tuning.phrase !== phrase) {
        context.addIssue({ code: 'custom', path: ['avatarCatalog', 'avatars', index, WAKE_TUNING_FIELDS[mode], 'phrase'], message: 'Wake tuning is bound to a different phrase' })
      }
    }
    const allowed = (kind: 'visual' | 'music' | 'action', resourceId: string) =>
      resources[kind].some(item => item.id === resourceId) && canUseAvatarResource(catalog, avatar.id, kind, resourceId)
    for (const [resourceIndex, resource] of (avatar.mediaSkill?.resources ?? []).entries()) {
      const available = resource.kind !== 'music'
        ? allowed('visual', resource.assetId) && config.visualAssets.some(asset => asset.id === resource.assetId && asset.kind === resource.kind)
        : allowed('music', resource.assetId)
      if (!available) fail(['avatars', index, 'mediaSkill', 'resources', resourceIndex, 'assetId'])
    }
    const p = avatar.presentation
    if (p.backgroundId && !allowed('visual', p.backgroundId)) fail(['avatars', index, 'presentation', 'backgroundId'])
    // Linked paths are machine-local; Main's media protocol checks current owner and file access.
    if (p.ambienceId && !isFolderMediaId(p.ambienceId) && !allowed('music', p.ambienceId)) fail(['avatars', index, 'presentation', 'ambienceId'])
    for (const key of ['entranceVideoId', 'exitVideoId'] as const) {
      const resourceId = p[key]
      if (resourceId && (!allowed('visual', resourceId) || !config.visualAssets.some(asset => asset.id === resourceId && asset.kind === 'video'))) {
        fail(['avatars', index, 'presentation', key])
      }
    }
    const parsed = sceneCollectionsSchema.safeParse({ visualAssets: config.visualAssets,
      musicAssets: config.musicAssets, sceneActions: config.sceneActions, scenes: avatar.scenes, spells: avatar.spells })
    if (!parsed.success) for (const issue of parsed.error.issues) {
      context.addIssue({ code: 'custom', path: ['avatarCatalog', 'avatars', index, ...issue.path], message: issue.message })
    }
    for (const scene of avatar.scenes) for (const stage of scene.stages) for (const actionId of stage.actionIds) {
      const action = config.sceneActions.find(item => item.id === actionId)
      if (!allowed('action', actionId)
        || action?.kind === 'visual' && !allowed('visual', action.assetId)
        || action?.kind === 'music' && action.command === 'play' && !allowed('music', action.assetId)) {
        fail(['avatars', index, 'scenes'])
      }
    }
  })
}
