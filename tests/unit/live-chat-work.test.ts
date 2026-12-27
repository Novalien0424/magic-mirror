import { afterEach, describe, expect, it, vi } from 'vitest'
import { createRealtimeSession, type RealtimeSessionDependencies } from '../../src/renderer/realtime/realtime-session-adapter'
import { createDeterministicRealtimeTransport } from '../../src/renderer/realtime/realtime-transport'
import { LIVE_PROMPTS } from '../../src/shared/live-prompts'
import { LIVE_CONFIG } from '../../src/shared/live-config'
import type { MediaSkillRequest } from '../../src/shared/media-skill'
import type { MediaDiscoveryReply } from '../../src/shared/media-discovery'
import type { ImageSkillRequest } from '../../src/shared/image-skill'
import type { YoutubeSearchReply } from '../../src/shared/youtube-search'
import type { SessionModelSnapshot } from '../../src/shared/types'

const candidate = 'https://www.youtube.com/watch?v=M7lc1UVf-VE'
const outsideCandidate = 'https://www.youtube.com/watch?v=abcdefghijk'
const play = { kind: 'video', mode: 'once', url: candidate }

function fixture() {
  vi.useFakeTimers()
  const listeners = new Map<string, Array<(event: unknown) => void>>()
  const send: Array<Record<string, any>> = []
  const channel = {
    readyState: 'open',
    onmessage: (_message: { data: string }) => {},
    close: vi.fn(),
    send: (message: string) => {
      const event = JSON.parse(message)
      send.push(event)
      if (event.type.endsWith('.append')) queueMicrotask(() => receive({
        type: event.type + 'ed', client_event_id: event.event_id,
      }))
      if (event.type === 'session.close') queueMicrotask(() => receive({ type: 'session.closed' }))
    },
  }
  const receive = (event: unknown) => channel.onmessage({ data: JSON.stringify(event) })
  const track = { enabled: true, stop: vi.fn(), clone: () => ({ enabled: true, stop: vi.fn() }) }
  const Stream = class {
    constructor(readonly tracks: unknown[]) {}
    getAudioTracks() { return this.tracks }
  }
  let speak!: (active: boolean) => void
  const peer = {
    ontrack: (_event: unknown) => {},
    addTrack: vi.fn(() => ({})),
    close: vi.fn(),
    createDataChannel: () => channel,
    iceGatheringState: 'complete',
    localDescription: { sdp: 'synthetic' },
    createOffer: async () => ({ sdp: 'synthetic' }),
    setLocalDescription: vi.fn(),
    setRemoteDescription: async () => {
      receive({ type: 'session.started', session: { model: LIVE_CONFIG.model } })
      peer.ontrack({ track: { kind: 'audio' } })
    },
  }
  vi.stubGlobal('MediaStream', Stream)
  vi.stubGlobal('RTCPeerConnection', vi.fn(function () { return peer }))
  const transport = createDeterministicRealtimeTransport()
  vi.spyOn(transport, 'sendEvent').mockImplementation(() => {})
  const mini = {
    on: (name: string, fn: (event: unknown) => void) => {
      const list = listeners.get(name) ?? []
      list.push(fn)
      listeners.set(name, list)
    },
    connect: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    sendMessage: vi.fn(),
    interrupt: vi.fn(async () => undefined),
  }
  const dependencies: RealtimeSessionDependencies = {
    RealtimeAgent: vi.fn(function () { return { name: 'synthetic' } }) as unknown as RealtimeSessionDependencies['RealtimeAgent'],
    RealtimeSession: vi.fn(function () { return mini }) as unknown as RealtimeSessionDependencies['RealtimeSession'],
    createTransport: () => transport,
  }
  const snapshot: SessionModelSnapshot = {
    configVersion: 1, fingerprint: 'synthetic', sdkVersion: '0.20.0', realtimeDialogue: LIVE_CONFIG.model,
    inputTranscription: 'synthetic', memoryExtractor: 'synthetic', voice: 'cedar',
    turnDetectionProfile: 'server-vad-noisy', reasoningEffort: 'medium', takenAt: '2026-12-20T00:00:00Z',
  }
  let resolveSearch!: (result: YoutubeSearchReply) => void
  const searchReply = new Promise<YoutubeSearchReply>(resolve => { resolveSearch = resolve })
  const onSearchYoutube = vi.fn(() => searchReply)
  const onMediaRequest = vi.fn(async (_request: MediaSkillRequest) => 'accepted' as const)
  const onImageRequest = vi.fn(async (_request: ImageSkillRequest) => ({ status: 'accepted' as const, code: _request.action === 'dismiss' ? 'image_dismissed' : 'image_started' }))
  const onFindMedia = vi.fn(async (_request: {query: string}): Promise<MediaDiscoveryReply> => ({
    status: 'accepted' as const, code: 'media_discovery_no_match' as const, resources: [], total: 0,
  }))
  const handle = createRealtimeSession({
    snapshot, clientSecret: 'synthetic', mediaStream: new Stream([track]) as unknown as MediaStream,
    audioElement: {} as HTMLAudioElement, sessionId: 'synthetic-chat', sessionGeneration: 1,
    eventSink: vi.fn(), dependencies,
    openLiveSession: async () => ({ ok: true, sdp: 'synthetic' }),
    attachLive: (_stream, _enabled, speaking) => { speak = speaking; return () => {} },
    onImageRequest,
    onSearchYoutube, onMediaRequest, onFindMedia,
    onMemoryInput: async () => ({ status: 'accepted', code: 'memory_input_recorded' }),
  })
  const emit = (event: unknown) => {
    for (const fn of listeners.get('transport_event') ?? []) fn(event)
  }
  const tick = (ms = 20) => vi.advanceTimersByTimeAsync(ms)
  const turn = async (item_id: string, transcript?: string) => {
    emit({ type: 'input_audio_buffer.speech_started', item_id })
    if (transcript !== undefined) {
      emit({ type: 'input_audio_buffer.speech_stopped', item_id })
      emit({ type: 'input_audio_buffer.committed', item_id })
      emit({ type: 'conversation.item.input_audio_transcription.completed', item_id, transcript })
    }
    await tick()
  }
  const begin = (id: string) => receive({ type: 'session.delegation.created', delegation: { id, target: 'responses' } })
  const reply = async (delegation_id: string, id: string, tool?: { name: string; args: unknown }) => {
    const nested = (event: unknown) => receive({ type: 'response.event', delegation_id, event })
    nested({ type: 'response.created', response: { id } })
    if (tool) nested({ type: 'response.output_item.done', item: {
      type: 'function_call', status: 'completed', name: tool.name, call_id: 'call-' + id, arguments: JSON.stringify(tool.args),
    } })
    nested({ type: 'response.completed', response: { id, status: 'completed' } })
    await tick()
  }
  const result = (id: string) => {
    const output = send.find(event => event.item?.call_id === 'call-' + id)?.item?.output
    return typeof output === 'string' ? JSON.parse(output)?.status : undefined
  }
  const completeSearch = async () => {
    resolveSearch({ status: 'accepted', code: 'youtube_search_results',
      videos: [{ url: candidate, title: 'Fixture countdown', channel: 'Fixture' }] })
    await tick()
  }
  const beginSearch = async () => {
    await handle.connect()
    await turn('original', 'Please play a ten second countdown timer video on YouTube.')
    begin('original-work')
    await reply('original-work', 'original-search', { name: 'search_youtube', args: { query: '10 second countdown' } })
    expect(onSearchYoutube).toHaveBeenCalledOnce()
    expect(onFindMedia).not.toHaveBeenCalled()
    expect(onMediaRequest).not.toHaveBeenCalled()
  }
  const playOriginal = () => reply('original-work', 'original-play', { name: 'play_youtube', args: play })
  const playRequests = () => onMediaRequest.mock.calls.map(([request]) => request)
    .filter(request => request.action === 'play_youtube' || request.action === 'play')
  const close = async () => {
    const closing = handle.close('manual_stop')
    await tick()
    await closing
  }
  return { emit, turn, begin, reply, result, completeSearch, beginSearch, playOriginal, playRequests, onSearchYoutube, tick, close, send,
    handle, onFindMedia, onImageRequest, speak: (active: boolean) => speak(active) }
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe('Mirror Chat live work during room speech', () => {
  it('keeps the original authorization and candidates when other people talk before the first tool is called', async () => {
    const f = fixture()
    try {
      await f.handle.connect()
      await f.turn('original', 'Please play a ten second countdown timer video on YouTube.')
      f.begin('original-work')
      await f.turn('later', 'Okay.')
      await f.reply('original-work', 'original-search', { name: 'search_youtube', args: { query: '10 second countdown' } })
      await f.completeSearch()
      expect(f.result('original-search')).toBe('accepted')
      await f.playOriginal()
      expect(f.playRequests()).toEqual([{ action: 'play_youtube', ...play }])
    } finally { await f.close() }
  })

  it('cannot borrow the next speaker’s online permission for a local request', async () => {
    const f = fixture()
    try {
      await f.handle.connect()
      await f.turn('original', 'Play rain.')
      f.begin('original-work')
      await f.turn('later', 'Please play a video on YouTube.')
      await f.reply('original-work', 'original-search', { name: 'search_youtube', args: { query: 'rain' } })
      expect(f.onSearchYoutube).not.toHaveBeenCalled()
      // The local miss retries the visitor's original literal clue.
      expect(f.onFindMedia.mock.calls.map(([r]) => r.query)).toEqual(['rain', 'Play rain.'])
    } finally { await f.close() }
  })

  it('keeps a verified local selection through several voices', async () => {
    const f = fixture()
    try {
      f.onFindMedia.mockResolvedValue({ status: 'accepted', code: 'media_discovery_matches', total: 1,
        resources: [{ kind: 'music', assetId: 'fixture-rain', name: 'Rain', aliases: [] }] })
      await f.handle.connect()
      await f.turn('original', 'Play rain.')
      f.begin('original-work')
      await f.reply('original-work', 'local', { name: 'find_media', args: { query: 'rain', kind: 'music' } })
      await f.turn('later', 'Okay.')
      await f.turn('more', 'Are you coming?')
      const args = { kind: 'music', assetId: 'fixture-rain', mode: 'once' }
      await f.reply('original-work', 'local-play', { name: 'play_media', args })
      expect(f.playRequests()).toEqual([{ action: 'play', ...args }])
    } finally { await f.close() }
  })

  it('waits for Raven to finish speaking before starting the requested video', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.completeSearch()
      f.speak(true)
      await f.playOriginal()
      await f.tick(800)
      expect(f.playRequests()).toEqual([])
      f.speak(false)
      await f.tick(100)
      expect(f.playRequests()).toHaveLength(1)
    } finally { await f.close() }
  })

  it('gives a single delayed progress update, then recovers an unanswered play continuation once', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      const cues = () => f.send.filter(e => e.type === 'session.commentary.append').length
      await f.tick(1500)
      expect(cues()).toBe(1)
      await f.tick(7000)
      expect(cues()).toBe(2)
      await f.completeSearch()
      await f.turn('more', 'Are you coming?')
      await f.tick(12100)
      await f.playOriginal()
      expect(f.playRequests()).toEqual([{ action: 'play_youtube', ...play }])
      expect(cues()).toBe(2)
    } finally { await f.close() }
  })

  it('an exact stop cancels the scheduled play even during the natural speech tail', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.completeSearch()
      f.speak(true)
      await f.playOriginal()
      await f.turn('stop', '停止播放。')
      f.speak(false)
      await f.tick(15000)
      expect(f.playRequests()).toEqual([])
    } finally { await f.close() }
  })

  it('rejects a changed video URL and never grants the next speaker a second search on the first delegation', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.completeSearch()
      await f.turn('other', 'Please play a different video on YouTube.')
      await f.reply('original-work', 'changed', { name: 'play_youtube', args: { ...play, url: outsideCandidate } })
      await f.reply('other-work', 'replace', { name: 'search_youtube', args: { query: 'different search' } })
      await f.tick(12500)
      expect(f.onSearchYoutube).toHaveBeenCalledOnce()
      expect(f.playRequests()).toEqual([{ action: 'play_youtube', ...play }])
    } finally { await f.close() }
  })

  it('expires an unresponsive lookup and ignores late success', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.tick(46000)
      await f.completeSearch()
      await f.playOriginal()
      await f.tick(13000)
      expect(f.playRequests()).toEqual([])
    } finally { await f.close() }
  })

  it.each(['取消這張圖！', 'Cancel the picture.', '不要畫了'])('accepts %s once for a pending picture only', async stop => {
    const f = fixture()
    try {
      await f.handle.connect()
      await f.turn('original', 'Draw a fox.')
      f.begin('picture')
      await f.reply('picture', 'create', { name: 'create_image', args: { prompt: 'Fox', source: 'description', picture: 'portrait', language: 'zh' } })
      await f.turn('quote', '「取消這張圖」')
      await f.turn('negated', 'Do not cancel the picture.')
      await f.turn('generic', 'Stop.')
      f.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'quote', transcript: stop })
      expect(f.onImageRequest).toHaveBeenCalledOnce()
      await f.turn('stop', stop)
      f.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'stop', transcript: stop })
      await f.turn('later', stop)
      await f.tick(16000)
      expect(f.onImageRequest).toHaveBeenCalledTimes(2)
      expect(f.onImageRequest.mock.calls[1]?.[0]).toEqual({ action: 'dismiss' })
      expect(f.send.filter(e => e.type === 'session.commentary.append')).toHaveLength(0)
    } finally { await f.close() }
  })

  it('accepts a stop during replacement preflight and never re-arms a cancelled request on late success', async () => {
    const f = fixture()
    let finish!: () => void
    f.onImageRequest.mockImplementationOnce(() => new Promise(resolve => {
      finish = () => resolve({ status: 'accepted', code: 'image_started' })
    }))
    try {
      await f.handle.connect()
      await f.turn('new', 'Draw a fox.')
      f.begin('picture')
      await f.reply('picture', 'create', { name: 'create_image', args: { prompt: 'Fox', source: 'description', picture: 'portrait', language: 'zh' } })
      f.handle.imageEvent!({ event: 'closed', id: 'previous' }, { realtimeSessionId: 'synthetic-chat', sessionGeneration: 1 })
      await f.turn('cancel', '停止畫圖')
      expect(f.onImageRequest.mock.calls[1]?.[0]).toEqual({ action: 'dismiss' })
      finish()
      await f.tick(16000)
      expect(f.send.some(e => e.type === 'session.commentary.append')).toBe(false)
      await f.turn('cancel-again', '停止畫圖')
      expect(f.onImageRequest).toHaveBeenCalledTimes(2)
    } finally { await f.close() }
  })

  it('keeps a suggested change conversational until a new request after the reveal', async () => {
    const f = fixture()
    try {
      await f.handle.connect()
      await f.turn('original', 'Draw a fox.')
      f.begin('picture')
      await f.reply('picture', 'create', { name: 'create_image', args: { prompt: 'Fox', source: 'description', picture: 'portrait', language: 'zh' } })
      const edit = { name: 'edit_image', args: { prompt: 'White fox', language: 'zh' } }
      await f.turn('revision', 'Actually, a white one.')
      f.begin('change')
      await f.reply('change', 'update', edit)
      expect(f.onImageRequest).toHaveBeenCalledOnce()
      expect(f.send.filter(e => e.type === 'session.thinking.append').map(e => e.content).join('')).toContain(LIVE_PROMPTS.imageChangePending)
      f.handle.imageEvent!({ event: 'ready', id: 'draw', imageUrl: 'magic-mirror-media://image-skill/fixture', language: 'zh' },
        { realtimeSessionId: 'synthetic-chat', sessionGeneration: 1 })
      await f.tick()
      expect(f.onImageRequest).toHaveBeenCalledOnce()
      await f.turn('request', 'Now apply that change.')
      f.begin('apply')
      await f.reply('apply', 'updated', edit)
      expect(f.onImageRequest.mock.calls[1]?.[0]).toMatchObject({ action: 'edit', prompt: 'White fox' })
    } finally { await f.close() }
  })

  it('gives one progress update for a long image request without starting another job', async () => {
    const f = fixture()
    try {
      await f.handle.connect()
      await f.turn('original', 'Draw a fox.')
      f.begin('picture')
      await f.reply('picture', 'create', { name: 'create_image', args: { prompt: 'Fox', source: 'description', picture: 'portrait', language: 'zh' } })
      await f.turn('other', 'Okay.')
      await f.tick(31000)
      expect(f.send.filter(e => e.type === 'session.commentary.append')).toHaveLength(1)
      expect(f.onImageRequest).toHaveBeenCalledOnce()
    } finally { await f.close() }
  })

  it('protects a pending picture from later dismissal and playback, and stops reminders on image completion', async () => {
    const f = fixture()
    try {
      await f.handle.connect()
      await f.turn('original', 'Draw a fox.')
      f.begin('picture')
      await f.reply('picture', 'create', { name: 'create_image', args: { prompt: 'Fox', source: 'description', picture: 'portrait', language: 'zh' } })
      expect(f.result('create')).toBe('accepted')
      await f.turn('other', 'Play something else on YouTube.')
      f.begin('other-work')
      await f.reply('other-work', 'dismiss', { name: 'dismiss_image', args: {} })
      await f.reply('other-work', 'other-search', { name: 'search_youtube', args: { query: 'different video' } })
      expect(f.onImageRequest).toHaveBeenCalledOnce()
      expect(f.onSearchYoutube).not.toHaveBeenCalled()
      f.handle.imageEvent!({ event: 'ready', id: 'draw', imageUrl: 'magic-mirror-media://image-skill/fixture', language: 'zh' },
        { realtimeSessionId: 'synthetic-chat', sessionGeneration: 1 })
      await f.tick(16000)
      expect(f.send.some(e => e.type === 'session.commentary.append')).toBe(false)
    } finally { await f.close() }
  })
  it.each([
    ['noise onset', undefined],
    ['unrelated speech', 'What time are we meeting?'],
    ['acknowledgment', 'Okay.'],
    ['quoted stop', '不要停止播放'],
  ] as const)('preserves original search and playback through %s', async (_interruption, speech) => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.turn('later', speech)
      await f.completeSearch()
      expect(f.result('original-search')).toBe('accepted')
      await f.playOriginal()
      await f.tick(600)
      expect(f.playRequests()).toEqual([{ action: 'play_youtube', ...play }])
    } finally { await f.close() }
  })

  it('does not allow another speaker to replace or replay the active media request', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.turn('other', 'Please play another video on YouTube.')
      f.begin('other-work')
      await f.reply('other-work', 'other-search', { name: 'search_youtube', args: { query: 'different search' } })
      await f.completeSearch()
      expect(f.result('original-search')).toBe('accepted')
      expect(f.onSearchYoutube).toHaveBeenCalledOnce()
      await f.reply('other-work', 'other-play', { name: 'play_youtube', args: { ...play, url: outsideCandidate } })
      expect(f.playRequests()).toEqual([])
      await f.playOriginal()
      await f.playOriginal() // duplicate response/call
      await f.tick(600)
      expect(f.playRequests()).toEqual([{ action: 'play_youtube', ...play }])
    } finally { await f.close() }
  })

  it('unrelated response completion cannot start pending playback', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.completeSearch()
      expect(f.result('original-search')).toBe('accepted')
      await f.turn('later', 'How are you?')
      f.begin('other-work')
      await f.reply('other-work', 'other-finished')
      await f.tick(600)
      expect(f.playRequests()).toEqual([])
      await f.playOriginal()
      await f.tick(600)
      expect(f.playRequests()).toEqual([{ action: 'play_youtube', ...play }])
    } finally { await f.close() }
  })

  it('exact stop before the lookup result blocks original playback', async () => {
    const f = fixture()
    try {
      await f.beginSearch()
      await f.turn('stop', '停止播放')
      await f.completeSearch()
      await f.playOriginal()
      await f.tick(600)
      expect(f.playRequests()).toEqual([])
    } finally { await f.close() }
  })

  it('session close during the lookup blocks all original playback', async () => {
    const f = fixture()
    await f.beginSearch()
    await f.close()
    await f.completeSearch()
    await f.playOriginal()
    await f.tick(600)
    expect(f.playRequests()).toEqual([])
  })
})
