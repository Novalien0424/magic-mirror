import source from '../../resources/config/prompts/magic-mirror.v1.json' with { type: 'json' }
import type { RealtimeToolSpec } from './realtime-tools'

export const MAGIC_MIRROR = Object.freeze(source)

/** Keep the shared handler and result policy. This experience only offers photo portraits. */
export function magicTools(specs: readonly RealtimeToolSpec[]): readonly RealtimeToolSpec[] {
  return specs.filter(spec => ['create_image', 'edit_image', 'dismiss_image', 'return_to_dormant', 'set_reply_language'].includes(spec.handler))
    .map(spec => spec.handler !== 'create_image' ? spec : {
      ...spec, ...source.create,
      parameters: { ...spec.parameters, properties: { ...spec.parameters.properties,
        picture: { type: 'string', enum: ['portrait'] }, source: { type: 'string', enum: ['photo'] } } },
    })
}

export function magicPortraitPrompt(wish: string, revision: boolean): string {
  const fairest = !revision && wish.trim().toUpperCase() === 'FAIREST'
  return [source.portrait, fairest ? source.fairest : revision ? source.revise : source.transform,
    ...(fairest ? [] : [JSON.stringify(wish)])].join('\n\n')
}
