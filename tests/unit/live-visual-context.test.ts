import { describe, expect, it, vi } from 'vitest'
import { visualPlaybackContext } from '../../src/renderer/realtime/live-visual-context'
import { IMAGE_SKILL } from '../../src/shared/image-skill'

function fixture() {
  const deliver = vi.fn(), dropped = vi.fn()
  const current = vi.fn(() => true)
  const context = visualPlaybackContext({ deliver, dropped })
  const key = context.begin(current)
  context.created('stale', 'other')
  context.created(key.mirror_visual, 'camera')
  return { context, current, deliver, dropped }
}

describe('private visual continuity', () => {
  it('waits for the matching completed playback, then delivers one bounded quote', () => {
    const { context: c, deliver } = fixture()
    c.started('camera')
    c.transcript('other', 'unrelated')
    c.drained('camera', true)
    c.completed('camera', true)
    expect(deliver).not.toHaveBeenCalled()
    c.transcript('camera', '"'+ '星'.repeat(300))
    c.transcript('camera', 'duplicate')
    c.completed('camera', true)
    expect(deliver).toHaveBeenCalledExactlyOnceWith(IMAGE_SKILL.visualContext + JSON.stringify('"' + '星'.repeat(239)))
  })
  it.each(['failed', 'muted', 'interrupted', 'closed', 'replaced', 'new turn'])('drops a %s visual answer', reason => {
    const { context: c, current, deliver, dropped } = fixture()
    if (reason !== 'muted') c.started('camera')
    c.transcript('camera', 'synthetic')
    c.completed('camera', reason !== 'failed')
    if (reason === 'closed') c.clear()
    if (reason === 'replaced') c.begin(current)
    if (reason === 'new turn') current.mockReturnValue(false)
    c.drained('camera', reason !== 'interrupted')
    expect(deliver).not.toHaveBeenCalled()
    if (reason === 'new turn') expect(dropped).toHaveBeenCalledOnce()
  })
})
