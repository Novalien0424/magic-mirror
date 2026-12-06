import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDanceWelcomeClips, welcomeClipKey } from '../../src/main/dance-welcome-clip'
import { createRealtimeSession, type RealtimeSessionDependencies } from '../../src/renderer/realtime/realtime-session-adapter'
import { createDeterministicRealtimeTransport } from '../../src/renderer/realtime/realtime-transport'
import { encodeWelcomeClip, parseWelcomeClip } from '../../src/shared/dance-welcome-clip'
import type { SessionModelSnapshot } from '../../src/shared/types'

/** Silence, a 1 s tone, silence: what a take looks like around the spoken line. */
const take = (rate = 48000, lead = 0.6, tail = 0.9) => {
  const samples = new Float32Array(Math.round(rate * (lead + 1 + tail)))
  for (let i = 0; i < rate; i++) samples[Math.round(rate * lead) + i] = Math.sin(i / 20) * 0.5
  return samples
}

describe('Dance welcome clip', () => {
  it('cuts the silence around the line and reads back what it wrote', () => {
    const bytes = encodeWelcomeClip(take(), 48000)!, clip = parseWelcomeClip(bytes)!
    expect(clip.sampleRate).toBe(48000)
    // 30 ms before the first audible sample, 200 ms after the last.
    expect(clip.samples.length / 48000).toBeGreaterThan(1.2)
    expect(clip.samples.length / 48000).toBeLessThan(1.25)
    expect(Math.max(...clip.samples)).toBeGreaterThan(0.45)
    expect(clip.samples[0]).toBe(0)
  })
  it('refuses a silent, too short or too long recording', () => {
    expect(encodeWelcomeClip(new Float32Array(48000), 48000)).toBeNull()
    expect(encodeWelcomeClip(new Float32Array(2400).fill(0.5), 48000)).toBeNull()
    expect(encodeWelcomeClip(new Float32Array(48000 * 13).fill(0.5), 48000)).toBeNull()
    expect(encodeWelcomeClip(take(), 44100.5)).toBeNull()
  })
  it('accepts only the exact layout it writes', () => {
    const bytes = encodeWelcomeClip(take(), 24000)!
    expect(parseWelcomeClip(bytes)).not.toBeNull()
    expect(parseWelcomeClip(bytes.slice(0, bytes.length - 2))).toBeNull()
    expect(parseWelcomeClip(Uint8Array.from(bytes, (v, i) => i === 22 ? 2 : v))).toBeNull()
    expect(parseWelcomeClip(Uint8Array.from(bytes, (v, i) => i === 0 ? 0x58 : v))).toBeNull()
    expect(parseWelcomeClip(new Uint8Array(2_000_002))).toBeNull()
    expect(parseWelcomeClip([...bytes])).toBeNull()
    expect(parseWelcomeClip(null)).toBeNull()
  })
})

describe('Dance welcome clip store', () => {
  const directories: string[] = []
  afterEach(async () => { for (const d of directories.splice(0)) await rm(d, { recursive: true, force: true }) })
  const store = async () => { const d = await mkdtemp(join(tmpdir(), 'mm-welcome-')); directories.push(d); return { d: join(d, 'clips'), clips: createDanceWelcomeClips(join(d, 'clips')) } }

  it('keeps one clip: a changed line, voice or persona replaces it', async () => {
    const { d, clips } = await store(), bytes = encodeWelcomeClip(take(), 48000)!
    const first = welcomeClipKey(['zh-TW', 'Ready to Party?', 'model', 'voice-a']), second = welcomeClipKey(['zh-TW', 'Ready to Party?', 'model', 'voice-b'])
    expect(first).toMatch(/^[a-f0-9]{64}$/); expect(second).not.toBe(first)
    expect(await clips.read(first)).toBeUndefined()
    expect(await clips.save(first, bytes)).toBe(true)
    expect(await clips.read(first)).toEqual(bytes)
    expect(await clips.read(second)).toBeUndefined()
    expect(await clips.save(second, bytes)).toBe(true)
    expect(await readdir(d)).toEqual([`${second}.wav`])
    expect(await clips.read(first)).toBeUndefined()
  })
  it('never stores anything that is not a clip and treats a damaged file as missing', async () => {
    const { d, clips } = await store(), bytes = encodeWelcomeClip(take(), 48000)!, key = welcomeClipKey(['a'])
    expect(await clips.save(key, new Uint8Array(500))).toBe(false)
    expect(await clips.save(key, 'RIFF')).toBe(false)
    expect(await clips.save('../outside', bytes)).toBe(false)
    expect(await clips.save(key, bytes)).toBe(true)
    await writeFile(join(d, `${key}.wav`), bytes.slice(0, 1000))
    expect(await clips.read(key)).toBeUndefined()
    expect(await clips.save(key, bytes)).toBe(true)
    expect(await clips.read(key)).toEqual(bytes)
  })
})

