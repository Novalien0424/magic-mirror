import source from '../../resources/config/prompts/live.v1.json' with { type: 'json' }
import { avatarRealtimeTools, buildAvatarPrompt, buildStudioPrompt, type AvatarSessionSettings } from './avatar-prompt'
import { LEGACY_SLEEP_PHRASE } from './avatar-commands'
import { imageGenerationEnabled } from './avatar-skills'
import { REALTIME_PROMPTS } from './realtime-prompts'

export const LIVE_PROMPTS = Object.freeze(source)
export function livePrompts(avatar: AvatarSessionSettings, tools = avatarRealtimeTools(avatar), studio = false) {
  const magic = avatar.experience?.defaultMode === 'magic' && imageGenerationEnabled(avatar)
  const values = {
    name: avatar.name, personality: studio && avatar.experience?.studio.character?.trim() || avatar.personality,
    speakingStyle: avatar.speakingStyle || REALTIME_PROMPTS.defaults.speakingStyle,
    mode: (studio ? source.studio : magic ? source.magic : source.conversation).replace('{{sleepPhrase}}', () => avatar.sleepPhrase ?? LEGACY_SLEEP_PHRASE),
    capabilities: tools.map(spec => '- ' + spec.description).join('\n'),
  }
  return {
    instructions: source.character.replace(/\{\{(\w+)\}\}/g, (_, key: keyof typeof values) => values[key]),
    backendInstructions: (studio ? source.studioBackend : source.backend).replace('{{instructions}}', () => studio ? buildStudioPrompt(avatar) : buildAvatarPrompt(avatar)),
    tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  }
}
