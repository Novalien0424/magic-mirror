import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { mayRecoverWebglContext, WEBGL_CONTEXT_RECOVERY_WINDOW_MS } from '../../src/renderer/avatar/context-recovery'

const root = resolve(import.meta.dirname, '..', '..')

function read(path: string): string {
  return readFileSync(resolve(root, path), 'utf8')
}

describe('portrait visitor avatar component', () => {
  it('restricts repeated action playback to the Console preview', () => {
    const renderer = read('src/renderer/avatar/cubism-avatar.ts')
    expect(renderer).toContain('model?.playMotion(group, index, input.preview === true)')
    expect(renderer).toContain('configureMotionPlayback(motion, loop)')
    expect(renderer).toContain('if (loop || this.#oneShotGroup !== group) return')
    expect(renderer).toContain("if (started && loop) this.#motionEventSink('started', group)")
  })

  it('renders the official Cubism canvas in a fixed 9:16 composition', () => {
    const component = read('src/renderer/avatar/AvatarCanvas.tsx')
    const styles = read('src/renderer/mirror/styles.css')

    expect(component).toContain('computePortraitLayout')
    expect(component).toContain('createCubismAvatarRenderer')
    expect(component).toContain('data-avatar-state')
    expect(styles).toContain('aspect-ratio: 9 / 16')
    expect(styles).toContain('.avatar-stage__canvas')
  })

  it('keeps a visible static fallback when Cubism cannot load', () => {
    const component = read('src/renderer/avatar/AvatarCanvas.tsx')

    expect(component).toContain('魔鏡休息中，請洽現場人員')
    expect(component).toContain('role="status"')
    expect(component).toContain('avatar-stage__fallback')
    expect(component).toContain('forceFallback')
  })

  it('recovers a lost WebGL context again after a healthy window, not for a repeated loss inside it', () => {
    expect(mayRecoverWebglContext(null, 5)).toBe(true)
    expect(mayRecoverWebglContext(1_000, 1_000 + WEBGL_CONTEXT_RECOVERY_WINDOW_MS - 1)).toBe(false)
    expect(mayRecoverWebglContext(1_000, 1_000 + WEBGL_CONTEXT_RECOVERY_WINDOW_MS)).toBe(true)
    expect(WEBGL_CONTEXT_RECOVERY_WINDOW_MS).toBe(10 * 60_000)
    const component = read('src/renderer/avatar/AvatarCanvas.tsx')
    expect(component).toContain("event.reason === 'avatar_webgl_context_lost' && mayRecoverWebglContext(contextRecoveredAt.current, performance.now())")
    expect(component).toContain('setContextRecovery(attempt => attempt + 1)')
    expect(component).not.toContain('Math.min(1, attempt + 1)')
  })

  it('serializes model replacement and clears the retired rig mask pool', () => {
    const component = read('src/renderer/avatar/AvatarCanvas.tsx')
    const renderer = read('src/renderer/avatar/cubism-avatar.ts')
    expect(component).toContain("initializationRef.current.then(() => import('./cubism-avatar'))")
    expect(component).toContain('initialization.then(() => { renderer?.dispose() })')
    expect(renderer).toContain('CubismWebGLOffscreenManager.getInstance().removeContext(this.#gl)')
  })

  it('stops both actual and recorded output at the interrupt boundary', () => {
    const mirror = read('src/renderer/mirror/App.tsx')
    const media = read('src/renderer/avatar/audio/avatar-media-controller.ts')

    expect(mirror).toMatch(
      /coordinator\.handleActivity\('interrupted'\)[\s\S]*avatarMediaControllerRef\.current\?\.handleActivity\('interrupted'\)/,
    )
    expect(media).toMatch(/activity === 'interrupted'[\s\S]*stopRecorded\(\)/)
  })

  it('routes the recorded-output fixture through the same music ducking boundary', () => {
    const media = read('src/renderer/avatar/audio/avatar-media-controller.ts')

    expect(media).toMatch(/recordedSource = source[\s\S]*ducking\.setSpeechActive\(true\)/)
    expect(media).toMatch(/source\.disconnect\(\)[\s\S]*ducking\.setSpeechActive\(false\)/)
  })

  it('observes actual Realtime underruns without counting local loop boundaries', () => {
    const media = read('src/renderer/avatar/audio/avatar-media-controller.ts')

    expect(media).toContain("output.audioElement.addEventListener('waiting', noteRealtimeUnderrun)")
    expect(media).toContain("output.audioElement.addEventListener('stalled', noteRealtimeUnderrun)")
    expect(media).toContain('atLoopBoundary')
  })

  it('routes managed scene music through an analyser and reports observed output activity', () => {
    const media = read('src/renderer/avatar/audio/avatar-media-controller.ts')

    expect(media).toContain('musicSource.connect(musicAnalyser)')
    expect(media).toContain("emitMusicEvent('avatar_music_analyser_active')")
    expect(media).toContain("emitMusicEvent('avatar_music_analyser_inactive')")
  })
})