describe('Dance welcome take', () => {
  const snapshot: SessionModelSnapshot = Object.freeze({ configVersion: 1, fingerprint: 'f', sdkVersion: '0.20.0', realtimeDialogue: 'm', inputTranscription: 't',
    memoryExtractor: 'x', voice: 'v', turnDetectionProfile: 'semantic-vad-interruptible', reasoningEffort: 'medium', takenAt: '2026-12-06T00:00:00.000Z' })
  function spoken(transcript: string | undefined) {
    const listeners = new Map<string, Array<(...events: unknown[]) => void>>(), sent: Record<string, unknown>[] = []
    const transport = createDeterministicRealtimeTransport()
    vi.spyOn(transport, 'sendEvent').mockImplementation(event => { sent.push(event as Record<string, unknown>) })
    const session = { connect: vi.fn(async () => undefined), interrupt: vi.fn(async () => undefined), close: vi.fn(async () => undefined), sendMessage: vi.fn(),
      updateAgent: vi.fn(async (agent: unknown) => agent), on: vi.fn((name: string, listener: (...events: unknown[]) => void) => { listeners.set(name, [...(listeners.get(name) ?? []), listener]) }) }
    const dependencies: RealtimeSessionDependencies = {
      RealtimeAgent: vi.fn(function (options: { name: string }) { return { name: options.name, options } }) as unknown as RealtimeSessionDependencies['RealtimeAgent'],
      RealtimeSession: vi.fn(function () { return session }) as unknown as RealtimeSessionDependencies['RealtimeSession'], createTransport: () => transport }
    const handle = createRealtimeSession({ preview: true, snapshot, clientSecret: 'secret', mediaStream: {} as MediaStream, audioElement: {} as HTMLAudioElement,
      sessionId: 'dance-1', sessionGeneration: 2, eventSink: vi.fn(), dependencies,
      avatar: { name: 'Raven', personality: 'A sage raven.', speakingStyle: 'Dry.', wakeGreeting: '', sleepFarewell: '' } })
    const event = (value: Record<string, unknown>) => { for (const listener of listeners.get('transport_event') ?? []) listener(value) }
    const finished = vi.fn()
    handle.danceWelcome!('zh-TW', new AbortController().signal, finished)
    const create = sent.find(e => e.type === 'response.create')!.response as { metadata: Record<string, string>; instructions: string }
    expect(create.instructions).toContain('Ready to Party?')
    const response = { id: 'welcome', metadata: create.metadata, status: 'completed' }
    event({ type: 'response.created', response })
    event({ type: 'output_audio_buffer.started', response_id: response.id })
    if (transcript !== undefined) event({ type: 'response.output_audio_transcript.done', response_id: response.id, transcript })
    event({ type: 'response.done', response })
    event({ type: 'output_audio_buffer.stopped', response_id: response.id })
    return { finished, close: () => handle.close('test_complete') }
  }
  it('is exact only when the model said the line once, whatever its punctuation', async () => {
    for (const [transcript, exact] of [['Ready to Party?', true], ['ready to party', true], ['Ready to Party? Ready to Party?', false],
      ['Are you ready to party?', false], ['', false], [undefined, false]] as const) {
      const { finished, close } = spoken(transcript)
      await vi.waitFor(() => expect(finished).toHaveBeenCalledExactlyOnceWith(true, exact))
      await close()
    }
  })
})
