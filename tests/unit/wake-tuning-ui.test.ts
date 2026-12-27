import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, it, expect } from 'vitest'
import { AvatarCharacterEditor } from '../../src/renderer/console/AvatarCharacterEditor'
import { newAvatar } from '../../src/renderer/console/profile-workspace'

const defaults = { packageId: 'test-package', threshold: 0.27, score: 2.5, numTrailingBlanks: 3 }
function render(enabled: boolean, phraseMatches = true, available = true) {
  const avatar = newAvatar('a')
  avatar.wakeTuning = { enabled, phrase: phraseMatches ? avatar.wakePhrase! : 'old phrase', threshold: 0.18 }
  return renderToStaticMarkup(createElement(AvatarCharacterEditor, {
    avatar, disabled: false, onChange: () => undefined, wakeDefaults: available ? defaults : null,
  }))
}
describe('effective wake tuning values', () => {
  it('shows actual inherited values in disabled inputs, without hard-coded package numbers', () => {
    const html = render(false)
    expect(html).toMatch(/aria-label="Wake threshold override"[^>]*value="0.27"/)
    expect(html).toMatch(/aria-label="Wake score override"[^>]*value="2.5"/)
    expect(html).toMatch(/aria-label="Wake trailing blanks override"[^>]*value="3"/)
    expect(html).toContain('0.27 (package)')
  })
  it('resolves partial overrides independently and ignores stale phrase tuning', () => {
    expect(render(true)).toContain('0.18 (override)')
    expect(render(true)).toContain('2.5 (package)')
    expect(render(true, false)).toContain('0.27 (package)')
  })
  it('offers a labelled selector for the three wake modes', () => {
    const html = render(false)
    expect(html).toContain('Wake tuning mode')
    expect(html).toContain('<option value="conversation" selected="">Mirror Chat</option>')
    expect(html).toContain('<option value="magic">Magic Mirror</option>')
    expect(html).toContain('<option value="studio">Interactive Studio</option>')
  })
  it('shows unavailable package data honestly while retaining explicit overrides', () => {
    const html = render(true, true, false)
    expect(html).toContain('Package values unavailable')
    expect(html).toContain('0.18 (override)')
    expect(html).toContain('score unavailable (package)')
  })
  it('shows the editable online search phrase with its default', () => {
    expect(render(false)).toMatch(/aria-label="Avatar online search phrase"[^>]*value="在雲上找找"/)
    const avatar = { ...newAvatar('a'), cloudSearchPhrase: '芝麻開門' }
    expect(renderToStaticMarkup(createElement(AvatarCharacterEditor, { avatar, disabled: false, onChange: () => undefined })))
      .toMatch(/aria-label="Avatar online search phrase"[^>]*value="芝麻開門"/)
  })
  it('shows separate Conversation and Magic Mirror fields with the Magic Mirror default', () => {
    const avatar = { ...newAvatar('a'), wakePhrase: '有請渡鴉大人' }
    const editor = (magicWakePhrase?: string) => renderToStaticMarkup(createElement(AvatarCharacterEditor, {
      avatar: { ...avatar, magicWakePhrase }, disabled: false, onChange: () => undefined,
    }))
    expect(editor()).toMatch(/aria-label="Magic Mirror wake phrase"[^>]*value="魔鏡阿魔鏡"/)
    const customized = editor('魔鏡你好')
    expect(customized).toMatch(/aria-label="Avatar wake phrase"[^>]*value="有請渡鴉大人"/)
    expect(customized).toMatch(/aria-label="Magic Mirror wake phrase"[^>]*value="魔鏡你好"/)
    expect(editor(' ')).toMatch(/aria-label="Magic Mirror wake phrase"[^>]*aria-invalid="true"/)
  })
})
