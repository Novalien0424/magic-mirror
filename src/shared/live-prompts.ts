import source from '../../resources/config/prompts/live.v1.json' with { type: 'json' }
import { avatarRealtimeTools, studioToolSpecs, type AvatarSessionSettings } from './avatar-prompt'
import { LEGACY_SLEEP_PHRASE } from './avatar-commands'
import { imageGenerationEnabled } from './avatar-skills'
import { defaultExperience } from './portrait-studio'
import { studioPrompt, studioScriptText } from './portrait-studio-config'
import { REALTIME_PROMPTS } from './realtime-prompts'
import type { RealtimeToolSpec } from './realtime-tools'

export const LIVE_PROMPTS = Object.freeze(source)

export function livePrompts(avatar: AvatarSessionSettings, offeredTools?: readonly RealtimeToolSpec[], studio = false) {
  const tools = offeredTools ?? (studio ? studioToolSpecs(avatar) : avatarRealtimeTools(avatar))
  const magic = avatar.experience?.defaultMode === 'magic' && imageGenerationEnabled(avatar)
  const settings = avatar.experience?.studio ?? defaultExperience().studio
  const routes = source.capabilities as Readonly<Partial<Record<string, string>>>
  const capabilities = tools.flatMap(spec => {
    // Magic describes the wish itself in its voice instructions.
    if (magic && spec.handler === 'create_image') return []
    const route = routes[spec.handler]
    return route ? ['- ' + route.replace('{{sleepPhrase}}', () => avatar.sleepPhrase ?? LEGACY_SLEEP_PHRASE)] : []
  })
  const values = {
    name: avatar.name,
    personality: studio && settings.character?.trim() || avatar.personality,
    speakingStyle: avatar.speakingStyle || REALTIME_PROMPTS.defaults.speakingStyle,
    mode: studio ? source.studio : magic ? source.magic : source.conversation,
    capabilities: capabilities.length ? '# When to delegate\n' + capabilities.join('\n') : '',
  }
  const rules = tools.map(spec => [`## ${spec.name}`, spec.rules.useWhen, spec.rules.avoidWhen].join('\n')).join('\n\n')
  let backendInstructions = source.backend.replace('{{instructions}}', () => rules)
  if (studio) {
    const script = [studioPrompt(settings, 'instructions'), studioScriptText(settings)].join('\n')
    backendInstructions += '\n\n' + source.studioBackend.replace('{{script}}', () => script)
  } else if (magic) backendInstructions += '\n\n' + source.magicBackend
  return {
    instructions: source.character.replace(/\{\{(\w+)\}\}/g, (_, key: keyof typeof values) => values[key]),
    backendInstructions: backendInstructions.trimEnd(),
    tools: tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  }
}
