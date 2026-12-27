import { describe, expect, it, vi } from "vitest";
import { buildAvatarPrompt, SLEEP_TOOL_DESCRIPTION } from '../../src/shared/avatar-prompt';
import { isBackgroundResult } from '@openai/agents/realtime';
import { buildSpeechResponse, REALTIME_PROMPTS } from '../../src/shared/realtime-prompts';
import { LIVE_CONFIG } from '../../src/shared/live-config';

import {
  createRealtimeSession,
  type CreateRealtimeSessionInput,
  type RealtimeSessionDependencies,
} from "../../src/renderer/realtime/realtime-session-adapter";
import { createDeterministicRealtimeTransport } from "../../src/renderer/realtime/realtime-transport";
import type { RealtimeMetadataEvent } from "../../src/shared/realtime-events";
import type { SessionModelSnapshot } from "../../src/shared/types";

type SessionEventListener = (...events: unknown[]) => void;

type AdapterProbe = {
  agentConstructorCalls: unknown[][];
  constructorCalls: unknown[][];
  connect: ReturnType<typeof vi.fn>;
  interrupt: ReturnType<typeof vi.fn>;
  close: ReturnType<typeof vi.fn>;
  sendMessage: ReturnType<typeof vi.fn>;
  addImage: ReturnType<typeof vi.fn>;
  sendEvent: ReturnType<typeof vi.fn>;
  languageHints: ReturnType<typeof vi.fn>;
  emit: (eventName: string, ...events: unknown[]) => void;
  dependencies: RealtimeSessionDependencies;
};

function makeAdapterProbe(): AdapterProbe {
  const listeners = new Map<string, SessionEventListener[]>();
  const agentConstructorCalls: unknown[][] = [];
  const constructorCalls: unknown[][] = [];
  const connect = vi.fn(async (..._args: unknown[]) => undefined);
  const interrupt = vi.fn(async (..._args: unknown[]) => undefined);
  const close = vi.fn(async (..._args: unknown[]) => undefined);
  const sendMessage = vi.fn((..._args: unknown[]) => undefined);
  const addImage = vi.fn();
  const transport = createDeterministicRealtimeTransport();
  vi.spyOn(transport, 'sendMessage').mockImplementation(sendMessage);
  // The connect-time default reply-language hint is asserted in its own test; the others
  // count application events.
  const languageHints = vi.fn();
  const sendEvent = vi.fn();
  vi.spyOn(transport, 'sendEvent').mockImplementation(event => {
    const item = (event as { item?: { id?: string }; item_id?: string });
    if (item.item?.id === 'mirror_language_1' || item.item_id === 'mirror_language_1') { languageHints(event); return; }
    sendEvent(event);
  });
  vi.spyOn(transport, 'requestResponse').mockImplementation(response => transport.sendEvent({ type: 'response.create', response }));
  const fakeSession = {
    addImage,
    connect,
    interrupt,
    close,
    sendMessage,
    on: vi.fn((eventName: string, listener: SessionEventListener) => {
      const eventListeners = listeners.get(eventName) ?? [];
      eventListeners.push(listener);
      listeners.set(eventName, eventListeners);
    }),
  };
  const RealtimeSession = vi.fn(function (...args: unknown[]) {
    constructorCalls.push(args);
    return fakeSession;
  });
  const RealtimeAgent = vi.fn(function (...args: unknown[]) {
    agentConstructorCalls.push(args);
    return { name: "magic-mirror-realtime" };
  });

  return {
    addImage,
    agentConstructorCalls,
    constructorCalls,
    connect,
    interrupt,
    close,
    sendMessage,
    emit: (eventName, ...events) => {
      for (const listener of listeners.get(eventName) ?? []) listener(...events);
    },
    sendEvent,
    languageHints,
    dependencies: {
      RealtimeAgent: RealtimeAgent as unknown as RealtimeSessionDependencies["RealtimeAgent"],
      RealtimeSession: RealtimeSession as unknown as RealtimeSessionDependencies["RealtimeSession"],
      createTransport: () => transport,
    },
  };
}

function makeSnapshot(): SessionModelSnapshot {
  return Object.freeze({
    configVersion: 1,
    fingerprint: "snapshot-fingerprint",
    sdkVersion: "0.20.0",
    realtimeDialogue: "configured-realtime-model",
    inputTranscription: "configured-transcription-model",
    memoryExtractor: "configured-memory-model",
    voice: "configured-voice",
    turnDetectionProfile: "semantic-vad-interruptible",
    reasoningEffort: "medium",
    takenAt: "2026-08-21T00:00:00.000Z",
  });
}

function makeSessionInput(
  snapshot: SessionModelSnapshot,
  eventSink: (event: RealtimeMetadataEvent) => void,
  probe: AdapterProbe,
): CreateRealtimeSessionInput {
  return {
    snapshot,
    clientSecret: "opaque-transient-input",
    mediaStream: {} as MediaStream,
    audioElement: {} as HTMLAudioElement,
    sessionId: "session-a",
    eventSink,
    dependencies: probe.dependencies,
  };
}

function adapterTool(probe: AdapterProbe, name: string) {
  const agent = probe.agentConstructorCalls[0]![0] as { tools: { name: string; invoke(context: unknown, input: string): Promise<unknown> }[] };
  return agent.tools.find(tool => tool.name === name)!;
}
function commitTurn(probe: AdapterProbe, itemId: string) {
  probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: itemId });
  probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: itemId });
}
const cameraPermit = { status: 'accepted' as const, code: 'image_camera_requested', runId: 'camera-request' };
const cameraSnapshot = { dataUrl: 'data:image/jpeg;base64,/9j/2Q==', width: 1920, height: 1080 };
const cameraResponse = expect.objectContaining({ type: 'response.create',
  response: expect.objectContaining({ metadata: expect.objectContaining({ mirror_image: 'camera' }), tool_choice: 'none' }),
});

