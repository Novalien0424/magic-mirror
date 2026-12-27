import { afterEach, describe, expect, it, vi } from 'vitest'
import { faceQuality, magicPortraitPicker } from '../../src/main/camera/magic-portrait'
import type { CameraSnapshot } from '../../src/shared/camera-tracking'

const owner = { realtimeSessionId: 'a', sessionGeneration: 1 }
const other = { realtimeSessionId: 'b', sessionGeneration: 2 }
function frame(id: string, x = .4, faceCount = 1): CameraSnapshot {
  return { dataUrl: id, faceCount, width: 1920, height: 1080, faces: [{ x, y: .25, width: .2, height: .3 }] }
}
function setup() {
  vi.useFakeTimers()
  const capture = vi.fn<() => Promise<CameraSnapshot | null>>(async () => frame('best'))
  const report = vi.fn(), active = vi.fn(() => true)
  const picker = magicPortraitPicker({ capture, report, active, score: f => f.dataUrl === 'best' ? 100 : 10 })
  picker.sync(owner)
  return { capture, report, active, picker }
}
afterEach(() => vi.useRealTimers())
describe('Magic Mirror visit-local still selection', () => {
  it('favors detail and good exposure over blurry or clipped regions', () => {
    const flat = new Uint8Array(16 * 16 * 4).fill(100)
    const edges = flat.map((v, i) => i % 8 < 4 ? v + 50 : v)
    expect(faceQuality(edges, 16, 150)).toBeGreaterThan(faceQuality(flat, 16, 150))
    expect(faceQuality(flat, 16, 150)).toBeGreaterThan(faceQuality(flat.fill(255), 16, 150))
  })
  it('uses the clearest recent compatible still and stops polling during the reveal', async () => {
    const { picker, capture, report } = setup()
    await vi.advanceTimersByTimeAsync(2700)
    capture.mockResolvedValue(frame('current'))
    expect(await picker.take(owner)).toEqual(frame('best'))
    expect(report).toHaveBeenCalledWith('image_best_frame_selected')
    picker.sync(owner)
    await vi.advanceTimersByTimeAsync(10000)
    expect(capture).toHaveBeenCalledTimes(4)
    expect(await picker.take(owner)).toEqual(frame('current'))
  })
  it('abandons a cancelled wish mid-capture without taking a second frame or consuming a later wish', async () => {
    const { picker, capture } = setup()
    let current = true
    let release!: (value: CameraSnapshot) => void
    capture.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    const cancelled = picker.take(owner, () => current)
    current = false
    const next = picker.take(owner)
    release(frame('stale'))
    expect(await cancelled).toBeNull()
    expect(await next).toEqual(frame('best'))
    expect(capture).toHaveBeenCalledTimes(3)
  })
  it('compares fresh frames on a second wish without reusing the first portrait', async () => {
    const { picker, capture, report } = setup()
    await vi.advanceTimersByTimeAsync(500)
    await picker.take(owner)
    capture.mockResolvedValueOnce(frame('current')).mockResolvedValueOnce(frame('best'))
    expect(await picker.take(owner)).toEqual(frame('best'))
    expect(capture).toHaveBeenCalledTimes(4)
    expect(report).toHaveBeenLastCalledWith('image_best_frame_selected')
  })
  it.each([null, frame('group', .4, 2), frame('moved', .02)])('never substitutes an older face after loss or change', async current => {
    const { picker, capture } = setup()
    await vi.advanceTimersByTimeAsync(500)
    capture.mockResolvedValue(current)
    expect(await picker.take(owner)).toEqual(current)
  })
  it('discards frames on visit change even when the camera resolves late', async () => {
    const { picker, capture } = setup()
    await vi.advanceTimersByTimeAsync(500)
    const pending = picker.take(owner)
    picker.sync(other)
    expect(await pending).toBeNull()
    capture.mockResolvedValue(frame('new'))
    expect(await picker.take(other)).toEqual(frame('new'))
  })
  it('never samples outside the active mode and clears the timer on sleep', async () => {
    const { picker, capture, active } = setup()
    active.mockReturnValue(false)
    await vi.advanceTimersByTimeAsync(1600)
    expect(await picker.take(owner)).toBeNull()
    expect(capture).not.toHaveBeenCalled()
    active.mockReturnValue(true)
    picker.sync(other)
    picker.sync(null)
    expect(vi.getTimerCount()).toBe(0)
  })
})
