import { describe, expect, it } from 'vitest'
import { analyseBeats, fillOpening, type RhythmFeature } from '../../src/main/dance-beats'
import { dancePose } from '../../src/renderer/avatar/dance-performance'
import { DEFAULT_DANCE, parseDanceCommand, parseDanceFrame, type DanceAnalysis, type DanceFrame } from '../../src/shared/dance-floor'

function features(duration: number, beats: number[], noise = false): RhythmFeature[] {
  return Array.from({ length: duration * 100 }, (_, i) => {
    const t = i / 100, distance = Math.min(...beats.map(b => Math.abs(b - t)))
    const pulse = Math.exp(-((distance / 0.025) ** 2))
    const extra = noise ? Math.exp(-(((t % 0.25 - 0.125) / 0.012) ** 2)) * 0.12 : 0
    return [t, 0.1 + pulse * 0.7, 0.02 + pulse * 0.5, 0.02 + pulse * 0.3, 0.01 + extra + pulse * 0.2]
  })
}
function score(expected: number[], actual: number[]) {
  const hit = expected.filter(t => actual.some(a => Math.abs(a-t) <= 0.05)).length
  return { recall: hit / expected.length, precision: actual.filter(t => expected.some(e => Math.abs(e-t) <= 0.05)).length / actual.length }
}
describe('Dance Floor beat detection and actual-player clock', () => {
  it('finds beats with off-beat high-frequency distractors', () => {
    const expected = Array.from({ length: 44 }, (_, i) => 1 + i * 0.5)
    const result = analyseBeats(features(24, expected, true))
    const measured = score(expected.filter(t => t > 3 && t < 21), result.beats.map(b => b.timeMs / 1000).filter(t => t > 3 && t < 21))
    expect(measured.recall).toBeGreaterThan(0.9); expect(measured.precision).toBeGreaterThan(0.9)
  })
  it('adapts between 100 and 150 BPM instead of holding a single global tempo', () => {
    const slow = Array.from({ length: 28 }, (_, i) => 1 + i * 0.6), fast = Array.from({ length: 40 }, (_, i) => 19 + i * 0.4)
    const result = analyseBeats(features(36, [...slow, ...fast]))
    for (const [start, end, expected] of [[4, 14, slow], [23, 32, fast]] as const) {
      const measured = score(expected.filter(t => t > start && t < end), result.beats.map(b => b.timeMs / 1000).filter(t => t > start && t < end))
      expect(measured.recall).toBeGreaterThan(0.85); expect(measured.precision).toBeGreaterThan(0.85)
    }
  })
  it('does not call constant loudness or silence a musical beat', () => {
    expect(analyseBeats(Array.from({ length: 1000 }, (_, i) => [i/100, 0.8, 0.3, 0.2, 0.1] as RhythmFeature)).beats).toEqual([])
    expect(analyseBeats(Array.from({ length: 1000 }, (_, i) => [i/100, 0, 0, 0, 0] as RhythmFeature)).beats).toEqual([])
  })
  it('starts the opening on the first detected beat\'s grid, so Raven moves as soon as the music plays', () => {
    // The venue track on 2026-12-06: first detected beat at 4.1 s, 469 ms apart.
    const beat = (index: number) => ({ timeMs: 4101 + index * 469, periodMs: 469, strength: 0.6, confidence: 0.7, index })
    const detected = { version: 1 as const, durationMs: 60000, beats: Array.from({ length: 100 }, (_, i) => beat(i)), energy: [], energyStepMs: 100 }
    const filled = fillOpening(detected), added = filled.beats.length - detected.beats.length
    expect(added).toBe(8)
    expect(filled.beats[0]!.timeMs).toBeCloseTo(349, 5)
    for (let i = 1; i < filled.beats.length; i++) {
      expect(filled.beats[i]!.timeMs - filled.beats[i - 1]!.timeMs).toBeCloseTo(469, 5)
      expect(filled.beats[i]!.index).toBe(filled.beats[i - 1]!.index + 1)
    }
    // Every detected beat keeps its gesture: side, accent and phrase repeat every 48 beats.
    expect(filled.beats.slice(added).map(b => [b.timeMs, b.index - 48])).toEqual(detected.beats.map(b => [b.timeMs, b.index]))
    const at = (analysis: DanceAnalysis, positionMs: number) => dancePose({ generation: 1, trackId: 1, positionMs, sentAt: 10000, rate: 1,
      beats: analysis.beats.filter(b => b.timeMs >= positionMs - 1800 && b.timeMs <= positionMs + 2200), energy: 0.4,
      settings: { ...DEFAULT_DANCE }, status: 'playing', reason: 'dance_beat_locked' }, 10000)
    expect(at(detected, 349).synchronized).toBe(false)
    expect(at(filled, 349).parameters.ParamAngleY).toBeLessThan(-8)
    const same = at(detected, 4101).parameters
    for (const [name, value] of Object.entries(at(filled, 4101).parameters)) expect(value).toBeCloseTo(same[name]!, 9)
    expect(parseDanceFrame({ generation: 1, trackId: 1, positionMs: 0, sentAt: 10000, rate: 1, beats: filled.beats.slice(0, 8), energy: 0.4,
      settings: { ...DEFAULT_DANCE }, status: 'playing', reason: 'dance_beat_locked' })).not.toBeNull()
  })
  it('fills at most one analysis window and leaves a beatless or immediate start alone', () => {
    const analysis = (firstMs: number) => ({ version: 1 as const, durationMs: 60000, energy: [], energyStepMs: 100,
      beats: [0, 1, 2].map(index => ({ timeMs: firstMs + index * 500, periodMs: 500, strength: 1, confidence: 1, index })) })
    const late = fillOpening(analysis(30000))
    expect(late.beats.length).toBe(3 + 16)
    expect(late.beats[0]!.timeMs).toBe(22000)
    expect(fillOpening(analysis(300))).toEqual(analysis(300))
    const none = { version: 1 as const, durationMs: 1000, beats: [], energy: [], energyStepMs: 100 }
    expect(fillOpening(none)).toBe(none)
  })
  const frame = (patch: Partial<DanceFrame> = {}): DanceFrame => ({ generation: 1, trackId: 1, positionMs: 900, sentAt: 10000, rate: 1,
    beats: [{ timeMs: 1000, periodMs: 500, strength: 1, confidence: 1, index: 0 }], energy: 1,
    settings: { ...DEFAULT_DANCE }, status: 'playing', reason: 'dance_beat_locked', ...patch })
  it('places the actual head downstroke at the beat within one 60 Hz frame', () => {
    const samples = Array.from({ length: 18 }, (_, i) => dancePose(frame(), 10000 + i * 1000/60))
    const impact = samples.reduce((a, b) => a.parameters.ParamAngleY! < b.parameters.ParamAngleY! ? a : b)
    expect(Math.abs(impact.positionMs - 1000)).toBeLessThanOrEqual(1000 / 60)
    expect(impact.parameters.ParamAngleY).toBeLessThan(-20)
  })
  it('keeps a beat-locked groove between hits, continuous across beats, without moving the nod timing', () => {
    const beats = [0, 1, 2].map(index => ({ timeMs: 1000 + index * 500, periodMs: 500, strength: 1, confidence: 1, index }))
    const at = (positionMs: number) => dancePose(frame({ beats, positionMs, sentAt: 10000 }), 10000)
    // Between the two nods of a group the head and body still lean with the music.
    expect(at(1250).parameters.ParamAngleZ!).toBeGreaterThan(3)
    expect(at(1250).parameters.ParamBodyAngleZ!).toBeLessThan(-1)
    // The lean follows each two-beat group's side and has no jump where the nearest beat switches.
    expect(Math.sign(at(1000).parameters.ParamAngleZ!)).toBe(1)
    expect(Math.sign(at(2000).parameters.ParamAngleZ!)).toBe(-1)
    expect(Math.abs(at(1249).parameters.ParamAngleZ! - at(1251).parameters.ParamAngleZ!)).toBeLessThan(0.5)
    // It stops with the clock.
    expect(dancePose(frame({ beats, rate: 0 }), 10100).parameters.ParamAngleZ).toBe(0)
  })
  it('stops dancing on paused/stalled clocks and cannot free-run after stale IPC', () => {
    for (const pose of [dancePose(frame({ rate: 0 }), 10100), dancePose(frame(), 10500), dancePose(frame({ status: 'idle' }), 10100)]) {
      expect(pose.parameters.ParamAngleY).toBe(0); expect(pose.synchronized).toBe(false)
    }
  })
  it('resets phase on a track/loop discontinuity and applies calibrated visual offset', () => {
    const adjusted = frame({ settings: { ...DEFAULT_DANCE, offsetMs: 100 } })
    expect(dancePose(adjusted, 10000).parameters.ParamAngleY).toBeCloseTo(-24, 1)
    const reset = dancePose(frame({ trackId: 2, positionMs: 0, beats: [], sentAt: 20000 }), 20000)
    expect(reset.beatIndex).toBeNull(); expect(reset.positionMs).toBe(0)
  })
  it('rejects hostile settings and malformed renderer clocks', () => {
    expect(parseDanceFrame(frame())).not.toBeNull()
    expect(parseDanceFrame(frame({ rate: NaN }))).toBeNull()
    expect(parseDanceCommand({ action: 'save', settings: { ...DEFAULT_DANCE, volume: 100 } })).toBeNull()
    expect(parseDanceCommand({ action: 'save', settings: { ...DEFAULT_DANCE, track: '../../secret' } })).toBeNull()
  })
})