describe("RealtimeSession adapter", () => {
  it.each([['停止播放', true], ['停止播放！', true], ['不要停止播放', false], ['「停止播放」', false], ['請停止播放然後聊天', false]])('owns only the whole media-stop command: %s', async (transcript, matched) => {
    const probe = makeAdapterProbe(), onMediaRequest = vi.fn(async () => 'accepted' as const)
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onMediaRequest })
    handle.setMediaPlayback!(true)
    const event = { type: 'conversation.item.input_audio_transcription.completed', item_id: 'stop', transcript }
    probe.emit('transport_event', event); probe.emit('transport_event', event)
    await Promise.resolve()
    expect(onMediaRequest).toHaveBeenCalledTimes(matched ? 1 : 0)
    if (matched) expect(onMediaRequest).toHaveBeenCalledWith({ action: 'stop' }, expect.any(Object))
    await handle.close('manual_stop')
  })
  it('classifies asynchronous scene controls before language and memory completion', async () => {
    const probe = makeAdapterProbe(), onMemoryInput = vi.fn(async (_phase: string) => ({ status: 'accepted' as const, code: 'memory_control_excluded' }))
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onMemoryInput })
    handle.onInputTranscriptCompleted!(async ({ itemId }) => { await Promise.resolve(); handle.claimControlTurn!(itemId) })
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'control' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'control', transcript: 'Please stop the scene.' })
    await vi.waitFor(() => expect(onMemoryInput).toHaveBeenCalledWith('complete', 'control', 'Please stop the scene.', expect.any(Object)))
    const phases = onMemoryInput.mock.calls.map(call => call[0])
    expect(phases.indexOf('control')).toBeLessThan(phases.indexOf('complete'))
    expect(probe.sendEvent.mock.calls.some(([event]) => event.item?.id?.startsWith('mirror_language'))).toBe(false)
    await handle.close('manual_stop')
  })
  it('does not send an online query when the source constraint has no final transcript', async () => {
    vi.useFakeTimers()
    const probe = makeAdapterProbe(), search = vi.fn()
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code: 'media_discovery_no_match', resources: [], total: 0 }))
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onSearchYoutube: search, onFindMedia })
    try {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'unfinished' })
      const tool = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'search_youtube')
      const pending = tool.invoke({}, '{"query":"synthetic song"}')
      await vi.advanceTimersByTimeAsync(3002)
      expect(await pending).toMatchObject({ code: 'media_source_unconfirmed', next: REALTIME_PROMPTS.mediaNoMatch })
      expect(search).not.toHaveBeenCalled()
    } finally { await handle.close('manual_stop'); vi.useRealTimers() }
  })
  it('shows working only for pending searches and ignores completion from an interrupted turn', async () => {
    const probe = makeAdapterProbe(), activity = vi.fn()
    let finish!: (value: any) => void
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onAudioActivity: activity,
      onSearchYoutube: () => new Promise(resolve => { finish = resolve }) })
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'youtube', transcript: '在雲上找找雨聲' })
    const search = tools.find(t => t.name === 'search_youtube')
    const first = search.invoke({}, '{"query":"rain"}')
    await Promise.resolve()
    await vi.waitFor(() => expect(activity).toHaveBeenLastCalledWith('tool_started'))
    finish({ status: 'accepted', code: 'youtube_search_results', videos: [] })
    await first
    expect(activity).toHaveBeenLastCalledWith('tool_finished')
    const second = search.invoke({}, '{"query":"rain"}')
    await vi.waitFor(() => expect(activity).toHaveBeenLastCalledWith('tool_started'))
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' })
    activity.mockClear()
    finish({ status: 'accepted', code: 'youtube_search_results', videos: [] })
    await second
    expect(activity).not.toHaveBeenCalledWith('tool_finished')
    await handle.close('manual_stop')
  })
  it('keeps a phrase-less search local, reuses the same turn query, and goes online only after the phrase', async () => {
    const probe = makeAdapterProbe(), order: string[] = []
    const onFindMedia = vi.fn(async () => { order.push('local'); return { status: 'accepted' as const, code: 'media_discovery_no_match', resources: [], total: 0 } })
    const onSearchYoutube = vi.fn(async () => { order.push('youtube'); return { status: 'accepted' as const, code: 'youtube_search_results' as const, videos: [] } })
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFindMedia, onSearchYoutube })
    try {
      const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools
      const search = tools.find(t => t.name === 'search_youtube')
      const restricted = await search.invoke({}, '{"query":"Rain"}')
      expect(restricted).toMatchObject({ status: 'rejected', code: 'media_source_restricted', media: { code: 'media_discovery_no_match' }, next: REALTIME_PROMPTS.mediaNoMatch })
      expect(restricted).not.toHaveProperty('youtube')
      await search.invoke({}, '{"query":" rain "}')
      expect(onFindMedia).toHaveBeenCalledOnce()
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' })
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'next', transcript: 'Play Rain again.' })
      await search.invoke({}, '{"query":"Rain"}')
      expect(onFindMedia).toHaveBeenCalledTimes(3)
      expect(onFindMedia).toHaveBeenLastCalledWith({ query: 'Play Rain again.', kind: 'all' }, expect.any(Object))
      expect(onSearchYoutube).not.toHaveBeenCalled()
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'cloud' })
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'cloud', transcript: '在雲上找找 Rain' })
      expect(await search.invoke({}, '{"query":"Rain"}')).toMatchObject({ youtube: { status: 'accepted' } })
      expect(order).toEqual(['local', 'local', 'local', 'youtube'])
    } finally { await handle.close('manual_stop') }
  })
  it.each(['match', 'failure'])('keeps an implicit search local after a local %s', async outcome => {
    const probe = makeAdapterProbe(), onSearchYoutube = vi.fn()
    const media = outcome === 'match'
      ? { status: 'accepted' as const, code: 'media_discovery_matches', resources: [{ kind: 'music' as const, assetId: 'fixture-rain', name: 'Rain', aliases: [] }], total: 1 }
      : { status: 'failed' as const, code: 'media_discovery_unavailable', resources: [], total: 0 }
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFindMedia: async () => media, onSearchYoutube })
    try {
      const search = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'search_youtube')
      expect(await search.invoke({}, '{"query":"Rain"}')).toMatchObject({ media,
        code: outcome === 'match' ? 'media_discovery_results' : 'media_discovery_unavailable', next: outcome === 'match' ? 'play_media' : 'explain' })
      expect(onSearchYoutube).not.toHaveBeenCalled()
    } finally { await handle.close('manual_stop') }
  })
  it('does not continue a pending local fallback after the visitor starts another turn', async () => {
    const probe = makeAdapterProbe(), onSearchYoutube = vi.fn()
    let finish!: (value: any) => void
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFindMedia: () => new Promise(resolve => { finish = resolve }), onSearchYoutube })
    try {
      const search = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'search_youtube')
      const pending = search.invoke({}, '{"query":"Rain"}')
      await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' })
      finish({ status: 'accepted', code: 'media_discovery_no_match', resources: [], total: 0 })
      await pending
      expect(onSearchYoutube).not.toHaveBeenCalled()
    } finally { await handle.close('manual_stop') }
  })
  it('mutes local output synchronously before an application interrupt reaches WebRTC', async () => {
    const probe = makeAdapterProbe(), order: string[] = [];
    let complete!: () => void;
    probe.interrupt.mockImplementation(() => { order.push('transport'); return new Promise<void>(resolve => { complete = resolve }) });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe),
      onAudioActivity: activity => { if (activity === 'interrupted') order.push('local') } });
    const pending = handle.interrupt();
    expect(order).toEqual(['local', 'transport']);
    complete(); await pending;
    await handle.close('manual_stop');
  });
  it('finds and displays local pictures but never suggests YouTube for a missing picture', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn()
    const picture = { kind: 'image' as const, assetId: 'night-sky', name: '星河夜空', aliases: [] }
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code: 'media_discovery_phonetic', resources: [picture], total: 1 }))
    const onMediaRequest = vi.fn(async () => 'accepted' as const)
    const onSearchYoutube = vi.fn(async () => ({ status: 'accepted' as const, code: 'youtube_search_results' as const, videos: [] }))
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onFindMedia, onMediaRequest, onSearchYoutube })
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools
    const find = () => tools.find(t => t.name === 'find_media').invoke({}, '{"query":"欣河夜空","kind":"image"}')
    expect(await find()).toMatchObject({ media: { code: 'media_discovery_phonetic', resources: [picture] } })
    expect(onFindMedia).toHaveBeenLastCalledWith({ query: '欣河夜空', kind: 'image' }, { realtimeSessionId: 'session-a', sessionGeneration: expect.any(Number) })
    await tools.find(t => t.name === 'play_media').invoke({}, '{"kind":"image","assetId":"night-sky","mode":"once"}')
    expect(onMediaRequest).toHaveBeenCalledExactlyOnceWith({ action: 'play', kind: 'image', assetId: 'night-sky', mode: 'once' }, { realtimeSessionId: 'session-a', sessionGeneration: expect.any(Number) })
    onFindMedia.mockResolvedValue({ status: 'accepted', code: 'media_discovery_no_match', resources: [], total: 0 })
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'picture-cloud' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'picture-cloud', transcript: '在雲上找找星河夜空的圖片' })
    expect(await find()).toMatchObject({ next: REALTIME_PROMPTS.mediaNoMatch })
    expect(onSearchYoutube).not.toHaveBeenCalled()
    await handle.close('manual_stop')
  })
  it('blocks same-turn ambiguous playback, refines a later clue and consumes the selection', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn()
    const resources = ['piano', 'strings'].map(assetId => ({ kind: 'music' as const, assetId, name: assetId, aliases: [] }))
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code: 'media_discovery_ambiguous', resources, total: 2 }))
    const onMediaRequest = vi.fn(async () => 'accepted' as const)
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onFindMedia, onMediaRequest })
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools
    const find = tools.find(t => t.name === 'find_media'), play = tools.find(t => t.name === 'play_media')
    try {
      expect(await find.invoke({}, JSON.stringify({ query: 'Night', kind: 'music', context: 'new' }))).toMatchObject({ next: 'ask' })
      expect(await play.invoke({}, '{"kind":"music","assetId":"piano","mode":"once"}')).toMatchObject({ code: 'media_selection_required' })
      expect(onMediaRequest).not.toHaveBeenCalled()
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'version-choice' })
      onFindMedia.mockResolvedValue({ status: 'accepted', code: 'media_discovery_phonetic', resources: [resources[0]!], total: 1 })
      expect(await find.invoke({}, JSON.stringify({ query: 'piano', kind: 'all', context: 'refine' }))).toMatchObject({ next: 'play_media', media: { total: 1 } })
      expect(onFindMedia).toHaveBeenLastCalledWith({ query: 'piano', kind: 'music' }, expect.anything())
      expect(await play.invoke({}, '{"kind":"music","assetId":"invented","mode":"once"}')).toMatchObject({ code: 'media_selection_required', next: 'find_media' })
      await play.invoke({}, '{"kind":"music","assetId":"piano","mode":"once"}')
      expect(onMediaRequest).toHaveBeenCalledTimes(1)
      await play.invoke({}, '{"kind":"music","assetId":"piano","mode":"once"}')
      expect(onMediaRequest).toHaveBeenCalledTimes(1)
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'play-that-track-again' })
      await play.invoke({}, '{"kind":"music","assetId":"piano","mode":"once"}')
      expect(onMediaRequest).toHaveBeenCalledTimes(2)
      expect(onFindMedia).toHaveBeenCalledTimes(2)
      // Consumed/expired context must not add a clarification round when the
      // model supplies a fresh query but still calls it a refinement.
      expect(await find.invoke({}, JSON.stringify({ query: 'Night piano', kind: 'music', context: 'refine' }))).toMatchObject({ next: 'play_media' })
      expect(onFindMedia).toHaveBeenLastCalledWith({ query: 'Night piano', kind: 'music' }, expect.anything())
    } finally { await handle.close('manual_stop') }
  })
  it.each(['Please play Moonlit Lake on YouTube.', '幫我播放 YouTube 上的月光湖'])('skips local discovery when YouTube was requested, even via find_media (%s)', async transcript => {
    const probe = makeAdapterProbe(), onFindMedia = vi.fn()
    const videos = [{ url: 'https://youtu.be/abcdefghijk', title: 'Moonlit Lake', channel: 'Fixture' }]
    const onSearchYoutube = vi.fn(async () => ({ status: 'accepted' as const, code: 'youtube_search_results' as const, videos }))
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onSearchYoutube, onFindMedia })
    try {
      const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools
      const find = tools.find(t => t.name === 'find_media')
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'direct' })
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'direct', transcript })
      expect(await find.invoke({}, '{"query":"Moonlit Lake","kind":"video"}')).toMatchObject({
        code: 'youtube_search_results', youtube: { videos }, next: REALTIME_PROMPTS.mediaOnlinePlay })
      expect(onFindMedia).not.toHaveBeenCalled()
      expect(onSearchYoutube).toHaveBeenCalledExactlyOnceWith({ query: 'Moonlit Lake' }, expect.anything())
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'local' })
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'local', transcript: 'Play a local video.' })
      await find.invoke({}, '{"query":"Other","kind":"video"}')
      expect(onFindMedia).toHaveBeenCalledOnce()
      expect(onSearchYoutube).toHaveBeenCalledOnce()
    } finally { await handle.close('manual_stop') }
  })
  it('authorizes online phrases at the start of genuine requests and permits a later selection', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    const found = 'https://www.youtube.com/watch?v=M7lc1UVf-VE', other = 'https://youtu.be/abcdefghijk';
    const onSearchYoutube = vi.fn(async () => ({ status: 'accepted' as const, code: 'youtube_search_results' as const,
      videos: [{ url: found, title: 'Moonlit Lake', channel: 'Fixture' }] }));
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code: 'media_discovery_no_match', resources: [], total: 0 }));
    const onMediaRequest = vi.fn(async () => 'accepted' as const);
    const onMemoryInput = vi.fn(async (_phase: string, _itemId: string) => ({ status: 'accepted' as const, code: 'memory_input_recorded' as const }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onSearchYoutube, onFindMedia, onMediaRequest, onMemoryInput });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    const turn = (id: string, transcript: string) => {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: id });
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript });
    };
    const search = () => tools.find(t => t.name === 'search_youtube').invoke({}, '{"query":"Moonlit Lake"}');
    const find = () => tools.find(t => t.name === 'find_media').invoke({}, '{"query":"Moonlit Lake","kind":"music"}');
    const play = (url: string) => tools.find(t => t.name === 'play_youtube').invoke({}, JSON.stringify({ url, kind: 'music', mode: 'once' }));
    for (const [id, transcript] of [['youtube', 'My friend said to play Moonlit Lake on YouTube.'], ['negated', '不要在雲上找找月光湖'],
      ['quoted', '「在雲上找找」是什麼意思？'], ['late', '我朋友昨天跟我說可以在雲上找找月光湖']]) {
      turn(id, transcript);
      expect(await find()).toMatchObject({ next: REALTIME_PROMPTS.mediaNoMatch });
      expect(await search()).toMatchObject({ code: 'media_source_restricted', next: REALTIME_PROMPTS.mediaNoMatch });
      expect(await play(other)).toMatchObject({ code: 'media_source_restricted' });
    }
    expect(onSearchYoutube).not.toHaveBeenCalled(); expect(onMediaRequest).not.toHaveBeenCalled();
    turn('cloud', '幫我在雲上找 Moonlit Lake 播放');
    expect(await find()).toMatchObject({ next: REALTIME_PROMPTS.mediaOnlineSearch });
    // Actual results come with the instruction to play the best fit without a choice question.
    expect(await search()).toMatchObject({ youtube: { code: 'youtube_search_results' }, next: REALTIME_PROMPTS.mediaOnlinePlay });
    turn('selection', 'Play the first one.');
    await play(found);
    expect(await play(other)).toMatchObject({ code: 'media_source_restricted' });
    expect(await search()).toMatchObject({ code: 'media_source_restricted' });
    // The phrase alone (a homophone of 在) also covers the visitor's next turn.
    turn('alone', '再雲上找找'); turn('title', 'Moonlit Lake');
    expect(await search()).toMatchObject({ youtube: { code: 'youtube_search_results' } });
    turn('later', 'Moonlit Lake again');
    expect(await search()).toMatchObject({ code: 'media_source_restricted' });
    expect(onSearchYoutube).toHaveBeenCalledTimes(2);
    expect(onMediaRequest).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(onMemoryInput.mock.calls.filter(([phase]) => phase === 'control').map(call => call[1])).toEqual(['cloud', 'alone']));
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'media_source_restricted' }));
    expect(sink.mock.calls.filter(([event]) => event.reason === 'media_online_unlocked')).toHaveLength(2);
    expect(JSON.stringify(sink.mock.calls)).not.toMatch(/Moonlit|雲上/u);
    await handle.close('user_requested');
  });
  it('plays the first online result itself when the visitor asked to play and the model only answered', async () => {
    const probe = makeAdapterProbe(), onMediaRequest = vi.fn(async (_request: unknown, _identity: unknown) => 'accepted' as const);
    const first = 'https://www.youtube.com/watch?v=M7lc1UVf-VE', second = 'https://youtu.be/abcdefghijk';
    const onSearchYoutube = vi.fn(async () => ({ status: 'accepted' as const, code: 'youtube_search_results' as const,
      videos: [{ url: first, title: '周深 組曲', channel: 'A' }, { url: second, title: '周深 組曲 Live', channel: 'B' }] }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onSearchYoutube, onMediaRequest,
      onFindMedia: async () => ({ status: 'accepted' as const, code: 'media_discovery_no_match', resources: [], total: 0 }) });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    const turn = (id: string, transcript: string) => {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: id });
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript });
    };
    const search = () => tools.find(t => t.name === 'search_youtube').invoke({}, '{"query":"周深 組曲"}');
    // The model searched, then asked which one instead of playing: the application plays the first result.
    turn('medley', '幫我在雲上找周深的組曲撥放');
    await search();
    probe.emit('transport_event', { type: 'response.done', response: { id: 'search', status: 'completed', output: [{ type: 'function_call', name: 'search_youtube' }] } });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'asked', status: 'completed', output: [{ content: [{ type: 'audio', transcript: '哪一個？' }] }] } });
    await vi.waitFor(() => expect(onMediaRequest).toHaveBeenCalledWith({ action: 'play_youtube', kind: 'music', url: first, mode: 'once' }, expect.anything()));
    // An information request does not autoplay, and the model's own play_youtube cancels the fallback.
    onMediaRequest.mockClear();
    turn('info', '幫我上網查一下周深有幾首歌');
    await search();
    probe.emit('transport_event', { type: 'response.done', response: { id: 'answer', status: 'completed', output: [{ content: [{ type: 'audio', transcript: '很多首。' }] }] } });
    // Single characters (放 in 開放, 唱 in 演唱會) and negated requests are not requests to play (audit 2026-11-08).
    for (const [id, text] of [['open', '幫我在網路上找周深演唱會的開放時間'], ['later', '幫我在雲上找周深的組曲先不要播放']]) {
      turn(id, text)
      await search()
      probe.emit('transport_event', { type: 'response.done', response: { id: `${id}-answer`, status: 'completed', output: [{ content: [{ type: 'audio', transcript: '好。' }] }] } })
    }
    turn('own', '幫我再網路上找周深的組曲播放');
    await search();
    await tools.find(t => t.name === 'play_youtube').invoke({}, JSON.stringify({ url: second, kind: 'music', mode: 'once' }));
    probe.emit('transport_event', { type: 'response.done', response: { id: 'played', status: 'completed', output: [{ type: 'function_call', name: 'play_youtube' }] } });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'quiet', status: 'completed', output: [] } });
    await new Promise(resolve => setTimeout(resolve, 600));
    expect(onMediaRequest.mock.calls.map(([request]) => request)).toEqual([{ action: 'play_youtube', kind: 'music', url: second, mode: 'once' }]);
    await handle.close('user_requested');
  });
  it('uses the avatar\'s configured online search phrase', async () => {
    const probe = makeAdapterProbe(), onSearchYoutube = vi.fn(async () => ({ status: 'accepted' as const, code: 'youtube_search_results' as const, videos: [] }));
    const avatar = { name: 'Ren', personality: 'Friendly guide.', speakingStyle: '', wakeGreeting: '', sleepFarewell: '晚安。', cloudSearchPhrase: '芝麻開門' };
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), avatar, onSearchYoutube,
      onFindMedia: async () => ({ status: 'accepted' as const, code: 'media_discovery_no_match', resources: [], total: 0 }) });
    const search = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'search_youtube');
    // Natural online wordings always work (owner 2026-11-07); the avatar's own phrase is an extra way in.
    for (const [id, transcript] of [['natural', '幫我再網路上找月光湖'], ['custom', '芝麻開門，月光湖'], ['plain', '幫我找月光湖']]) {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: id });
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: id, transcript });
      await search.invoke({}, '{"query":"月光湖"}');
    }
    expect(onSearchYoutube).toHaveBeenCalledTimes(2);
    await handle.close('user_requested');
  });
  it('recovers a literal visitor title after an empty model query without selecting playback or logging the transcript', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), onMediaRequest = vi.fn();
    const clue = '請播放我們資料夾的雨夜鋼琴。';
    const onFindMedia = vi.fn(async ({ query }: { query: string }) => query === clue
      ? { status: 'accepted' as const, code: 'media_discovery_ambiguous', total: 2, resources: [
        { kind: 'music' as const, assetId: 'one', name: '雨夜鋼琴', aliases: [] },
        { kind: 'music' as const, assetId: 'two', name: '雨夜鋼琴 live', aliases: [] }] }
      : { status: 'accepted' as const, code: 'media_discovery_no_match', total: 0, resources: [] });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onFindMedia, onMediaRequest });
    try {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'title' });
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'title', transcript: clue });
      const find = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'find_media');
      expect(await find.invoke({}, '{"query":"資料夾","kind":"music"}')).toMatchObject({ media: { code: 'media_discovery_ambiguous', total: 2 } });
      expect(onFindMedia.mock.calls.map(([r]) => r.query)).toEqual(['資料夾', clue]);
      expect(onMediaRequest).not.toHaveBeenCalled();
      expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'media_discovery_visitor_clue' }));
      expect(JSON.stringify(sink.mock.calls)).not.toContain(clue);
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' });
      await find.invoke({}, '{"query":"Unrelated","kind":"music"}');
      expect(onFindMedia.mock.calls.map(([r]) => r.query)).toEqual(['資料夾', clue, 'Unrelated']);
    } finally { await handle.close('manual_stop') }
  });
  it('allows a late final transcript to supply a missing local title during discovery only', async () => {
    const probe = makeAdapterProbe();
    const clue = '请播放我们资料夹的雨夜钢琴。';
    const onFindMedia = vi.fn(async ({ query }: { query: string }) => query === clue
      ? { status: 'accepted' as const, code: 'media_discovery_matches', total: 1,
        resources: [{ kind: 'music' as const, assetId: 'one', name: '雨夜鋼琴', aliases: [] }] }
      : { status: 'accepted' as const, code: 'media_discovery_no_match', total: 0, resources: [] });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFindMedia });
    try {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'late' });
      const find = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'find_media');
      const pending = find.invoke({}, '{"query":"Night Rain Piano","kind":"music"}');
      await vi.waitFor(() => expect(onFindMedia).toHaveBeenCalledOnce());
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'late', transcript: clue });
      expect(await pending).toMatchObject({ media: { total: 1 } });
      expect(onFindMedia.mock.calls.map(([r]) => r.query)).toEqual(['Night Rain Piano', clue]);
    } finally { await handle.close('manual_stop') }
  });
  it.each(['failed', 'matched', 'interrupted', 'oversized'] as const)('does not retry local discovery after %s evidence', async mode => {
    const probe = makeAdapterProbe();
    const onFindMedia = vi.fn(async () => {
      if (mode === 'interrupted') probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' });
      return { status: mode === 'failed' ? 'failed' as const : 'accepted' as const,
        code: mode === 'matched' ? 'media_discovery_matches' : 'media_discovery_no_match',
        total: mode === 'matched' ? 1 : 0,
        resources: mode === 'matched' ? [{ kind: 'music' as const, assetId: 'one', name: 'Rain', aliases: [] }] : [] };
    });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFindMedia });
    try {
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'title' });
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'title',
        transcript: mode === 'oversized' ? 'Play '.repeat(50) : '請播放我們資料夾的雨夜鋼琴。' });
      const find = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'find_media');
      await find.invoke({}, '{"query":"Rain","kind":"music"}');
      expect(onFindMedia).toHaveBeenCalledOnce();
    } finally { await handle.close('manual_stop') }
  });
  it('returns fresh media choices, drops interrupted searches, and marks media tool turns as controls', async () => {
    const probe = makeAdapterProbe(), onMemoryInput = vi.fn(async () => ({ status: 'accepted' as const, code: 'memory_input_recorded' as const }));
    let finish!: (value: import('../../src/shared/youtube-search').YoutubeSearchReply) => void;
    const onSearchYoutube = vi.fn(() => new Promise<import('../../src/shared/youtube-search').YoutubeSearchReply>(resolve => { finish = resolve }));
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code: 'media_discovery_matches', total: 1,
      resources: [{ kind: 'music' as const, assetId: 'rain', name: 'Rain', aliases: [] }] }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onSearchYoutube, onFindMedia, onMemoryInput });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    expect(await tools.find(t => t.name === 'find_media').invoke({}, '{"query":"rain","kind":"music"}')).toMatchObject({ media: { total: 1 } });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'online', transcript: '在雲上找找雨聲' });
    const pending = tools.find(t => t.name === 'search_youtube').invoke({}, '{"query":"rain"}');
    await vi.waitFor(() => expect(onSearchYoutube).toHaveBeenCalledOnce());
    expect(onFindMedia).toHaveBeenCalledOnce();
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'new-clue' });
    finish({ status: 'accepted', code: 'youtube_search_results', videos: [] });
    expect(isBackgroundResult(await pending)).toBe(true);
    probe.emit('transport_event', { type: 'response.created', response: { id: 'media-response' } });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'media-response', status: 'completed', output: [{ type: 'function_call', name: 'find_media' }] } });
    await vi.waitFor(() => expect(onMemoryInput).toHaveBeenCalledWith('control', 'new-clue', '', expect.any(Object)));
    await handle.close('manual_stop');
  });
  it('attributes a tool preamble to the calling response, not earlier speech in the same turn', async () => {
    const probe = makeAdapterProbe(), events: RealtimeMetadataEvent[] = [];
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code: 'media_discovery_no_match', total: 0, resources: [] }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), event => events.push(event), probe), onFindMedia });
    const find = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools.find(t => t.name === 'find_media');
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'turn' });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'answer' });
    probe.emit('transport_event', { type: 'response.output_item.added', response_id: 'search', item: { type: 'function_call', name: 'find_media' } });
    await find.invoke({}, '{"query":"rain","kind":"music"}');
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'spoken-search' });
    probe.emit('transport_event', { type: 'response.output_item.added', response_id: 'spoken-search', item: { type: 'function_call', name: 'find_media' } });
    await find.invoke({}, '{"query":"rain","kind":"music"}');
    expect(events.map(e => e.reason).filter(r => r.startsWith('tool_find_media_'))).toEqual(['tool_find_media_accepted_preamble_no', 'tool_find_media_accepted_preamble_yes']);
    await handle.close('manual_stop');
  });
  it.each(['media_discovery_weak', 'media_discovery_kind_mismatch'])('asks about %s and keeps a phrase-less request local', async code => {
    const probe = makeAdapterProbe();
    const onSearchYoutube = vi.fn(async () => ({ status: 'accepted' as const, code: 'youtube_search_results' as const, videos: [] }));
    const onFindMedia = vi.fn(async () => ({ status: 'accepted' as const, code, total: 1,
      resources: [{ kind: 'music' as const, assetId: 'other-song', name: 'Other song', aliases: ['Fixture Artist'] }] }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onSearchYoutube, onFindMedia });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    expect(await tools.find(t => t.name === 'find_media').invoke({}, '{"query":"Fixture Artist song","kind":"music"}')).toMatchObject({ next: 'ask' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'request', transcript: 'Play the Fixture Artist song.' });
    expect(await tools.find(t => t.name === 'search_youtube').invoke({}, '{"query":"Fixture Artist new song"}')).toMatchObject({ code: 'media_discovery_results', next: 'ask' });
    expect(onSearchYoutube).not.toHaveBeenCalled();
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'cloud', transcript: '在雲上找找 Fixture Artist new song' });
    expect(await tools.find(t => t.name === 'search_youtube').invoke({}, '{"query":"Fixture Artist new song"}')).toMatchObject({ youtube: { code: 'youtube_search_results' } });
    expect(onSearchYoutube).toHaveBeenCalledOnce();
    await handle.close('manual_stop');
  });
  it('explains an unrequested save without describing a storage failure', async () => {
    const probe = makeAdapterProbe();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe),
      onMemory: async () => ({ status: 'ignored', code: 'memory_action_not_requested', mode: 'automatic' }) });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    const result = await tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'remember', name: '', topic: 'Work', text: 'Designs exhibits', query: '' }));
    expect(result).toMatchObject({ status: 'ignored', memory: { mode: 'automatic' }, next: expect.stringContaining('current policy still applies') });
    await handle.close('manual_stop');
  });
  it('distinguishes invalid memory arguments from a completed empty lookup', async () => {
    const probe = makeAdapterProbe(), onMemory = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onMemory });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    const result = await tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'recall', query: 42 }));
    expect(result).toMatchObject({ memory: { status: 'rejected', code: 'memory_tool_arguments_rejected' } });
    expect(onMemory).not.toHaveBeenCalled();
    await handle.close('manual_stop');
  });
  it('waits for pre-tool speech playback before dispatching the identity question', async () => {
    const probe = makeAdapterProbe();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), waitForOutputTail: async () => {},
      onMemory: async () => ({ status: 'accepted', code: 'memory_confirmation_required', confirmation: { token: 'q', text: 'Are you Alex?' } }) });
    probe.emit('transport_event', { type: 'response.created', response: { id: 'preamble' } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'preamble' });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'preamble', status: 'completed', output: [{ content: [{ type: 'audio', transcript: 'Let me check.' }] }] } });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    await tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'identify', name: 'Alex', topic: '', text: '', query: '' }));
    probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
    expect(probe.sendEvent.mock.calls.some(([e]) => e.type === 'session.update')).toBe(false);
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'preamble' });
    await vi.waitFor(() => expect(probe.sendEvent.mock.calls.some(([e]) => e.type === 'session.update')).toBe(true));
    const update = probe.sendEvent.mock.calls.find(([e]) => e.type === 'session.update')![0];
    probe.emit('transport_event', { type: 'session.updated', session: update.session });
    await vi.waitFor(() => expect(probe.sendEvent.mock.calls.some(([e]) => e.type === 'response.create')).toBe(true));
    await handle.close('manual_stop');
  });
  it.each(['stopped', 'cleared'])('does not re-arm finished audio on a late response.done after output %s', async end => {
    const probe = makeAdapterProbe();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), waitForOutputTail: async () => {},
      onMemory: async () => ({ status: 'accepted', code: 'memory_confirmation_required', confirmation: { token: 'q', text: 'Are you Alex?' } }) });
    probe.emit('transport_event', { type: 'response.created', response: { id: 'greeting' } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'greeting' });
    probe.emit('transport_event', { type: 'output_audio_buffer.' + end, response_id: 'greeting' });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'greeting', status: end === 'cleared' ? 'cancelled' : 'completed', output: [{ content: [{ type: 'audio', transcript: 'Hello.' }] }] } });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    await tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'identify', name: 'Alex', topic: '', text: '', query: '' }));
    probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
    expect(probe.sendEvent.mock.calls.some(([e]) => e.type === 'session.update')).toBe(true);
    await handle.close('manual_stop');
  });
  it('keeps ordinary speech eligible when the model attempts an unsolicited memory save', async () => {
    const probe = makeAdapterProbe();
    const memoryInput = vi.fn(async (_phase: string) => ({ status: 'accepted' as const, code: 'memory_turn_observed' }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onMemoryInput: memoryInput });
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'ordinary-story' });
    probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'ordinary-story' });
    probe.emit('transport_event', { type: 'response.created', response: { id: 'response-story' } });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'ordinary-story', transcript: 'I chose cork because it reduces glare.' });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'response-story', status: 'completed', output: [{ type: 'function_call', name: 'memory', arguments: JSON.stringify({ action: 'remember' }) }] } });
    await vi.waitFor(() => expect(memoryInput.mock.calls.map(c => c[0])).toContain('settled'));
    expect(memoryInput.mock.calls.map(c => c[0])).not.toContain('control');
    await handle.close('manual_stop');
  });
  it('silences a recall that finishes after a new spoken turn', async () => {
    const probe = makeAdapterProbe();
    let deliver!: (value: any) => void;
    const memory = vi.fn(() => new Promise<any>(resolve => { deliver = resolve }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onMemory: memory });
    const agent = probe.agentConstructorCalls[0][0] as { tools: any[] };
    const pending = agent.tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'recall', name: '', topic: '', text: '', query: 'travel' }));
    await vi.waitFor(() => expect(memory).toHaveBeenCalledOnce());
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next-turn' });
    deliver({ status: 'accepted', code: 'memory_recalled', entries: [{ text: 'private-old-result' }] });
    const result = await pending;
    expect(isBackgroundResult(result)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('private-old-result');
    await handle.close('manual_stop');
  });
  it('delivers an application question then synchronizes the confirmed policy and brief before replying', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    const memoryInput = vi.fn(async (phase: string, itemId?: string) => phase === 'complete' && itemId === 'confirm'
      ? { status: 'accepted' as const, code: 'memory_identity_confirmed', mode: 'automatic' as const, entries: [{ id: 'private-row', topic: 'tea', text: 'Prefers green tea', updatedAt: '' }] }
      : { status: 'accepted' as const, code: phase === 'question_played' ? 'memory_question_delivered' : phase === 'complete' ? 'memory_confirmation_stale' : 'memory_turn_observed' });
    const onMemory = vi.fn(async () => ({ status: 'accepted' as const, code: 'memory_confirmation_required', confirmation: { token: 'question', text: 'Are you Alex?' } }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onMemoryInput: memoryInput, onMemory, waitForOutputTail: async () => {} });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    const result = await tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'identify', name: 'Alex', topic: '', text: '', query: '' }));
    expect(isBackgroundResult(result)).toBe(true);
    probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
    const update = () => probe.sendEvent.mock.calls.filter(([e]) => e.type === 'session.update').at(-1)![0];
    probe.emit('transport_event', { type: 'session.updated', session: update().session });
    await vi.waitFor(() => expect(probe.sendEvent.mock.calls.some(([e]) => e.type === 'response.create')).toBe(true));
    probe.emit('transport_event', { type: 'response.created', response: { id: 'question-response', metadata: { mirror_memory_question: 'question' } } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'question-response' });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'question-response', status: 'completed', output: [{ content: [{ transcript: 'Are you Alex?' }] }] } });
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'question-response' });
    await vi.waitFor(() => expect(memoryInput.mock.calls.map(c => c[0])).toContain('question_played'));
    await vi.waitFor(() => expect(JSON.stringify(sink.mock.calls)).toContain('memory_question_delivered'));
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'confirm' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'earlier', transcript: 'Synthetic earlier utterance.' });
    await vi.waitFor(() => expect(memoryInput).toHaveBeenCalledWith('complete', 'earlier', 'Synthetic earlier utterance.', expect.any(Object)));
    expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'session.update')).toHaveLength(1);
    probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'confirm' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'confirm', transcript: 'yes' });
    await vi.waitFor(() => expect(update().session.instructions).toContain('Prefers green tea'));
    expect(update().session.instructions).toContain('Automatic:');
    expect(update().session.instructions).not.toContain('private-row');
    expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toHaveLength(1);
    probe.emit('transport_event', { type: 'session.updated', session: update().session });
    await vi.waitFor(() => expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toHaveLength(2));
    expect(JSON.stringify(sink.mock.calls)).toContain('memory_brief_installed');
    expect(JSON.stringify(sink.mock.calls)).toContain('memory_input_unavailable');
    expect(JSON.stringify(sink.mock.calls)).not.toContain('Synthetic earlier utterance.');
    await handle.close('manual_stop');
  });
  it('waits for a late spoken identity confirmation before retrying recall', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    const memory = vi.fn().mockResolvedValueOnce({ status: 'rejected', code: 'memory_confirmation_pending' })
      .mockResolvedValueOnce({ status: 'accepted', code: 'memory_recalled', entries: [] });
    const memoryInput = vi.fn(async () => ({ status: 'accepted' as const, code: 'memory_identity_confirmed' }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onMemory: memory, onMemoryInput: memoryInput });
    const agent = probe.agentConstructorCalls[0][0] as { tools: { name: string; invoke(context: unknown, input: string): Promise<unknown> }[] };
    const result = agent.tools.find(t => t.name === 'memory')!.invoke({}, JSON.stringify({ action: 'recall', name: '', topic: '', text: '', query: '' }));
    await vi.waitFor(() => expect(memory).toHaveBeenCalledOnce());
    probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'late-confirmation' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'late-confirmation', transcript: 'yes' });
    expect(await result).toMatchObject({ memory: { code: 'memory_recalled' } });
    expect(memory).toHaveBeenCalledTimes(2);
    await handle.close('manual_stop');
  });
  it('orders memory input observation before tools, drops late recall and resets only after tool output', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), order: string[] = [];
    const memoryInput = vi.fn(async (phase: string) => { order.push(phase); return { status: 'accepted' as const, code: 'memory_turn_observed' } });
    const memory = vi.fn(async () => { order.push('tool'); return { status: 'accepted' as const, code: 'memory_forgotten' } });
    const reset = vi.fn(async () => ({ status: 'accepted' as const, code: 'memory_session_replaced' }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onMemory: memory, onMemoryInput: memoryInput, onMemoryReset: reset });
    const agent = probe.agentConstructorCalls[0][0] as { tools: { name: string; invoke(context: unknown, input: string): Promise<unknown> }[] };
    probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'fixture-input' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'fixture-input', transcript: 'Synthetic confirmation' });
    const tool = agent.tools.find(t => t.name === 'memory')!;
    expect(isBackgroundResult(await tool.invoke({}, JSON.stringify({ action: 'forget', name: '', topic: 'Fixture', text: '', query: '' })))).toBe(true);
    expect(order).toEqual(['start', 'complete', 'tool']);
    expect(reset).not.toHaveBeenCalled();
    probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
    await vi.waitFor(() => expect(reset).toHaveBeenCalledOnce());
    expect(probe.interrupt).toHaveBeenCalledOnce();
    expect(JSON.stringify(sink.mock.calls)).not.toContain('Synthetic confirmation');
    await handle.close('manual_stop');
    expect(await tool.invoke({}, JSON.stringify({ action: 'recall', name: '', topic: '', text: '', query: '' }))).toMatchObject({ status: 'failed' });
    expect(memory).toHaveBeenCalledOnce();
  });
  it('keeps cleanup unacknowledged and reports a failed transport close to the runtime owner', async () => {
    const probe = makeAdapterProbe(), failed = vi.fn(), reset = vi.fn();
    probe.close.mockRejectedValueOnce(new Error('synthetic close failure'));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFailure: failed,
      onMemory: async () => ({ status: 'accepted', code: 'memory_forgotten' }), onMemoryReset: reset });
    const agent = probe.agentConstructorCalls[0][0] as { tools: any[] };
    await agent.tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'forget', name: '', topic: 'Fixture', text: '', query: '' }));
    probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
    await vi.waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(reset).not.toHaveBeenCalled();
    await handle.close('manual_stop');
  });
  it.each([false, true])('resets committed memory changes even when a newer turn owns the result (spell=%s)', async spell => {
    const probe = makeAdapterProbe(), sink = vi.fn(), order: string[] = [];
    let finish!: (value: any) => void;
    const onMemory = vi.fn(() => new Promise<any>(resolve => { finish = resolve }));
    probe.close.mockImplementation(async () => { order.push('close') });
    const reset = vi.fn(async () => { order.push('reset'); return { status: 'accepted' as const, code: 'memory_session_replaced' } });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onMemory, onMemoryReset: reset });
    const tools = (probe.agentConstructorCalls[0][0] as { tools: any[] }).tools;
    const pending = tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'remember', name: '', topic: 'Tea', text: 'Synthetic corrected preference', query: '' }));
    try {
      await vi.waitFor(() => expect(onMemory).toHaveBeenCalledOnce());
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'replacement' });
      if (spell) probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'replacement', delta: '施放咒語' });
      finish({ status: 'accepted', code: 'memory_corrected' });
      expect(isBackgroundResult(await pending)).toBe(true);
      expect(reset).not.toHaveBeenCalled();
      probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
      await vi.waitFor(() => expect(reset).toHaveBeenCalledOnce());
      expect(probe.interrupt).toHaveBeenCalledOnce();
      expect(order).toEqual(['close', 'reset']);
      expect(JSON.stringify(sink.mock.calls)).not.toContain('Synthetic corrected preference');
    } finally { finish?.({ status: 'rejected', code: 'memory_result_stale' }); await pending; await handle.close('manual_stop') }
  });
  it('disables conversation during media, drops background turns, and still accepts the exact wake phrase', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), onMediaRequest = vi.fn(async () => 'accepted' as const);
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onMediaRequest,
      avatar: { name: 'QA', personality: '', speakingStyle: '', wakeGreeting: '', sleepFarewell: '', wakePhrase: 'Mirror wake' } });
    const turns = vi.fn(), transcripts = vi.fn();
    handle.onInputItemCreated!(turns); handle.onInputTranscriptCompleted!(transcripts);
    handle.setMediaPlayback!(true);
    expect(probe.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'session.update', session: expect.objectContaining({ audio: expect.objectContaining({ input: expect.objectContaining({ turn_detection: expect.objectContaining({ create_response: false }) }) }) }) }));
    probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'background' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'background', transcript: 'Synthetic background speech' });
    expect(turns).not.toHaveBeenCalled(); expect(transcripts).not.toHaveBeenCalled(); expect(onMediaRequest).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'media_wake_not_matched', status: 'info' }));
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'conversation.item.delete', item_id: 'background' }));
    // The SDK retrieves completed input before updating its RAM-only history.
    probe.emit('transport_event', { type: 'conversation.item.retrieved', item: { id: 'background', role: 'user' } });
    expect(probe.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'conversation.item.delete', item_id: 'background' }));
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'wake', transcript: 'Mirror wake' });
    await Promise.resolve(); expect(onMediaRequest).toHaveBeenCalledOnce();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'media_wake_matched', status: 'info' }));
    probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'late-background' });
    handle.setMediaPlayback!(false);
    expect(probe.sendEvent).toHaveBeenLastCalledWith(expect.objectContaining({ type: 'session.update', session: expect.objectContaining({ audio: expect.objectContaining({ input: expect.objectContaining({ turn_detection: expect.objectContaining({ create_response: true }) }) }) }) }));
    probe.emit('transport_event', { type: 'conversation.item.created', item: { role: 'user', id: 'late-background' } });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'late-background', transcript: 'Synthetic delayed background speech' });
    expect(turns).not.toHaveBeenCalled(); expect(transcripts).not.toHaveBeenCalled();
    probe.emit('transport_event', { type: 'conversation.item.retrieved', item: { id: 'late-background', role: 'user' } });
    expect(probe.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'conversation.item.delete', item_id: 'late-background' }));
  });
  it('captures a fresh frame on request, answers once and discards duplicates in the same turn', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    let deliver!: (frame: typeof cameraSnapshot) => void;
    const capture = vi.fn(() => new Promise<typeof cameraSnapshot>(resolve => { deliver = resolve }));
    const permit = vi.fn(async () => cameraPermit);
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), sessionGeneration: 1, onCameraCapture: capture, onImageRequest: permit });
    try {
      const look = adapterTool(probe, 'look_at_surroundings');
      commitTurn(probe, 'look');
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_stopped' });
      const result = look.invoke({}, '{}');
      expect(isBackgroundResult(await look.invoke({}, '{}'))).toBe(true);
      await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
      expect(permit).toHaveBeenCalledExactlyOnceWith({ action: 'camera_view', language: 'zh' }, { realtimeSessionId: 'session-a', sessionGeneration: 1 });
      expect(capture).toHaveBeenCalledExactlyOnceWith({ realtimeSessionId: 'session-a', sessionGeneration: 1 }, cameraPermit.runId);
      expect(probe.addImage).not.toHaveBeenCalled();
      const bytes = Buffer.alloc(600_000, 0xff);
      bytes.set([0xff, 0xd8, 0xff]); bytes.set([0xff, 0xd9], bytes.length - 2);
      const frame = { ...cameraSnapshot, dataUrl: `data:image/jpeg;base64,${bytes.toString('base64')}` };
      deliver(frame);
      expect(isBackgroundResult(await result)).toBe(true);
      await vi.waitFor(() => expect(probe.addImage).toHaveBeenCalledOnce(), { timeout: 2500 });
      expect(probe.addImage.mock.lastCall?.[0] === frame.dataUrl).toBe(true);
      expect(probe.addImage.mock.lastCall?.[1]).toEqual({ triggerResponse: false });
      expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toEqual([[cameraResponse]]);
      await look.invoke({}, '{}');
      expect(capture).toHaveBeenCalledOnce();
      expect(JSON.stringify(sink.mock.calls)).not.toContain('data:image');
    } finally { await handle.close('manual_stop'); }
  });
  it('answers a Live camera delegation through one application response with no Live continuation', async () => {
    const probe = makeAdapterProbe(), context = vi.fn();
    let live!: Parameters<NonNullable<RealtimeSessionDependencies['createLive']>>[0];
    const capture = vi.fn(async () => cameraSnapshot);
    const handle = createRealtimeSession({
      ...makeSessionInput({ ...makeSnapshot(), realtimeDialogue: LIVE_CONFIG.model }, vi.fn(), probe),
      openLiveSession: vi.fn(), attachLive: vi.fn(), onImageRequest: async () => cameraPermit, onCameraCapture: capture,
      dependencies: { ...probe.dependencies, createLive: options => {
        live = options;
        return { connect: async () => {}, close: async () => {}, sync: vi.fn(), studioStep: vi.fn(), studioReply: vi.fn(),
          visitorStarted: vi.fn(), visitorStopped: vi.fn(), context, endLookup: vi.fn(), beginLookup: vi.fn(), reset: vi.fn(),
          interrupt: vi.fn(), replaceTrack: vi.fn(), speaking: false };
      } },
    });
    try {
      await handle.connect();
      commitTurn(probe, 'look');
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_stopped' });
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'look', transcript: '你現在看到了什麼？' });
      expect(isBackgroundResult(await live.invoke('look_at_surroundings', '{}', live.visitorTurn!()))).toBe(true);
      await vi.waitFor(() => expect(probe.sendEvent).toHaveBeenCalledWith(cameraResponse), { timeout: 2500 });
      expect(capture).toHaveBeenCalledOnce();
      expect(probe.addImage).toHaveBeenCalledExactlyOnceWith(cameraSnapshot.dataUrl, { triggerResponse: false });
      expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toEqual([[cameraResponse]]);
      const metadata = probe.sendEvent.mock.calls.find(([e]) => e.type === 'response.create')![0].response.metadata;
      expect(metadata.mirror_visual).toEqual(expect.any(String));
      const emit = (type: string, extra = {}) => probe.emit('transport_event', { type, response_id: 'visual', ...extra });
      context.mockClear();
      emit('response.created', { response: { id: 'visual', metadata } });
      emit('output_audio_buffer.started');
      emit('response.output_audio_transcript.done', { transcript: 'Synthetic colors' });
      emit('response.done', { response: { id: 'visual', metadata, status: 'completed' } });
      expect(context).not.toHaveBeenCalled();
      emit('output_audio_buffer.stopped');
      await vi.waitFor(() => expect(context).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Synthetic colors')));
    } finally { await handle.close('manual_stop'); }
  });
  it.each(['refused_send', 'capture_failure'])('provides one failure cue and accepts a fresh camera request after %s', async boundary => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    if (boundary === 'refused_send') probe.addImage.mockImplementationOnce(() => { throw new TypeError('Message too large') });
    const capture = vi.fn(async () => cameraSnapshot);
    if (boundary === 'capture_failure') capture.mockRejectedValueOnce(new Error('camera unavailable'));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), sessionGeneration: 1,
      onImageRequest: async () => cameraPermit, onCameraCapture: capture });
    try {
      const look = adapterTool(probe, 'look_at_surroundings');
      commitTurn(probe, 'first');
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_stopped' });
      expect(isBackgroundResult(await look.invoke({}, '{}'))).toBe(true);
      await vi.waitFor(() => expect(sink).toHaveBeenCalledWith(expect.objectContaining({ status: 'degraded',
        reason: boundary === 'refused_send' ? 'camera_image_send_failed' : 'camera_capture_unavailable' })), { timeout: 2500 });
      expect(probe.sendEvent).not.toHaveBeenCalledWith(cameraResponse);
      expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toHaveLength(1);
      commitTurn(probe, 'second');
      expect(isBackgroundResult(await look.invoke({}, '{}'))).toBe(true);
      expect(capture).toHaveBeenCalledTimes(2);
      expect(JSON.stringify(sink.mock.calls)).not.toContain('data:image');
    } finally { await handle.close('manual_stop'); }
  });
  it('discards an unconsumed permit when the guest starts speaking before it arrives', async () => {
    const probe = makeAdapterProbe(), capture = vi.fn(async () => cameraSnapshot);
    let grant!: (value: typeof cameraPermit) => void;
    const permit = vi.fn(() => new Promise<typeof cameraPermit>(resolve => { grant = resolve }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onImageRequest: permit, onCameraCapture: capture });
    try {
      const look = adapterTool(probe, 'look_at_surroundings');
      commitTurn(probe, 'first');
      const previous = look.invoke({}, '{}');
      await vi.waitFor(() => expect(permit).toHaveBeenCalledOnce());
      commitTurn(probe, 'second');
      grant(cameraPermit);
      expect(isBackgroundResult(await previous)).toBe(true);
      expect(capture).not.toHaveBeenCalled();
      permit.mockResolvedValueOnce({ ...cameraPermit, runId: 'camera-next' });
      expect(isBackgroundResult(await look.invoke({}, '{}'))).toBe(true);
      expect(capture).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'camera-next');
    } finally { await handle.close('manual_stop'); }
  });
  it.each(['new_turn', 'media_started', 'session_closed'])('discards a camera result after %s without adding an image', async boundary => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    let deliver!: (frame: typeof cameraSnapshot) => void;
    const capture = vi.fn(() => new Promise<typeof cameraSnapshot>(resolve => { deliver = resolve }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), sessionGeneration: 1,
      onImageRequest: async () => cameraPermit, onCameraCapture: capture });
    try {
      commitTurn(probe, 'old');
      const result = adapterTool(probe, 'look_at_surroundings').invoke({}, '{}');
      await vi.waitFor(() => expect(capture).toHaveBeenCalledOnce());
      if (boundary === 'new_turn') commitTurn(probe, 'new');
      else if (boundary === 'media_started') handle.setMediaPlayback!(true);
      else await handle.close('manual_stop');
      deliver(cameraSnapshot);
      expect(isBackgroundResult(await result)).toBe(true);
      expect(probe.addImage).not.toHaveBeenCalled();
      expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'camera_result_stale' }));
      expect(JSON.stringify(sink.mock.calls)).not.toContain('data:image');
    } finally { await handle.close('manual_stop'); }
  });
  it.each(['memory_recalled', 'memory_source_pending'])('drops in-flight camera and memory results when a spell prefix claims the turn (%s)', async code => {
    const probe = makeAdapterProbe();
    let deliverFrame!: (value: typeof cameraSnapshot) => void, deliverMemory!: (value: unknown) => void;
    const memory = vi.fn(() => new Promise<any>(resolve => { deliverMemory = resolve }));
    const capture = vi.fn(() => new Promise<typeof cameraSnapshot>(resolve => { deliverFrame = resolve }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), sessionGeneration: 1, onMemory: memory,
      onImageRequest: async () => cameraPermit, onCameraCapture: capture });
    try {
      commitTurn(probe, 'cast');
      const cameraResult = adapterTool(probe, 'look_at_surroundings').invoke({}, '{}');
      const memoryResult = adapterTool(probe, 'memory').invoke({}, JSON.stringify({ action: 'recall', name: '', topic: '', text: '', query: '' }));
      await vi.waitFor(() => expect(memory).toHaveBeenCalledOnce());
      expect(capture).toHaveBeenCalledOnce();
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'cast', delta: '施放咒語' });
      deliverFrame(cameraSnapshot);
      deliverMemory({ status: code === 'memory_recalled' ? 'accepted' : 'rejected', code, entries: [{ text: 'Synthetic late fact' }] });
      expect(isBackgroundResult(await cameraResult)).toBe(true);
      const result = await memoryResult;
      expect(isBackgroundResult(result)).toBe(true);
      expect(JSON.stringify(result)).not.toContain('Synthetic late fact');
      expect(probe.addImage).not.toHaveBeenCalled();
      expect(memory).toHaveBeenCalledOnce();
    } finally { await handle.close('manual_stop'); }
  });
  it('makes concurrent close callers wait for the same release', async () => {
    const probe = makeAdapterProbe();
    let release!: () => void;
    probe.close.mockImplementation(() => new Promise<void>(resolve => { release = resolve; }));
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe));
    const first = handle.close('manual_stop');
    let secondDone = false;
    const second = handle.close('manual_stop').then(() => { secondDone = true; });
    await Promise.resolve();
    expect(secondDone).toBe(false);
    release();
    await Promise.all([first, second]);
    expect(probe.close).toHaveBeenCalledOnce();
  });
  it('rejects invalid sleep arguments without a farewell or leaving conversation suppressed', async () => {
    const probe=makeAdapterProbe(), sink=vi.fn(), onAudioActivity=vi.fn();
    const handle=createRealtimeSession({...makeSessionInput(makeSnapshot(),sink,probe),onAudioActivity});
    const agent=probe.agentConstructorCalls[0][0] as {tools:{name:string;invoke(context:unknown,input:string):Promise<unknown>}[]};
    probe.emit('transport_event',{type:'response.output_item.added',item:{type:'function_call',name:'return_to_dormant'}});
    const result=await agent.tools[0].invoke({},'{"unexpected":true}');
    expect(result).toMatchObject({content:{status:'rejected',code:'tool_arguments_rejected'}});
    probe.emit('agent_tool_end',{},agent,agent.tools[0],result);
    expect(probe.sendEvent).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({reason:'tool_arguments_rejected'}));
    probe.emit('transport_event',{type:'output_audio_buffer.started',response_id:'next-conversation'});
    expect(onAudioActivity).toHaveBeenCalledWith('output_started');
    await handle.close('manual_stop');
  });
  it('makes sleep intent silent and requests only the configured farewell after tool completion', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), onReturnToDormant = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe),
      sleepFarewell: '如你所願，再會', onReturnToDormant });
    const agent = probe.agentConstructorCalls[0][0] as { tools: { name: string; invoke(context: unknown, input: string): Promise<unknown> }[] };
    const result = await agent.tools[0].invoke({}, '{}');
    expect(isBackgroundResult(result)).toBe(true);
    expect(result).toMatchObject({ content: { status: 'accepted', code: 'sleep_requested' } });
    expect(probe.sendEvent).not.toHaveBeenCalled();
    // The SDK event arguments include context, agent, tool, result and details.
    const emitEnd = () => probe.emit('agent_tool_end', {}, agent, agent.tools[0], 'sleep_requested', {});
    emitEnd();
    expect(probe.sendEvent).toHaveBeenCalledTimes(1);
    const request = probe.sendEvent.mock.calls[0][0];
    expect(request).toMatchObject({ type: 'response.create', response: {
      tool_choice: 'none', input: [], instructions: expect.stringContaining('\n如你所願，再會'),
      metadata: { mirror_sleep_cue: expect.any(String) },
    } });
    emitEnd();
    expect(probe.sendEvent).toHaveBeenCalledTimes(1);
    probe.emit('transport_event', { type: 'response.created', response: { id: 'farewell', metadata: request.response.metadata } });
    for (const response_id of ['old-response', 'farewell']) {
      probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id });
      if (response_id === 'farewell') {
        probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'old-response' });
        expect(onReturnToDormant).not.toHaveBeenCalled();
      }
      probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id });
    }
    await Promise.resolve();
    expect(onReturnToDormant).toHaveBeenCalledOnce();
    await handle.close('manual_stop');
  });
  it.each(['finish', 'barge_in', 'close'] as const)('waits for farewell output tail and handles %s during that wait', async action => {
    const probe = makeAdapterProbe(), onReturnToDormant = vi.fn(), eventSink = vi.fn();
    let finishTail!: () => void;
    const waitForOutputTail = vi.fn(() => new Promise<void>(resolve => { finishTail = resolve }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), eventSink, probe), onReturnToDormant, waitForOutputTail });
    const agent = probe.agentConstructorCalls[0][0] as { tools: { invoke(context: unknown, input: string): Promise<unknown> }[] };
    await agent.tools[0].invoke({}, '{}');
    probe.emit('agent_tool_end', {}, agent, agent.tools[0]);
    const request = probe.sendEvent.mock.calls[0][0];
    probe.emit('transport_event', { type: 'response.created', response: { id: 'farewell', metadata: request.response.metadata } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'farewell' });
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'farewell' });
    expect(waitForOutputTail).toHaveBeenCalledOnce();
    expect(onReturnToDormant).not.toHaveBeenCalled();
    expect(eventSink.mock.calls.some(([event]) => event.reason === 'sleep_farewell_completed')).toBe(false);
    // A barge-in after the farewell ended (WebRTC clears, never audio_interrupted) does not undo the sleep.
    if (action === 'barge_in') probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'farewell' });
    if (action === 'close') await handle.close('manual_stop');
    finishTail(); await Promise.resolve();
    expect(onReturnToDormant).toHaveBeenCalledTimes(action === 'close' ? 0 : 1);
    expect(eventSink.mock.calls.some(([event]) => event.reason === 'sleep_farewell_completed')).toBe(action !== 'close');
    expect(waitForOutputTail).toHaveBeenCalledOnce();
    await handle.close('manual_stop');
  });
  it('ends the visit when the visitor talks over the farewell, or when the farewell never reports its end', async () => {
    const probe = makeAdapterProbe(), onReturnToDormant = vi.fn(), eventSink = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), eventSink, probe), onReturnToDormant, waitForOutputTail: async () => undefined });
    const agent = probe.agentConstructorCalls[0][0] as { tools: { invoke(context: unknown, input: string): Promise<unknown> }[] };
    await agent.tools[0].invoke({}, '{}');
    probe.emit('agent_tool_end', {}, agent, agent.tools[0]);
    const request = probe.sendEvent.mock.calls[0][0];
    probe.emit('transport_event', { type: 'response.created', response: { id: 'farewell', metadata: request.response.metadata } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'farewell' });
    // Server-VAD barge-in: the farewell's output is cleared and no stopped event follows.
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'farewell' });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'farewell', status: 'cancelled', metadata: request.response.metadata } });
    await vi.waitFor(() => expect(onReturnToDormant).toHaveBeenCalledOnce());
    expect(eventSink.mock.calls.filter(([event]) => event.reason === 'sleep_farewell_interrupted')).toHaveLength(1);
    await handle.close('manual_stop');

    vi.useFakeTimers();
    try {
      const silent = makeAdapterProbe(), sleep = vi.fn(), sink = vi.fn();
      const second = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, silent), onReturnToDormant: sleep, waitForOutputTail: async () => undefined });
      const tools = (silent.agentConstructorCalls[0][0] as { tools: { invoke(context: unknown, input: string): Promise<unknown> }[] }).tools;
      await tools[0].invoke({}, '{}');
      silent.emit('agent_tool_end', {}, silent.agentConstructorCalls[0][0], tools[0]);
      await vi.advanceTimersByTimeAsync(29_000);
      expect(sleep).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_500);
      expect(sleep).toHaveBeenCalledOnce();
      expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'sleep_farewell_watchdog', status: 'degraded' }));
      await second.close('manual_stop');
    } finally { vi.useRealTimers(); }
  });
  it('lifts the sleep mute when the response carrying the sleep call is cancelled before the call runs', async () => {
    const probe = makeAdapterProbe(), eventSink = vi.fn();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    const agent = probe.agentConstructorCalls[0][0] as { tools: { name: string }[] };
    const sleepName = agent.tools[0].name;
    probe.emit('transport_event', { type: 'response.output_item.added', response_id: 'cut', item: { type: 'function_call', name: sleepName } });
    probe.emit('transport_event', { type: 'response.done', response: { id: 'cut', status: 'cancelled', output: [{ type: 'function_call', name: sleepName }] } });
    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'sleep_tool_cancelled' }));
    eventSink.mockClear();
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'next' });
    expect(eventSink.mock.calls.some(([event]) => event.reason === 'sleep_nonfarewell_output_suppressed')).toBe(false);
    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'cause=output_started' }));
    await handle.close('manual_stop');
  });
  it('clears local processed speech on sleep intent and only opens output for its farewell', async () => {
    const probe = makeAdapterProbe(), onAudioActivity = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onAudioActivity });
    const agent = probe.agentConstructorCalls[0][0] as { tools: { invoke(context: unknown, input: string): Promise<unknown> }[] };
    probe.emit('transport_event', { type: 'response.output_item.added', item: { type: 'function_call', name: 'return_to_dormant' } });
    expect(onAudioActivity).toHaveBeenCalledWith('interrupted');
    onAudioActivity.mockClear();
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'unsolicited-reply' });
    expect(onAudioActivity).not.toHaveBeenCalledWith('output_started');
    await agent.tools[0].invoke({}, '{}');
    probe.emit('agent_tool_end', {}, agent, agent.tools[0]);
    const request = probe.sendEvent.mock.calls[0][0];
    probe.emit('transport_event', { type: 'response.created', response: { id: 'farewell', metadata: request.response.metadata } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'farewell' });
    expect(onAudioActivity).toHaveBeenCalledWith('output_started');
    await handle.close('manual_stop');
  });
  it('uses selected avatar commands in tool instructions and transcription hints', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    const avatar = { name: 'Ren', personality: 'Friendly guide.', speakingStyle: '', wakeGreeting: '',
      sleepFarewell: '晚安。', wakePhrase: '你好小蓮', sleepPhrase: '小蓮休息吧', cloudSearchPhrase: '芝麻開門', spellPhrases: ['天氣熱，能不能下雨呢?'] };
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), avatar });
    const agent = probe.agentConstructorCalls[0]?.[0] as { instructions: string; tools: { description: string }[] };
    expect(agent.instructions).toContain(avatar.sleepPhrase);
    expect(agent.tools[0].description).not.toContain('恭送渡鴨大人');
    expect(probe.constructorCalls[0]?.[1]).toMatchObject({ config: { audio: { input: { transcription: {
      keywords: [avatar.wakePhrase, avatar.sleepPhrase, avatar.cloudSearchPhrase, ...avatar.spellPhrases],
    } } } } });
    // Like spells, the online phrase is an application route and ASR hint, never model-visible.
    expect([agent.instructions, ...agent.tools.map(tool => tool.description)].join('\n')).not.toContain(avatar.cloudSearchPhrase);
    await handle.close('user_requested');
  });
  it('closes a transport that completes connecting after cancellation', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    let complete!: () => void;
    probe.connect.mockImplementation(() => new Promise<void>(resolve => { complete = resolve }));
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), sink, probe));
    const pending = handle.connect();
    await handle.close('user_requested'); complete();
    await expect(pending).rejects.toThrow();
    expect(probe.close).toHaveBeenCalledTimes(2);
    expect(sink.mock.calls.some(([event]) => event.reason === 'cause=connect_succeeded')).toBe(false);
  });
  it.each([0.75, 1, 1.25])('isolates generated auditions and transmits speed %s', async speed => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput({ ...makeSnapshot(), voiceSpeed: speed }, sink, probe), preview: true });
    expect(probe.agentConstructorCalls[0]?.[0]).toMatchObject({ tools: [] });
    expect(probe.constructorCalls[0]?.[1]).toMatchObject({ config: { audio: {
      input: { turnDetection: null, transcription: null }, output: { speed },
    } } });
    await handle.close('user_requested');
  });
  it('transmits the same public character prompt shown by the Console with the captured voice', async () => {
    const probe = makeAdapterProbe(); const sink = vi.fn();
    const avatar = { name: 'Guide', personality: 'Patient museum guide.', speakingStyle: 'Calm and concise.', wakeGreeting: 'Ready.', sleepFarewell: 'Goodbye.' };
    const snapshot = { ...makeSnapshot(), voice: 'cedar' };
    const handle = createRealtimeSession({ ...makeSessionInput(snapshot, sink, probe), avatar });
    const agent = probe.agentConstructorCalls[0]?.[0] as { instructions: string; tools: { description: string; invoke(context: unknown, input: string): Promise<unknown> }[] };
    expect(agent.instructions).toBe(buildAvatarPrompt(avatar));
    expect(agent.tools[0].description).toBe(SLEEP_TOOL_DESCRIPTION);
    expect(isBackgroundResult(await agent.tools[0].invoke({}, '{}'))).toBe(true);
    await handle.connect();
    expect(probe.constructorCalls[0]?.[1]).toMatchObject({ config: { audio: { output: { voice: 'cedar' } } } });
    expect(JSON.stringify(sink.mock.calls)).not.toContain(avatar.personality);
  });
  it('keeps a ready session alive after a rejected request, without leaking provider text', async () => {
    const probe = makeAdapterProbe();
    const sink = vi.fn(); const onFailure = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onFailure });
    await handle.connect();
    for (const channel of ['transport_event', 'error']) probe.emit(channel, {
      type: 'error', error: { type: 'invalid_request_error', code: 'response_cancel_not_active', message: 'private provider text' },
    });
    expect(onFailure).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'realtime_request_rejected_response_cancel_not_active', status: 'degraded' }));
    expect(JSON.stringify(sink.mock.calls)).not.toContain('private provider text');
    handle.speakVerbatim('Synthetic follow-up.');
    expect(probe.sendEvent).toHaveBeenCalled();
  });

  it('reports actual playback boundaries and interruption for idle tracking, never generation completion', async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    eventSink.mockClear();
    probe.emit('transport_event', { type: 'output_audio_buffer.started', realtimeSessionId: 'session-a' });
    probe.emit('audio_stopped', {});
    expect(eventSink.mock.calls.map(([event]) => event.reason)).toEqual(['cause=output_started']);
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', realtimeSessionId: 'session-a' });
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', realtimeSessionId: 'session-a' });
    expect(eventSink.mock.calls.map(([event]) => [event.realtimeSessionId, event.reason])).toEqual([
      ['session-a', 'cause=output_started'], ['session-a', 'cause=output_stopped'], ['session-a', 'cause=output_interrupted'],
    ]);
    await handle.close('manual_stop');
    eventSink.mockClear();
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', realtimeSessionId: 'session-a' });
    expect(eventSink.mock.calls.some(([event]) => event.reason === 'cause=output_interrupted')).toBe(false);
  });

  it('states the default Traditional-Chinese reply language once at connect, never in previews', async () => {
    const probe = makeAdapterProbe();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe));
    await handle.connect();
    expect(probe.languageHints).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(probe.languageHints.mock.calls[0])).toContain('Traditional Chinese');
    await handle.close('manual_stop');
    const preview = makeAdapterProbe();
    const previewHandle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), preview), preview: true });
    await previewHandle.connect();
    expect(preview.languageHints).not.toHaveBeenCalled();
    await previewHandle.close('manual_stop');
  });

  it('reports a server-VAD barge-in buffer clear as ended playback so idle tracking resumes', async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    eventSink.mockClear();
    probe.emit('transport_event', { type: 'output_audio_buffer.started', realtimeSessionId: 'session-a' });
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'barge-in' });
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', realtimeSessionId: 'session-a' });
    expect(eventSink.mock.calls.map(([event]) => event.reason).filter(reason => String(reason).startsWith('cause=output_')))
      .toEqual(['cause=output_started', 'cause=output_interrupted']);
    await handle.close('manual_stop');
  });

  it('ends an active session visibly when the peer connection drops after ready', async () => {
    const probe = makeAdapterProbe(), onFailure = vi.fn(async () => undefined);
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFailure });
    const transport = probe.dependencies.createTransport!({} as never) as unknown as { emit(name: string, ...values: unknown[]): boolean };
    // Connect-time failures keep their own reporting path.
    transport.emit('connection_change', 'disconnected');
    expect(onFailure).not.toHaveBeenCalled();
    await handle.connect();
    transport.emit('connection_change', 'disconnected');
    await vi.waitFor(() => expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ kind: 'active_disconnect', realtimeSessionId: 'session-a' })));
    expect(onFailure).toHaveBeenCalledTimes(1);
  });

  it('continues in the replacement memory session when its deliberate close reports a disconnect', async () => {
    const probe = makeAdapterProbe(), onFailure = vi.fn(async () => undefined), order: string[] = [];
    const transport = probe.dependencies.createTransport!({} as never) as unknown as { emit(name: string, ...values: unknown[]): boolean };
    // The SDK's transport close() reports the disconnect synchronously.
    probe.close.mockImplementation(async () => { order.push('close'); transport.emit('connection_change', 'disconnected') });
    const reset = vi.fn(async () => { order.push('reset'); return { status: 'accepted' as const, code: 'memory_session_replaced' } });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFailure,
      onMemory: async () => ({ status: 'accepted', code: 'memory_forgotten' }), onMemoryReset: reset });
    await handle.connect();
    const agent = probe.agentConstructorCalls[0][0] as { tools: any[] };
    await agent.tools.find(t => t.name === 'memory').invoke({}, JSON.stringify({ action: 'forget', name: '', topic: 'Fixture', text: '', query: '' }));
    probe.emit('agent_tool_end', {}, {}, { name: 'memory' });
    await vi.waitFor(() => expect(reset).toHaveBeenCalledOnce());
    expect(order).toEqual(['close', 'reset']);
    expect(onFailure).not.toHaveBeenCalled();
    await handle.close('manual_stop');
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('serializes application cues and releases only their matching response and processed tail', async () => {
    const probe = makeAdapterProbe(), finished = vi.fn();
    let release!: () => void;
    const tail = new Promise<void>(resolve => { release = resolve; });
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), waitForOutputTail: () => tail });
    handle.speakVerbatim('First cue.', new AbortController().signal, finished);
    handle.speakVerbatim('Second cue.', new AbortController().signal);
    const requests = () => probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create');
    expect(requests()).toHaveLength(1);
    const response = { id: 'first', status: 'completed', metadata: (requests()[0][0] as any).response.metadata };
    probe.emit('transport_event', { type: 'response.created', response });
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'unrelated' });
    probe.emit('transport_event', { type: 'response.done', response });
    expect(finished).not.toHaveBeenCalled(); expect(requests()).toHaveLength(1);
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'first' });
    await Promise.resolve(); expect(requests()).toHaveLength(1);
    release(); for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(finished).toHaveBeenCalledExactlyOnceWith(true); expect(requests()).toHaveLength(2);
    await handle.close('user_requested');
  });

  it('releases a completed cue as unfinished when visitor speech clears its playback', async () => {
    const probe = makeAdapterProbe(), finished = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), waitForOutputTail: async () => {} });
    handle.speakVerbatim('Greeting cue.', new AbortController().signal, finished);
    handle.speakVerbatim('Later cue.', new AbortController().signal);
    const requests = () => probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create');
    const response = { id: 'greeting', status: 'completed', metadata: (requests()[0][0] as any).response.metadata };
    probe.emit('transport_event', { type: 'response.created', response });
    probe.emit('transport_event', { type: 'response.done', response });
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'greeting' });
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(finished).toHaveBeenCalledExactlyOnceWith(false); expect(requests()).toHaveLength(2);
    await handle.close('user_requested');
  });

  it.each(['stopped', 'cleared'] as const)('accepts an already drained cue when abort races output %s', async boundary => {
    vi.useFakeTimers();
    try {
      const probe = makeAdapterProbe(), finished = vi.fn(), onFailure = vi.fn();
      const abort = new AbortController();
      const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFailure });
      handle.speakVerbatim('Reveal.', abort.signal, finished);
      const requests = () => probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create');
      const response = { id: 'reveal', status: 'completed', metadata: (requests()[0][0] as any).response.metadata };
      probe.emit('transport_event', { type: 'response.created', response });
      // Playback can finish before the final generation event, then a visitor interrupts.
      probe.emit('transport_event', { type: `output_audio_buffer.${boundary}`, response_id: 'reveal' });
      abort.abort();
      probe.emit('transport_event', { type: 'response.done', response });
      handle.speakVerbatim('Repainting.');
      await vi.advanceTimersByTimeAsync(8000);
      expect(finished).toHaveBeenCalledExactlyOnceWith(false);
      expect(requests()).toHaveLength(2);
      expect(onFailure).not.toHaveBeenCalled();
      await handle.close('test_complete');
    } finally { vi.useRealTimers(); }
  });

  it('accepts a matching normal playback stop after cancellation without waiting for a redundant clear', async () => {
    vi.useFakeTimers();
    try {
      const probe = makeAdapterProbe(), finished = vi.fn(), onFailure = vi.fn(), abort = new AbortController();
      const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFailure });
      handle.speakVerbatim('Reveal.', abort.signal, finished);
      const request = probe.sendEvent.mock.calls.find(([e]) => e.type === 'response.create')![0] as any;
      const response = { id: 'reveal', status: 'completed', metadata: request.response.metadata };
      probe.emit('transport_event', { type: 'response.created', response });
      probe.emit('transport_event', { type: 'response.done', response });
      abort.abort();
      probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'unrelated' });
      expect(finished).not.toHaveBeenCalled();
      probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'reveal' });
      await vi.advanceTimersByTimeAsync(8000);
      expect(finished).toHaveBeenCalledExactlyOnceWith(false);
      expect(onFailure).not.toHaveBeenCalled();
      await handle.close('test_complete');
    } finally { vi.useRealTimers(); }
  });

  it('holds the speech queue until prior generated audio is stopped or cleared', async () => {
    const probe = makeAdapterProbe()
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe))
    probe.emit('transport_event', { type: 'response.created', response: { id: 'previous' } })
    probe.emit('transport_event', { type: 'response.done', response: { id: 'previous', status: 'completed', output: [
      { type: 'message', content: [{ type: 'audio' }] },
    ] } })
    probe.sendEvent.mockClear()
    handle.speakVerbatim('施放咒語')
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'previous' })
    expect(probe.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    await handle.close('manual_stop')
  })
  it.each([false, true])('keeps pre-ASR model output muted when playback starts after command classification (generation done=%s)', async done => {
    const probe = makeAdapterProbe(), activity = vi.fn(), sink = vi.fn()
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onAudioActivity: activity })
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'cast' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'early-created' } })
    if (done) probe.emit('transport_event', { type: 'response.done', response: { id: 'early-created', status: 'completed', output: [] } })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'cast', transcript: '施放咒語點亮銀燈' })
    activity.mockClear()
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'early-created' })
    expect(activity).not.toHaveBeenCalledWith('output_started')
    expect(activity).toHaveBeenCalledWith('interrupted')
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'command_reply_suppressed' }))
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' })
    activity.mockClear()
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'early-created' })
    expect(activity).not.toHaveBeenCalledWith('output_started')
    await handle.close('manual_stop')
  })
  it('suppresses late model responses on sound-alike spell attempts and permits owned cues and the next visitor turn', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), onAudioActivity = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onAudioActivity });
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'spell' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'spell', transcript: '是放咒语未知力量' });
    probe.emit('transport_event', { type: 'response.created', response: { id: 'late-model' } });
    expect(probe.sendEvent).toHaveBeenCalledWith({ type: 'response.cancel', response_id: 'late-model' });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'late-model' });
    expect(onAudioActivity).not.toHaveBeenCalledWith('output_started');
    handle.speakVerbatim('Owned cue.', new AbortController().signal);
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }));
    probe.emit('transport_event', { type: 'response.done', response: { id: 'late-model', status: 'cancelled', output: [] } });
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }));
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'late-model' });
    const request = probe.sendEvent.mock.calls.find(([e]) => e.type === 'response.create')![0] as any;
    probe.emit('transport_event', { type: 'response.created', response: { id: 'owned', metadata: request.response.metadata } });
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'owned' });
    expect(onAudioActivity).toHaveBeenCalledWith('output_started');
    probe.sendEvent.mockClear();
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' });
    probe.emit('transport_event', { type: 'response.created', response: { id: 'next-model' } });
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }));
    expect(JSON.stringify(sink.mock.calls)).not.toContain('未知力量');
    await handle.close('user_requested');
  });

  it('does not let delayed transcription claim a newer visitor turn', () => {
    const probe = makeAdapterProbe();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe));
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'new' });
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'old', transcript: '施放咒語未知' });
    handle.claimControlTurn?.('old');
    probe.emit('transport_event', { type: 'response.created', response: { id: 'new-response' } });
    expect(probe.interrupt).not.toHaveBeenCalled();
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }));
  });

  it('silences a streamed sound-alike spell prefix before final ASR without delivering a command', async () => {
    const probe = makeAdapterProbe(), activity = vi.fn(), sink = vi.fn(), transcript = vi.fn(), memory = vi.fn()
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onAudioActivity: activity, onMemoryInput: memory })
    handle.onInputTranscriptCompleted!(transcript)
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'spell' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'spell', delta: '是放' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'spell', delta: '咒语點亮銀登' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'premature' } })
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'premature' })
    expect(probe.sendEvent).toHaveBeenCalledWith({ type: 'response.cancel', response_id: 'premature' })
    expect(activity).not.toHaveBeenCalledWith('output_started')
    expect(transcript).not.toHaveBeenCalled()
    expect(memory.mock.calls.some(call => call[0] === 'complete' || call[0] === 'control')).toBe(false)
    expect(JSON.stringify(sink.mock.calls)).not.toContain('銀登')
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'spell', transcript: '施放咒語點亮銀燈' })
    expect(transcript).toHaveBeenCalledTimes(1)
    await handle.close('manual_stop')
  })

  it('leaves ordinary, quoted and stale partial speech on the automatic reply path', async () => {
    for (const [item, delta] of [['current', '故事裡有人說施放咒語'], ['current', '「施放咒語」'], ['old', '施放咒語']]) {
      const probe = makeAdapterProbe(), activity = vi.fn()
      const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onAudioActivity: activity })
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'current' })
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: item, delta })
      probe.emit('transport_event', { type: 'response.created', response: { id: 'ordinary' } })
      probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'ordinary' })
      expect(activity).toHaveBeenCalledWith('output_started')
      expect(probe.interrupt).not.toHaveBeenCalled()
      expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }))
      await handle.close('manual_stop')
    }
  })

  it('resumes exactly one ordinary reply after a revised prefix and confirmed cancellation', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn()
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), sink, probe))
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'revised' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'revised', delta: '施放咒語' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'cancelled' } })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'revised', transcript: '是房租有點太貴了。' })
    await Promise.resolve(); await Promise.resolve()
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    probe.emit('transport_event', { type: 'response.done', response: { id: 'cancelled', status: 'cancelled', output: [] } })
    await Promise.resolve(); await Promise.resolve()
    await vi.waitFor(() => expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toHaveLength(1))
    probe.emit('transport_event', { type: 'response.done', response: { id: 'cancelled', status: 'cancelled', output: [] } })
    expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toHaveLength(1)
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'command_reply_resumed' }))
    await handle.close('manual_stop')
  })

  it('does not add a replacement when a revised prefix never suppressed a response', async () => {
    const probe = makeAdapterProbe()
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe))
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'revised' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'revised', delta: '施放咒語' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'revised', transcript: '是房租有點太貴了。' })
    await Promise.resolve(); await Promise.resolve()
    probe.emit('transport_event', { type: 'response.created', response: { id: 'automatic' } })
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }))
    await handle.close('manual_stop')
  })

  it.each(['next_turn', 'close'])('abandons revised-prefix recovery on %s', async action => {
    const probe = makeAdapterProbe()
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe))
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'old' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'old', delta: '施放咒語' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'cancelled' } })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'old', transcript: '是房租有點太貴了。' })
    if (action === 'close') await handle.close('manual_stop')
    else probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'new' })
    probe.emit('transport_event', { type: 'response.done', response: { id: 'cancelled', status: 'cancelled', output: [] } })
    await Promise.resolve(); await Promise.resolve()
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    await handle.close('manual_stop')
  })

  it('ignores a partial arriving after that input already completed', async () => {
    const probe = makeAdapterProbe(), activity = vi.fn()
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onAudioActivity: activity })
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'done' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'done', transcript: '我們聊展覽。' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'done', delta: '施放咒語' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'ordinary' } })
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'ordinary' })
    expect(activity).toHaveBeenCalledWith('output_started')
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }))
    await handle.close('manual_stop')
  })

  it.each([false, true])('reports missing final ASR and releases ownership at the timeout (late prefix=%s)', async late => {
    vi.useFakeTimers()
    const probe = makeAdapterProbe(), sink = vi.fn(), transcript = vi.fn()
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), sink, probe))
    try {
      handle.onInputTranscriptCompleted!(transcript)
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'missing' })
      const commit = () => probe.emit('transport_event', { type: 'input_audio_buffer.committed', item_id: 'missing' })
      if (late) commit()
      probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'missing', delta: '施放咒語' })
      if (!late) commit()
      await vi.advanceTimersByTimeAsync(8001)
      expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'command_prefix_final_timeout' }))
      expect(transcript).not.toHaveBeenCalled()
      // No new speech event may be needed to release the stale command owner.
      probe.sendEvent.mockClear()
      probe.emit('transport_event', { type: 'response.created', response: { id: 'after-timeout' } })
      expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }))
      probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'next' })
      probe.sendEvent.mockClear()
      probe.emit('transport_event', { type: 'response.created', response: { id: 'ordinary' } })
      expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.cancel' }))
    } finally { await handle.close('manual_stop'); vi.useRealTimers() }
  })

  it('does not duplicate a new automatic reply arriving while revised-prefix cancellation is pending', async () => {
    const probe = makeAdapterProbe()
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), vi.fn(), probe))
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'revised' })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'revised', delta: '施放咒語' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'cancelled' } })
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'revised', transcript: '是房租有點太貴了。' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'automatic' } })
    probe.emit('transport_event', { type: 'response.done', response: { id: 'cancelled', status: 'cancelled', output: [] } })
    await Promise.resolve(); await Promise.resolve()
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    await handle.close('manual_stop')
  })

  it.each([false, true])('recovers a revised prefix after completed generation still has buffered audio (audio started=%s)', async started => {
    const probe = makeAdapterProbe(), activity = vi.fn()
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onAudioActivity: activity })
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'revised' })
    probe.emit('transport_event', { type: 'response.created', response: { id: 'buffered' } })
    probe.emit('transport_event', { type: 'response.done', response: { id: 'buffered', status: 'completed', output: [
      { type: 'message', content: [{ type: 'audio' }] },
    ] } })
    if (started) probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'buffered' })
    activity.mockClear()
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.delta', item_id: 'revised', delta: '施放咒語' })
    if (!started) probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'buffered' })
    expect(activity).toHaveBeenCalledWith('interrupted')
    expect(activity).not.toHaveBeenCalledWith('output_started')
    probe.emit('transport_event', { type: 'conversation.item.input_audio_transcription.completed', item_id: 'revised', transcript: '是房租有點太貴了。' })
    await Promise.resolve(); await Promise.resolve()
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create' }))
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'buffered' })
    await Promise.resolve(); await Promise.resolve()
    await vi.waitFor(() => expect(probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create')).toHaveLength(1))
    await handle.close('manual_stop')
  })

  it('cancels a late automatic response without clearing an application cue that is already playing', async () => {
    const probe = makeAdapterProbe(), activity = vi.fn(), transcript = vi.fn()
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onAudioActivity: activity })
    handle.onInputTranscriptCompleted!(transcript)
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started', item_id: 'spell' })
    const final = { type: 'conversation.item.input_audio_transcription.completed', item_id: 'spell', transcript: '施放咒語點亮銀燈' }
    probe.emit('transport_event', final)
    handle.speakVerbatim('施放咒語')
    const request = probe.sendEvent.mock.calls.find(([e]) => e.type === 'response.create')![0] as any
    probe.emit('transport_event', { type: 'response.created', response: { id: 'cue', metadata: request.response.metadata } })
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'cue' })
    activity.mockClear(); probe.sendEvent.mockClear(); probe.interrupt.mockClear()
    probe.emit('transport_event', { type: 'response.created', response: { id: 'late-automatic' } })
    probe.emit('transport_event', final)
    expect(probe.sendEvent).toHaveBeenCalledWith({ type: 'response.cancel', response_id: 'late-automatic' })
    expect(probe.sendEvent).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'output_audio_buffer.clear' }))
    expect(activity).not.toHaveBeenCalledWith('interrupted')
    expect(probe.interrupt).not.toHaveBeenCalled()
    expect(transcript).toHaveBeenCalledTimes(1)
    await handle.close('manual_stop')
  })

  it("sends operator-authored scene dialogue as one best-effort verbatim Realtime message", () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));

    handle.speakVerbatim("The mirror awakens.");

    expect(probe.sendMessage).not.toHaveBeenCalled();
    expect(probe.sendEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'response.create', response: expect.objectContaining({
      conversation: 'none', tool_choice: 'none', input: [], instructions: expect.stringContaining('\nThe mirror awakens.'),
    }) }));
  });

  it.each([false, true])('cancels its own scene cue across unrelated output and generation completion (done=%s)', (done) => {
    const probe = makeAdapterProbe();
    const transport = createDeterministicRealtimeTransport();
    const sendEvent = vi.spyOn(transport, 'sendEvent').mockImplementation(() => {});
    vi.spyOn(transport, 'sendMessage').mockImplementation(() => {});
    const audio = { muted: false } as HTMLAudioElement;
    const onAudioActivity = vi.fn();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), audioElement: audio,
      onAudioActivity,
      dependencies: { ...probe.dependencies, createTransport: () => transport } });
    const abort = new AbortController();
    const finished = vi.fn();
    handle.speakVerbatim('Synthetic scene cue.', abort.signal, finished);
    expect(sendEvent).toHaveBeenCalledWith(expect.objectContaining({ response: expect.objectContaining({ tool_choice: 'none' }) }));
    const request = sendEvent.mock.calls[0][0] as unknown as { response: { metadata: { mirror_scene_cue: string } } };
    const response = { id: 'cue-response', status: 'completed', metadata: request.response.metadata };
    probe.emit('transport_event', { type: 'output_audio_buffer.stopped', response_id: 'previous' });
    if (done) {
      probe.emit('transport_event', { type: 'response.created', response });
      probe.emit('transport_event', { type: 'response.done', response });
    }
    abort.abort();
    expect(audio.muted).toBe(true);
    probe.emit('transport_event', { type: 'output_audio_buffer.started', response_id: 'cue-response' });
    expect(onAudioActivity).toHaveBeenCalledWith('interrupted');
    expect(onAudioActivity).not.toHaveBeenCalledWith('output_started');
    if (!done) {
      probe.emit('transport_event', { type: 'response.created', response });
      expect(sendEvent).toHaveBeenCalledWith({ type: 'response.cancel', response_id: 'cue-response' });
      probe.emit('transport_event', { type: 'response.done', response });
    }
    expect(sendEvent).toHaveBeenCalledWith({ type: 'output_audio_buffer.clear' });
    expect(audio.muted).toBe(true);
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'unrelated' });
    expect(audio.muted).toBe(true);
    probe.emit('transport_event', { type: 'output_audio_buffer.cleared', response_id: 'cue-response' });
    expect(audio.muted).toBe(false);
    expect(finished).toHaveBeenCalledTimes(1);
    handle.speakVerbatim('Next synthetic cue.', new AbortController().signal);
    expect(sendEvent.mock.calls.filter(([event]) => event.type === 'response.create')).toHaveLength(2);
  });

  it.each([true, false])('releases a cancelled cue at response.done only when it produced no audio (silent=%s)', async (silent) => {
    vi.useFakeTimers();
    try {
      const probe = makeAdapterProbe(), onFailure = vi.fn(), finished = vi.fn();
      const audio = { muted: false } as HTMLAudioElement;
      const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), audioElement: audio, onFailure });
      const abort = new AbortController();
      handle.speakVerbatim('Synthetic scene cue.', abort.signal, finished);
      const requests = () => probe.sendEvent.mock.calls.filter(([e]) => e.type === 'response.create');
      const metadata = (requests()[0][0] as any).response.metadata;
      probe.emit('transport_event', { type: 'response.created', response: { id: 'cue-response', metadata } });
      // The next spell aborts the line before any of its audio exists.
      abort.abort();
      expect(probe.sendEvent).toHaveBeenCalledWith({ type: 'response.cancel', response_id: 'cue-response' });
      expect(audio.muted).toBe(true);
      const output = silent ? [] : [{ type: 'message', content: [{ type: 'output_audio', transcript: '' }] }];
      probe.emit('transport_event', { type: 'response.done', response: { id: 'cue-response', status: 'cancelled', metadata, output } });
      // An empty buffer never acknowledges its clear; audio that exists still must.
      expect(audio.muted).toBe(!silent);
      expect(finished).toHaveBeenCalledTimes(silent ? 1 : 0);
      if (silent) {
        handle.speakVerbatim('Next synthetic cue.', new AbortController().signal);
        expect(requests()).toHaveLength(2);
      }
      await vi.advanceTimersByTimeAsync(8000);
      expect(onFailure).toHaveBeenCalledTimes(silent ? 0 : 1);
    } finally { vi.useRealTimers(); }
  });

  it.each([false, true])('recovers visibly from missing cancellation acknowledgements or transport failure (throws=%s)', async (throws) => {
    vi.useFakeTimers();
    try {
      const probe = makeAdapterProbe();
      const transport = createDeterministicRealtimeTransport();
      const sendEvent = vi.spyOn(transport, 'sendEvent').mockImplementation(event => { if (throws && event.type === 'response.cancel') throw Error('transport_closed'); });
      vi.spyOn(transport, 'sendMessage').mockImplementation(() => {});
      const onFailure = vi.fn();
      const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), onFailure,
        dependencies: { ...probe.dependencies, createTransport: () => transport } });
      const abort = new AbortController();
      handle.speakVerbatim('Synthetic cue.', abort.signal);
      if (throws) {
        const request = sendEvent.mock.calls[0][0] as unknown as { response: { metadata: { mirror_scene_cue: string } } };
        probe.emit('transport_event', { type: 'response.created', response: { id: 'cue-response', metadata: request.response.metadata } });
      }
      abort.abort();
      await vi.advanceTimersByTimeAsync(8000);
      expect(onFailure).toHaveBeenCalledWith(expect.objectContaining({ reason: 'scene_dialogue_cancel_failed' }));
      expect(probe.close).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });

  it("projects raw actual-output and VAD activity for the avatar without transcript timing", () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const onAudioActivity = vi.fn();

    createRealtimeSession({
      ...makeSessionInput(makeSnapshot(), eventSink, probe),
      onAudioActivity,
    });

    probe.emit("transport_event", {
      type: "input_audio_buffer.speech_started",
      realtimeSessionId: "session-a",
    });
    probe.emit("transport_event", {
      type: "input_audio_buffer.speech_stopped",
      realtimeSessionId: "session-a",
    });
    probe.emit("transport_event", {
      type: "output_audio_buffer.started",
      realtimeSessionId: "session-a",
    });
    probe.emit("transport_event", { type: "output_audio_buffer.cleared", realtimeSessionId: "session-a" });
    probe.emit("transport_event", {
      type: "output_audio_buffer.stopped",
      realtimeSessionId: "session-a",
    });

    expect(onAudioActivity.mock.calls).toEqual([
      ["speech_started"],
      ["speech_stopped"],
      ["output_started"],
      ["interrupted"],
      ["output_stopped"],
    ]);
  });

  it("requests dormant once after the model invokes the payload-free sleep tool and goodbye audio stops", async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const onReturnToDormant = vi.fn(async () => undefined);

    createRealtimeSession({
      ...makeSessionInput(makeSnapshot(), eventSink, probe),
      onReturnToDormant,
    });

    const agentOptions = probe.agentConstructorCalls[0]?.[0] as {
      readonly tools: readonly {
        readonly name: string;
        readonly parameters: Record<string, unknown>;
        invoke(context: unknown, input: string): Promise<unknown>;
      }[];
    };
    const sleepTool = agentOptions.tools[0];
    expect(sleepTool).toMatchObject({
      name: "return_to_dormant",
      parameters: {
        type: "object",
        properties: {},
        required: [],
        additionalProperties: false,
      },
    });

    await sleepTool?.invoke({}, "{}");
    probe.emit('agent_tool_end', {}, agentOptions, sleepTool, 'sleep_requested', {});
    const request = probe.sendEvent.mock.calls[0][0];
    probe.emit('transport_event', { type: 'response.created', response: { id: 'farewell', metadata: request.response.metadata } });
    expect(onReturnToDormant).not.toHaveBeenCalled();

    probe.emit("transport_event", {
      type: "output_audio_buffer.stopped",
      realtimeSessionId: "session-a",
    });
    await Promise.resolve();
    expect(onReturnToDormant).not.toHaveBeenCalled();

    probe.emit("transport_event", {
      type: "output_audio_buffer.started",
      response_id: 'farewell',
      realtimeSessionId: "session-a",
    });
    probe.emit("transport_event", {
      type: "output_audio_buffer.stopped",
      response_id: 'farewell',
      realtimeSessionId: "session-a",
    });
    await Promise.resolve();
    expect(onReturnToDormant).toHaveBeenCalledTimes(1);

    probe.emit("transport_event", {
      type: "output_audio_buffer.stopped",
      realtimeSessionId: "session-a",
    });
    await Promise.resolve();
    expect(onReturnToDormant).toHaveBeenCalledTimes(1);
  });

  it("does not count pre-tool acknowledgement audio as the configured farewell", async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const onReturnToDormant = vi.fn(async () => undefined);

    createRealtimeSession({
      ...makeSessionInput(makeSnapshot(), eventSink, probe),
      onReturnToDormant,
    });

    const agentOptions = probe.agentConstructorCalls[0]?.[0] as {
      readonly tools: readonly {
        description: string;
        invoke(context: unknown, input: string): Promise<unknown>;
      }[];
    };
    const sleepTool = agentOptions.tools[0];

    probe.emit("transport_event", {
      type: "output_audio_buffer.started",
      realtimeSessionId: "session-a",
    });
    await sleepTool?.invoke({}, "{}");
    probe.emit('agent_tool_end', {}, agentOptions, sleepTool, 'sleep_requested', {});
    const request = probe.sendEvent.mock.calls[0][0];
    probe.emit('transport_event', { type: 'response.created', response: { id: 'farewell', metadata: request.response.metadata } });
    probe.emit("transport_event", {
      type: "output_audio_buffer.stopped",
      realtimeSessionId: "session-a",
    });
    await Promise.resolve();

    expect(onReturnToDormant).not.toHaveBeenCalled();
    probe.emit("transport_event", { type: "output_audio_buffer.started", response_id: 'farewell', realtimeSessionId: "session-a" });
    probe.emit("transport_event", { type: "output_audio_buffer.stopped", response_id: 'farewell', realtimeSessionId: "session-a" });
    await Promise.resolve();
    expect(onReturnToDormant).toHaveBeenCalledTimes(1);
  });

  it("greets once after successful connection using only the configured text", async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), eventSink, probe), wakeGreeting: "Welcome." });
    expect(probe.sendMessage).not.toHaveBeenCalled();
    await handle.connect(); await handle.connect();
    expect(probe.sendMessage).not.toHaveBeenCalled();
    expect(probe.sendEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'response.create', response: expect.objectContaining(buildSpeechResponse('Welcome.', '')) }));
    // Only the greeting response forbids tools; visitor sleep commands remain available.
    expect(probe.agentConstructorCalls[0]?.[0]).toMatchObject({ tools: expect.arrayContaining([
      expect.objectContaining({ name: 'return_to_dormant' }), expect.objectContaining({ name: 'play_media' })]) });
    expect(JSON.stringify(eventSink.mock.calls)).not.toContain("Welcome.");
  });
  it('connects and processes visitor audio while only the greeting waits for presentation', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), onAudioActivity = vi.fn();
    let reveal!: () => void;
    const waiting = new Promise<void>(resolve => { reveal = resolve; });
    const waitForWakePresentation = vi.fn(() => waiting);
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe),
      wakeGreeting: 'Synthetic greeting.', waitForWakePresentation, onAudioActivity });
    await handle.connect(); await handle.connect();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ event: 'realtime_ready' }));
    expect(waitForWakePresentation).toHaveBeenCalledOnce();
    expect(probe.sendEvent).not.toHaveBeenCalled();
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_stopped' });
    expect(onAudioActivity).toHaveBeenCalledWith('speech_stopped');
    reveal(); for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(probe.sendEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ type: 'response.create', response: expect.objectContaining(buildSpeechResponse('Synthetic greeting.', '')) }));
    await handle.connect();
    expect(probe.sendEvent).toHaveBeenCalledOnce();
    expect(JSON.stringify(sink.mock.calls)).not.toContain('Synthetic greeting.');
    await handle.close('user_requested');
  });

  it.each(['visitor', 'close', 'interrupt'] as const)('suppresses a late greeting after %s and aborts the visual wait', async action => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    let reveal!: () => void;
    let signal!: AbortSignal;
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), wakeGreeting: 'Synthetic greeting.',
      waitForWakePresentation: abort => { signal = abort; return new Promise<void>(resolve => { reveal = resolve; }); } });
    await handle.connect();
    if (action === 'visitor') probe.emit('transport_event', { type: 'input_audio_buffer.speech_started' });
    if (action === 'close') await handle.close('user_requested');
    if (action === 'interrupt') await handle.interrupt();
    expect(signal.aborted).toBe(true);
    reveal(); for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(probe.sendEvent).not.toHaveBeenCalled();
    const reason = action === 'visitor' ? 'wake_greeting_cancelled_visitor_speech'
      : action === 'close' ? 'wake_greeting_cancelled_close' : 'wake_greeting_cancelled_interrupt';
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason }));
    await handle.close('user_requested');
  });

  it('suppresses the greeting when visitor speech begins before connection completes', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), waitForWakePresentation = vi.fn(async () => undefined);
    let connected!: () => void;
    probe.connect.mockImplementationOnce(() => new Promise<void>(resolve => { connected = resolve; }));
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe),
      wakeGreeting: 'Synthetic greeting.', waitForWakePresentation });
    const connecting = handle.connect();
    probe.emit('transport_event', { type: 'input_audio_buffer.speech_started' });
    connected(); await connecting;
    expect(waitForWakePresentation).not.toHaveBeenCalled(); expect(probe.sendEvent).not.toHaveBeenCalled();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ event: 'realtime_ready' }));
    await handle.close('user_requested');
  });

  it.each(['cancel', 'failure'] as const)('keeps the connection ready after presentation gate %s', async outcome => {
    const probe = makeAdapterProbe(), sink = vi.fn();
    const error = new Error('synthetic gate failure');
    if (outcome === 'cancel') error.name = 'AbortError';
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), wakeGreeting: 'Synthetic greeting.',
      waitForWakePresentation: async () => { throw error; } });
    await expect(handle.connect()).resolves.toBeUndefined();
    for (let i = 0; i < 4; i++) await Promise.resolve();
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ event: 'realtime_ready' }));
    expect(sink.mock.calls.some(([event]) => event.event === 'realtime_connect_failed')).toBe(false);
    expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: outcome === 'cancel' ? 'wake_greeting_gate_cancelled' : 'wake_greeting_gate_failed' }));
    expect(probe.sendEvent).toHaveBeenCalledTimes(outcome === 'cancel' ? 0 : 1);
    expect(JSON.stringify(sink.mock.calls)).not.toContain('synthetic gate failure');
    await handle.close('user_requested');
  });

  it('bounds an unresponsive greeting dependency without blocking readiness', async () => {
    vi.useFakeTimers();
    const probe = makeAdapterProbe(), sink = vi.fn();
    let signal!: AbortSignal;
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), wakeGreeting: 'Synthetic greeting.',
      waitForWakePresentation: abort => { signal = abort; return new Promise<void>(() => {}); } });
    try {
      await handle.connect();
      expect(probe.sendEvent).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(10250);
      expect(probe.sendEvent).toHaveBeenCalledOnce();
      expect(sink).toHaveBeenCalledWith(expect.objectContaining({ reason: 'wake_greeting_gate_timeout' }));
      expect(vi.getTimerCount()).toBe(0);
      expect(signal.aborted).toBe(true);
    } finally { await handle.close('user_requested'); vi.useRealTimers(); }
  });

  it("uses the configured farewell rather than a hardcoded response", async () => {
    const probe = makeAdapterProbe();
    createRealtimeSession({ ...makeSessionInput(makeSnapshot(), vi.fn(), probe), sleepFarewell: "Rest now." });
    const options = probe.agentConstructorCalls[0]?.[0] as { tools: { invoke(context: unknown, input: string): Promise<unknown> }[] };
    expect(isBackgroundResult(await options.tools[0]!.invoke({}, "{}"))).toBe(true);
    probe.emit('agent_tool_end', {}, options, options.tools[0], 'sleep_requested', {});
    expect(probe.sendEvent.mock.calls[0][0].response.instructions).toContain('\nRest now.');
    expect(probe.interrupt).not.toHaveBeenCalled();
  });

  it("instructs the sleep tool path to say only the Persona goodbye", async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();

    createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));

    const agentOptions = probe.agentConstructorCalls[0]?.[0] as {
      readonly instructions: string;
      readonly tools: readonly {
        readonly description: string;
        invoke(context: unknown, input: string): Promise<unknown>;
      }[];
    };
    expect(agentOptions.tools[0]?.description).toContain('application supplies farewell audio');
    expect(agentOptions.instructions).toContain(
      'as a farewell',
    );
    expect(isBackgroundResult(await agentOptions.tools[0]?.invoke({}, "{}"))).toBe(true);
  });

  it.each([false, true])("configures the noisy-room profile with Live dialogue enabled = %s", (usesLive) => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const snapshot = Object.freeze({
      ...makeSnapshot(),
      ...(usesLive ? { realtimeDialogue: LIVE_CONFIG.model } : {}),
      turnDetectionProfile: "server-vad-noisy",
    });

    createRealtimeSession(makeSessionInput(snapshot, eventSink, probe));

    const options = probe.constructorCalls[0]?.[1] as Record<string, unknown>;
    expect(options).toMatchObject({
      model: usesLive ? LIVE_CONFIG.cueModel : snapshot.realtimeDialogue,
      config: {
        audio: {
          input: {
            noiseReduction: { type: "far_field" },
            transcription: {
              model: "configured-transcription-model",
              languages: ["zh-tw", "en"],
              keywords: ["魔鏡阿魔鏡", "恭送渡鴉大人", "在雲上找找"],
            },
            turnDetection: {
              type: "server_vad",
              threshold: 0.7,
              prefixPaddingMs: 300,
              silenceDurationMs: 900,
              createResponse: !usesLive,
              interruptResponse: true,
            },
          },
        },
      },
    });
  });

  it("honors the already-versioned strict semantic profile instead of rejecting it at runtime", () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const snapshot = Object.freeze({
      ...makeSnapshot(),
      turnDetectionProfile: "semantic-vad-strict",
    });

    createRealtimeSession(makeSessionInput(snapshot, eventSink, probe));

    const options = probe.constructorCalls[0]?.[1] as Record<string, unknown>;
    expect(options).toMatchObject({
      config: {
        audio: {
          input: {
            turnDetection: {
              type: "semantic_vad",
              eagerness: "low",
              createResponse: true,
              interruptResponse: true,
            },
          },
        },
      },
    });
  });

  it("passes the frozen config snapshot to the official session and connects once", async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const snapshot = makeSnapshot();
    const handle = createRealtimeSession(makeSessionInput(snapshot, eventSink, probe));

    await handle.connect();
    await handle.connect();

    expect(probe.connect).toHaveBeenCalledTimes(1);
    expect(probe.connect).toHaveBeenCalledWith({ apiKey: "opaque-transient-input" });
    const options = probe.constructorCalls[0]?.[1] as Record<string, unknown>;
    expect(options).toMatchObject({
      model: snapshot.realtimeDialogue,
      historyStoreAudio: false,
      tracingDisabled: true,
      config: {
        tracing: null,
        audio: {
          input: {
            transcription: { model: snapshot.inputTranscription },
            turnDetection: { type: "semantic_vad", interruptResponse: true },
          },
          output: { voice: snapshot.voice },
        },
        reasoning: { effort: snapshot.reasoningEffort },
      },
    });
    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({
      event: "realtime_ready",
      status: "success",
    }));
  });

  it.each([
    ["bad request", new Error('Realtime call request failed with status 400 :: Model "mock-realtime-dialogue-v1" is not supported'), "start_connect_bad_request"],
    ["authentication", { status: 401 }, "start_connect_auth_failed"],
    ["permission", { response: { status: 403 } }, "start_connect_permission_failed"],
    ["not found", { statusCode: 404 }, "start_connect_not_found"],
    ["rate limit", { status: 429 }, "start_connect_rate_limited"],
    ["service", { status: 503 }, "start_connect_service_unavailable"],
    ["network", { code: "ECONNRESET" }, "start_connect_network_failed"],
    ["unknown", new Error("opaque-provider-detail"), "start_connect_transport_failed"],
  ] as const)("classifies %s failures without parsing provider model names", async (_name, failure, expectedToken) => {
    const probe = makeAdapterProbe();
    probe.connect.mockRejectedValueOnce(failure);
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));

    await expect(handle.connect()).rejects.toMatchObject({ reason: "connect_failed" });

    expect(handle.getLastConnectFailureToken?.()).toBe(expectedToken);
    expect(JSON.stringify(eventSink.mock.calls)).not.toContain("mock-realtime-dialogue-v1");
  });

  it("preserves a classified transport-event failure and reports a valid runtime reason", async () => {
    const probe = makeAdapterProbe();
    let rejectConnect!: (reason: unknown) => void;
    probe.connect.mockReturnValueOnce(new Promise<void>((_resolve, reject) => {
      rejectConnect = reject;
    }));
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const onFailure = vi.fn();
    const handle = createRealtimeSession({
      ...makeSessionInput(makeSnapshot(), eventSink, probe),
      onFailure,
    });

    const connecting = handle.connect();
    probe.emit("transport_event", {
      type: "error",
      error: {
        type: "invalid_request_error",
        code: "invalid_value",
        param: "session.reasoning.effort",
      },
      realtimeSessionId: handle.realtimeSessionId,
    });
    rejectConnect(new Error("opaque-provider-detail"));

    await expect(connecting).rejects.toMatchObject({ reason: "connect_failed" });
    expect(handle.getLastConnectFailureToken?.()).toBe(
      "start_connect_bad_request_session_reasoning_effort",
    );
    expect(onFailure).toHaveBeenCalledWith({
      kind: "connect",
      realtimeSessionId: "session-a",
      reason: "start_connect_bad_request_session_reasoning_effort",
    });
  });

  it("keeps runtime model catalogs out of source diagnostics", async () => {
    const { readFile } = await import("node:fs/promises");
    const source = await readFile(
      new URL("../../src/renderer/realtime/realtime-session-adapter.ts", import.meta.url),
      "utf8",
    );

    expect(source).not.toMatch(/gpt-(?:realtime|4o)/);
    expect(source).not.toContain("supported_");
    expect(source).not.toContain("model_unsupported_mentions_");
  });

  it("uses realtimeSessionId as the stale-event authority and emits metadata only", () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    eventSink.mockClear();

    probe.emit("transport_event", {
      type: "ready",
      realtimeSessionId: handle.realtimeSessionId,
      content: "opaque-current-content",
    });
    probe.emit("transport_event", {
      type: "ready",
      realtimeSessionId: "old-session",
      content: "opaque-stale-content",
    });

    expect(eventSink.mock.calls.map(([event]) => event.event)).toEqual([
      "realtime_ready",
      "realtime_stale_event",
    ]);
    expect(JSON.stringify(eventSink.mock.calls)).not.toContain("opaque-current-content");
    expect(JSON.stringify(eventSink.mock.calls)).not.toContain("opaque-stale-content");
  });

  it("delivers only actual output-audio stop events and disposes listeners", () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    const listener = vi.fn<() => void>();
    const dispose = handle.onOutputAudioBufferStopped(listener);

    probe.emit("transport_event", { type: "audio_stopped", realtimeSessionId: handle.realtimeSessionId });
    probe.emit("transport_event", { type: "output_audio_buffer.stopped", realtimeSessionId: handle.realtimeSessionId });
    dispose();
    probe.emit("transport_event", { type: "output_audio_buffer.stopped", realtimeSessionId: handle.realtimeSessionId });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('pairs input-item creation with its completed transcript only inside renderer RAM', () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    const created = vi.fn<(itemId: string) => void>();
    const listener = vi.fn<(input: { itemId: string; transcript: string }) => void>();
    const disposeCreated = handle.onInputItemCreated?.(created);
    const dispose = handle.onInputTranscriptCompleted?.(listener);

    probe.emit('transport_event', {
      type: 'input_audio_buffer.committed',
      realtimeSessionId: handle.realtimeSessionId,
      item_id: 'item-private-turn',
    });

    probe.emit('transport_event', {
      type: 'conversation.item.input_audio_transcription.completed',
      realtimeSessionId: handle.realtimeSessionId,
      item_id: 'item-private-turn',
      transcript: 'private completed turn',
    });
    disposeCreated?.();
    dispose?.();
    probe.emit('transport_event', {
      type: 'conversation.item.input_audio_transcription.completed',
      realtimeSessionId: handle.realtimeSessionId,
      item_id: 'item-second-turn',
      transcript: 'second private turn',
    });

    expect(created).toHaveBeenCalledWith('item-private-turn');
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ itemId: 'item-private-turn', transcript: 'private completed turn' });
    expect(JSON.stringify(eventSink.mock.calls)).not.toContain('private completed turn');
  });

  it('interrupts media on the exact configured wake phrase, once per input, without a second microphone', async () => {
    const probe = makeAdapterProbe(), sink = vi.fn(), onMediaRequest = vi.fn(async () => 'accepted' as const);
    const handle = createRealtimeSession({ ...makeSessionInput(makeSnapshot(), sink, probe), onMediaRequest,
      avatar: { name: 'QA', personality: '', speakingStyle: '', wakeGreeting: '', sleepFarewell: '', wakePhrase: 'Mirror wake' } });
    handle.setMediaPlayback?.(true);
    probe.interrupt.mockClear();
    const event = { type: 'conversation.item.input_audio_transcription.completed', realtimeSessionId: handle.realtimeSessionId, item_id: 'wake-media', transcript: 'Mirror wake!' };
    probe.emit('transport_event', { ...event, item_id: 'not-wake', transcript: 'Do not say Mirror wake' });
    expect(onMediaRequest).not.toHaveBeenCalled();
    probe.emit('transport_event', event); probe.emit('transport_event', event);
    await Promise.resolve(); await Promise.resolve();
    expect(onMediaRequest).toHaveBeenCalledExactlyOnceWith({ action: 'stop' }, expect.objectContaining({ realtimeSessionId: handle.realtimeSessionId }));
    expect(probe.interrupt).toHaveBeenCalledOnce();
    expect(JSON.stringify(sink.mock.calls)).not.toContain('Mirror wake');
  });

  it('reports transcript_unavailable without exposing an incomplete input item', () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));
    const listener = vi.fn();
    handle.onInputTranscriptCompleted?.(listener);
    eventSink.mockClear();

    probe.emit('transport_event', {
      type: 'conversation.item.input_audio_transcription.completed',
      realtimeSessionId: handle.realtimeSessionId,
      item_id: 'item-missing-transcript',
    });

    expect(listener).not.toHaveBeenCalled();
    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({
      event: 'realtime_observer_event', status: 'degraded', reason: 'transcript_unavailable',
    }));
  });

  it("reports observer failures without failing the session", () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const onFailure = vi.fn();
    const handle = createRealtimeSession({
      ...makeSessionInput(makeSnapshot(), eventSink, probe),
      onFailure,
    });
    handle.onOutputAudioBufferStopped(() => {
      throw new Error("opaque-listener-detail");
    });
    eventSink.mockClear();

    probe.emit("transport_event", {
      type: "output_audio_buffer.stopped",
      realtimeSessionId: handle.realtimeSessionId,
    });

    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({
      event: "realtime_observer_event",
      status: "degraded",
      reason: "output_playback_listener_failed",
    }));
    expect(onFailure).not.toHaveBeenCalled();
    expect(JSON.stringify(eventSink.mock.calls)).not.toContain("opaque-listener-detail");
  });

  it("closes idempotently and makes late playback subscriptions no-ops", async () => {
    const probe = makeAdapterProbe();
    const eventSink = vi.fn<(event: RealtimeMetadataEvent) => void>();
    const handle = createRealtimeSession(makeSessionInput(makeSnapshot(), eventSink, probe));

    await handle.close("user_requested");
    await handle.close("user_requested");
    const listener = vi.fn();
    handle.onOutputAudioBufferStopped(listener)();

    expect(probe.close).toHaveBeenCalledTimes(1);
    expect(listener).not.toHaveBeenCalled();
    expect(eventSink).toHaveBeenCalledWith(expect.objectContaining({
      event: "realtime_observer_event",
      reason: "output_playback_subscription_closed",
    }));
  });
});
