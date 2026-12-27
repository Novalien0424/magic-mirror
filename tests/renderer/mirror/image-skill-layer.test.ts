import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { IMAGE_SKILL, parseImageSkillView, type ImageSkillView } from '../../../src/shared/image-skill'
import { ImageSkillLayer } from '../../../src/renderer/mirror/image-skill-layer'

const portrait = {
  id: 'wish',
  phase: 'painting',
  language: 'en',
  target: 'conversation',
  picture: 'portrait',
  magic: true,
} as const satisfies ImageSkillView
const imageUrl = 'magic-mirror-media://image-skill/portrait-1'
const render = (view: ImageSkillView | null) =>
  renderToStaticMarkup(createElement(ImageSkillLayer, { view, onDismiss() {} }))

describe('Magic Mirror portrait display', () => {
  it('shows only a decorative shimmer while the portrait is being painted', () => {
    const html = render(portrait)
    expect(html).toContain('data-magic="true"')
    expect(html).toContain('data-phase="painting"')
    expect(html).toContain('data-revealed="false"')
    expect(html).toContain('class="magic-portrait__shimmer" aria-hidden="true"')
    expect(html).not.toMatch(/<(?:p|button|img)\b|role="status"/)
  })

  it('prepares the photo for a text-free reveal once its image loads', () => {
    const html = render({ ...portrait, phase: 'ready', imageUrl })
    expect(html).toContain('data-phase="ready"')
    expect(html).toContain('data-revealed="false"')
    expect(html).toContain('class="image-skill__art" aria-hidden="true"')
    expect(html).toContain(`src="${imageUrl}"`)
    expect(html).toContain('alt="Your wish as a portrait"')
    expect(html).not.toMatch(/<(?:p|button)\b|role="status"/)
  })

  it.each(['consent', 'countdown', 'capturing', 'failed'] as const)('stays clear during a %s view', phase => {
    expect(render({ ...portrait, phase })).toBe('')
  })

  it('preserves the ordinary camera permission screen and cancel button', () => {
    const html = render({ ...portrait, magic: undefined, phase: 'consent', target: 'camera' })
    expect(html).toContain(IMAGE_SKILL.cameraScreen.en)
    expect(html).toContain(IMAGE_SKILL.cameraConsent.en)
    expect(html).toContain('<button type="button">')
    expect(html).not.toContain('data-magic')
  })

  it('accepts the Magic Mirror marker only on a supported portrait phase', () => {
    expect(parseImageSkillView(portrait)).toEqual(portrait)
    expect(parseImageSkillView({ ...portrait, phase: 'ready', imageUrl })).toMatchObject({ magic: true, imageUrl })
    expect(parseImageSkillView({ ...portrait, magic: 'true' })).toBeNull()
    expect(parseImageSkillView({ ...portrait, target: 'studio' })).toBeNull()
    expect(parseImageSkillView({ ...portrait, picture: 'sticker' })).toBeNull()
    expect(parseImageSkillView({ ...portrait, countdownEndsAt: 123 })).toBeNull()
    expect(parseImageSkillView({ ...portrait, phase: 'countdown' })).toBeNull()
  })
})
