import { DEFAULT_PRESENTATION, type PresentationConfig } from './presentation'
import type { MirrorConfig, SceneActionDefinition, SceneDefinition, SpellConfig } from './types'
import { DEFAULT_VOICE_EFFECTS, type VoiceEffects } from './voice-effects'
import { LEGACY_SLEEP_PHRASE } from './avatar-commands'
import { DEFAULT_MEDIA_SKILL, type AvatarMediaSkill } from './media-skill'
import { defaultExperience, type AvatarExperience } from './portrait-studio'
import { DEFAULT_AVATAR_SKILLS, type AvatarSkills } from './avatar-skills'

// Built-in Realtime voices; model IDs remain exclusively in versioned config.
export const AVATAR_VOICES = ['alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse', 'marin', 'cedar'] as const

/**
 * Per-avatar spotter parameter overrides. This is detector tuning, not neural
 * training. The phrase binds the values to the exact pronunciation request;
 * Main must ignore/reject a stale binding before it reaches the worker.
 */
export interface AvatarWakeTuning {
  phrase: string
  enabled: boolean
  threshold?: number
  score?: number
  numTrailingBlanks?: number
}

export interface WakeRuntimeConfig {
  phrase: string
  modelVersion: string
  packageId: string
  tuning?: AvatarWakeTuning
}

export interface AvatarProfile {
  id: string
  name: string
  personality: string
  speakingStyle: string
  voice: string
  idleSeconds: number
  modelId: string
  presentation: PresentationConfig
  scenes: SceneDefinition[]
  spells: SpellConfig[]
  /** Optional in source configs for backwards compatibility; Main normalizes it. */
  voiceSpeed?: number
  voiceEffects?: VoiceEffects
  mediaSkill?: AvatarMediaSkill
  skills?: AvatarSkills
  /** Interactive Studio content (the saved default mode is superseded by the Mirror switch); Main normalizes a missing value. */
  experience?: AvatarExperience
  wakePhrase?: string
  magicWakePhrase?: string
  sleepPhrase?: string
  cloudSearchPhrase?: string
  wakeTuning?: AvatarWakeTuning
  magicWakeTuning?: AvatarWakeTuning
  studioWakeTuning?: AvatarWakeTuning
}
export interface AvatarResourceLock {
  kind: 'visual' | 'music' | 'action'
  resourceId: string
  avatarId: string
}
export interface AvatarModel {
  id: string
  name: string
  manifestFileName: string
  files: string[]
}
export interface AvatarModelReference { id: string; manifestFileName: string }
export function parseAvatarModelReference(value: unknown): AvatarModelReference | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (Object.keys(v).length !== 2 || typeof v.id !== 'string' || !/^model-[a-z0-9-]{1,80}$/.test(v.id)
    || typeof v.manifestFileName !== 'string' || v.manifestFileName.length > 256
    || !/^[a-zA-Z0-9_][a-zA-Z0-9_. -]*\.model3\.json$/.test(v.manifestFileName)) return null
  return { id: v.id, manifestFileName: v.manifestFileName }
}
export interface AvatarCatalog {
  activeAvatarId: string
  avatars: AvatarProfile[]
  locks: AvatarResourceLock[]
  models: AvatarModel[]
}

export function avatarCatalogFor(config: MirrorConfig): AvatarCatalog {
  if (config.avatarCatalog) {
    const catalog = structuredClone(config.avatarCatalog)
    catalog.avatars = catalog.avatars.map(avatar => ({ ...avatar,
      skills: avatar.skills ?? { ...DEFAULT_AVATAR_SKILLS },
      mediaSkill: avatar.mediaSkill ?? structuredClone(DEFAULT_MEDIA_SKILL),
      experience: avatar.experience ?? defaultExperience(),
      wakePhrase: avatar.wakePhrase ?? config.wake.phrase,
      sleepPhrase: avatar.sleepPhrase ?? LEGACY_SLEEP_PHRASE }))
    return catalog
  }
  return { activeAvatarId: 'default-avatar', locks: [], models: [], avatars: [{
    id: 'default-avatar', name: config.persona.name, personality: config.persona.instructions,
    speakingStyle: '', voice: config.voice, idleSeconds: config.idleSeconds, modelId: 'builtin-ren',
    presentation: { ...DEFAULT_PRESENTATION, ...config.presentation },
    scenes: structuredClone(config.scenes), spells: structuredClone(config.spells),
    voiceSpeed: 1, voiceEffects: { ...DEFAULT_VOICE_EFFECTS },
    mediaSkill: structuredClone(DEFAULT_MEDIA_SKILL),
    skills: { ...DEFAULT_AVATAR_SKILLS },
    experience: defaultExperience(),
    wakePhrase: config.wake.phrase, sleepPhrase: LEGACY_SLEEP_PHRASE,
  }] }
}

/** Root fields are compatibility projections, never a second source of truth. */
export function projectActiveAvatar<T extends MirrorConfig>(config: T): T {
  if (!config.avatarCatalog) return config
  const catalog = avatarCatalogFor(config)
  const avatar = catalog.avatars.find(item => item.id === catalog.activeAvatarId)
  if (!avatar) throw new Error('avatar_active_unknown')
  return { ...config, avatarCatalog: catalog, wake: { ...config.wake, phrase: avatar.wakePhrase! }, persona: { name: avatar.name, instructions: avatar.personality },
    voice: avatar.voice, idleSeconds: avatar.idleSeconds, presentation: avatar.presentation,
    scenes: avatar.scenes, spells: avatar.spells }
}

export function canUseAvatarResource(catalog: AvatarCatalog, avatarId: string,
  kind: AvatarResourceLock['kind'], resourceId: string): boolean {
  const lock = catalog.locks.find(item => item.kind === kind && item.resourceId === resourceId)
  return lock === undefined || lock.avatarId === avatarId
}

export function canUseAvatarAction(catalog: AvatarCatalog | undefined, avatarId: string, action: SceneActionDefinition): boolean {
  if (!catalog) return true
  return canUseAvatarResource(catalog, avatarId, 'action', action.id)
    && (action.kind !== 'visual' || canUseAvatarResource(catalog, avatarId, 'visual', action.assetId))
    && (action.kind !== 'music' || action.command !== 'play' || canUseAvatarResource(catalog, avatarId, 'music', action.assetId))
}
