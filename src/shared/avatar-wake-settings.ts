import { DEFAULT_WAKE_PHRASE } from './avatar-commands'
import type { AvatarProfile, AvatarWakeTuning } from './avatar-profiles'
import type { MirrorMode } from './portrait-studio'
import { studioWakePhrase } from './portrait-studio-config'

export const WAKE_TUNING_FIELDS = {
  conversation: 'wakeTuning',
  magic: 'magicWakeTuning',
  studio: 'studioWakeTuning',
} as const satisfies Record<MirrorMode, keyof AvatarProfile>

type WakeSettings = Pick<AvatarProfile, 'wakePhrase' | 'magicWakePhrase' | 'experience' | (typeof WAKE_TUNING_FIELDS)[MirrorMode]>

export function avatarWakeSettings(avatar: WakeSettings | undefined, mode: MirrorMode, conversationFallback = DEFAULT_WAKE_PHRASE): {
  phrase: string
  tuning?: AvatarWakeTuning
} {
  const phrase = mode === 'magic' ? avatar?.magicWakePhrase ?? DEFAULT_WAKE_PHRASE
    : mode === 'studio' ? studioWakePhrase(avatar?.experience?.studio)
      : avatar?.wakePhrase ?? conversationFallback
  const tuning = avatar?.[WAKE_TUNING_FIELDS[mode]]
  return { phrase, ...(tuning === undefined ? {} : { tuning }) }
}

/** Changing a phrase disables its old settings until the operator enables them again. */
export function rebindWakeTuning(tuning: AvatarWakeTuning | undefined, phrase: string): AvatarWakeTuning | undefined {
  return tuning && tuning.phrase !== phrase ? { ...tuning, phrase, enabled: false } : tuning
}
