import { backgroundResult } from '@openai/agents/realtime'
import { describe, expect, it, vi } from 'vitest'
import { createLiveDelegation, type LiveTaskHooks } from '../../src/renderer/realtime/live-delegation'

const wrap = (event: Record<string, unknown>, delegationId: string | null = 'delegation_1') =>
  ({ type: 'response.event', delegation_id: delegationId, event })
const created = (id = 'resp_1', delegation = 'delegation_1') =>
  wrap({ type: 'response.created', response: { id, status: 'in_progress' } }, delegation)
const final = (id = 'resp_1', delegation = 'delegation_1') =>
  wrap({ type: 'response.completed', response: { id, status: 'completed', output: [] } }, delegation)
const call = (id = 'call_1', name = 'find_media', args = '{}', delegation = 'delegation_1') =>
  wrap({ type: 'response.output_item.done', item: { type: 'function_call', status: 'completed', call_id: id, name, arguments: args } }, delegation)

function fixture(visitorTurn?: () => number, task?: LiveTaskHooks) {
  const send = vi.fn(), report = vi.fn()
  const finalized = vi.fn()
  const invoke = vi.fn<(name: string, args: string, turn?: number) => Promise<unknown>>().mockResolvedValue({ status: 'accepted' })
  const handler = createLiveDelegation({ send, report, invoke, visitorTurn, task, finalized })
  return { ...handler, invoke, send, report, finalized }
}

describe('GPT-Live Responses delegation', () => {
  describe('Mirror Chat skill ownership', () => {
    const start = (id: string) => ({ type: 'session.delegation.created', delegation: { target: 'responses', id } })
    function taskFixture() {
      let turn = 1
      const begin = vi.fn(), end = vi.fn()
      const preserves = vi.fn((owner: number, name: string) => owner === 1 && ['search_youtube', 'play_youtube'].includes(name))
      const x = fixture(() => turn, { begin, end, preserves })
      return { ...x, begin, end, preserves, nextTurn: () => ++turn }
    }

    it('keeps an in-flight search across interleaved chatter and sends an accepted continuation once', async () => {
      const x = taskFixture()
      let release!: (value: unknown) => void
      x.invoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      x.handle(start('a'))
      x.handle(created('r1', 'a'))
      x.handle(call('search', 'search_youtube', '{}', 'a'))
      x.handle(final('r1', 'a'))
      await vi.waitFor(() => expect(x.invoke).toHaveBeenCalledOnce())
      x.nextTurn()
      x.handle(start('b'))
      x.handle(created('r2', 'b'))
      x.handle(final('r2', 'b'))
      expect(x.finalized).toHaveBeenCalledExactlyOnceWith(2)
      expect(x.end).toHaveBeenCalledExactlyOnceWith(2)
      release({ status: 'accepted' })
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(2))
      x.handle(created('r3', 'a'))
      x.handle(call('play', 'play_youtube', '{}', 'a'))
      x.handle(final('r3', 'a'))
      x.handle(final('r3', 'a'))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(4))
      expect(x.begin.mock.calls).toEqual([[1], [2]])
      expect(x.invoke.mock.calls).toEqual([['search_youtube', '{}', 1], ['play_youtube', '{}', 1]])
      expect(x.send.mock.calls.map(([event]) => event.type)).toEqual([
        'response.item.create', 'response.create', 'response.item.create', 'response.create',
      ])
      x.handle(created('r4', 'a'))
      x.handle(final('r4', 'a'))
      expect(x.finalized.mock.calls).toEqual([[2], [1]])
      expect(x.end.mock.calls).toEqual([[2], [1]])
    })

    it('associates interleaved incomplete responses with their own delegation and rejects unrelated outdated tools', async () => {
      const x = taskFixture()
      x.handle(start('a'))
      x.handle(created('r1', 'a'))
      x.handle(call('generic', 'memory', '{}', 'a'))
      x.nextTurn()
      x.handle(start('b'))
      x.handle(created('r2', 'b'))
      x.handle(call('current', 'set_reply_language', '{}', 'b'))
      x.handle(final('r1', 'a'))
      x.handle(final('r2', 'b'))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(3))
      expect(x.invoke).toHaveBeenCalledExactlyOnceWith('set_reply_language', '{}', 2)
      expect(JSON.parse(x.send.mock.calls[0][0].item.output).status).toBe('ignored')
      expect(x.end).toHaveBeenCalledExactlyOnceWith(1)
      x.handle(start('a'))
      x.handle(created('r3', 'a'))
      x.handle(call('late', 'play_youtube', '{}', 'a'))
      x.handle(final('r3', 'a'))
      await Promise.resolve()
      expect(x.invoke).toHaveBeenCalledOnce()
      expect(x.begin.mock.calls).toEqual([[1], [2]])
    })

    it('allows the provider to correlate a continuation without a delegation id and blocks uncorrelated late work', async () => {
      const x = taskFixture()
      x.handle(created('r1', 'a'))
      x.handle(call('search', 'search_youtube', '{}', 'a'))
      x.handle(final('r1', 'a'))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(2))
      const client_event_id = x.send.mock.calls[1][0].event_id
      x.nextTurn()
      const unowned = (id: string) => wrap({ type: 'response.created', response: { id } }, null)
      x.handle(unowned('unrelated'))
      x.handle(wrap({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'fake', name: 'memory', arguments: '{}' } }, null))
      x.handle(wrap({ type: 'response.completed', response: { id: 'unrelated', status: 'completed' } }, null))
      x.handle({ ...unowned('r2'), client_event_id })
      x.handle(wrap({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'play', name: 'play_youtube', arguments: '{}' } }, null))
      x.handle(wrap({ type: 'response.completed', response: { id: 'r2', status: 'completed' } }, null))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(4))
      expect(x.invoke.mock.calls).toEqual([['search_youtube', '{}', 1], ['play_youtube', '{}', 1]])
      x.handle({ ...unowned('replayed'), client_event_id })
      expect(x.report).toHaveBeenCalledWith('live_delegation_stale')
      expect(x.begin).toHaveBeenCalledExactlyOnceWith(1)
    })

    it('does not continue a superseded rejection, but preserves current-turn failure messages', async () => {
      const x = taskFixture()
      x.invoke.mockResolvedValue({ status: 'rejected' })
      x.handle(created('r1', 'a'))
      x.nextTurn()
      x.handle(call('search', 'search_youtube', '{}', 'a'))
      x.handle(final('r1', 'a'))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledOnce())
      expect(x.end).toHaveBeenCalledExactlyOnceWith(1)
      x.handle(created('r2', 'a'))
      x.handle(call('play', 'play_youtube', '{}', 'a'))
      x.handle(final('r2', 'a'))
      x.handle(created('r3', 'b'))
      x.handle(call('current', 'memory', '{}', 'b'))
      x.handle(final('r3', 'b'))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(3))
      expect(x.invoke.mock.calls).toEqual([['search_youtube', '{}', 1], ['memory', '{}', 2]])
      expect(x.send.mock.calls[2][0].type).toBe('response.create')
    })

    it.each(['reset', 'close'] as const)('invalidates every pending response on %s', async operation => {
      const x = taskFixture()
      let release!: (value: unknown) => void
      x.invoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      x.handle(created('r1', 'a'))
      x.handle(call('search', 'search_youtube', '{}', 'a'))
      x.handle(final('r1', 'a'))
      await vi.waitFor(() => expect(x.invoke).toHaveBeenCalledOnce())
      x.nextTurn()
      x.handle(created('r2', 'b'))
      x.handle(call('new', 'memory', '{}', 'b'))
      x.handle(final('r2', 'b'))
      x[operation]()
      release({ status: 'accepted' })
      x.handle(created('r3', 'a'))
      x.handle(final('r3', 'a'))
      await new Promise(resolve => setImmediate(resolve))
      expect(x.invoke).toHaveBeenCalledExactlyOnceWith('search_youtube', '{}', 1)
      expect(x.send).not.toHaveBeenCalled()
      expect(x.finalized).not.toHaveBeenCalled()
    })

    it('rejects a continuation from the session before reset even if it supplies a new delegation id', async () => {
      const x = taskFixture()
      x.handle(created('r1', 'a'))
      x.handle(call('search', 'search_youtube', '{}', 'a'))
      x.handle(final('r1', 'a'))
      await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(2))
      const client_event_id = x.send.mock.calls[1][0].event_id
      x.reset()
      x.nextTurn()
      x.handle({ ...start('late'), client_event_id })
      x.handle({ ...created('r2', 'late'), client_event_id })
      x.handle(call('play', 'play_youtube', '{}', 'late'))
      x.handle(final('r2', 'late'))
      await Promise.resolve()
      expect(x.begin).toHaveBeenCalledExactlyOnceWith(1)
      expect(x.invoke).toHaveBeenCalledExactlyOnceWith('search_youtube', '{}', 1)
      expect(x.send).toHaveBeenCalledTimes(2)
      expect(x.report).toHaveBeenCalledWith('live_delegation_stale')
    })

    it('reports a terminal error to its original task rather than the latest turn', () => {
      const x = taskFixture()
      x.handle(created('r1', 'a'))
      x.nextTurn()
      x.handle(created('r2', 'b'))
      x.handle(wrap({ type: 'response.incomplete', response: { id: 'r1', status: 'incomplete' } }, 'a'))
      expect(x.end).toHaveBeenCalledExactlyOnceWith(1)
      expect(x.finalized).not.toHaveBeenCalled()
      expect(x.report).toHaveBeenCalledWith('live_delegation_response_failed')
      x.handle(final('r2', 'b'))
      expect(x.finalized).toHaveBeenCalledExactlyOnceWith(2)
    })
  })

  it('binds a new user message to the turn that requested it even when the delegation ID is reused', async () => {
    let turn = 1
    const x = fixture(() => turn)
    x.invoke.mockResolvedValue(backgroundResult({ status: 'accepted' }))
    x.handle(created()); x.handle(call('name', 'studio_set_name')); x.handle(final())
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledOnce())
    turn++
    expect(x.requestReply('yes', () => true)).toBe(true)
    expect(x.requestReply('yes', () => true)).toBe(false)
    x.handle(created('resp_2')); x.handle(call('confirm', 'studio_confirm_name')); x.handle(final('resp_2'))
    await vi.waitFor(() => expect(x.invoke).toHaveBeenLastCalledWith('studio_confirm_name', '{}'))
    expect(x.requestReply('late', () => true)).toBe(true)
    turn++
    x.handle(created('resp_3')); x.handle(call('late', 'studio_answer')); x.handle(final('resp_3'))
    await vi.waitFor(() => expect(x.report).toHaveBeenCalledWith('live_tool_stale'))
    expect(x.invoke).toHaveBeenCalledTimes(2)
  })
  it('expires a missing Studio response and ignores it when it arrives during the next fallback', async () => {
    vi.useFakeTimers()
    const x = fixture(() => 1)
    try {
      expect(x.requestReply('first', () => true)).toBe(true)
      const first = x.send.mock.calls.at(-1)![0].event_id
      await vi.advanceTimersByTimeAsync(8000)
      expect(x.report).toHaveBeenCalledWith('live_delegation_timeout')
      expect(x.requestReply('second', () => true)).toBe(true)
      const second = x.send.mock.calls.at(-1)![0].event_id
      x.handle({ ...created('late', 'late-delegation'), client_event_id: first })
      x.handle(call('stale', 'studio_answer', '{}', 'late-delegation'))
      x.handle(final('late', 'late-delegation'))
      x.handle({ ...created('current', 'current-delegation'), client_event_id: second })
      x.handle(call('fresh', 'studio_answer', '{}', 'current-delegation'))
      x.handle(final('current', 'current-delegation'))
      await vi.advanceTimersByTimeAsync(0)
      expect(x.invoke).toHaveBeenCalledExactlyOnceWith('studio_answer', '{}')
    } finally { x.close(); vi.useRealTimers() }
  })
  it('allows the next Studio retry after an unfinished response expires', async () => {
    vi.useFakeTimers()
    const x = fixture(() => 1)
    try {
      expect(x.requestReply('first', () => true)).toBe(true)
      const eventId = x.send.mock.calls.at(-1)![0].event_id
      x.handle({ ...created('unfinished', 'old'), client_event_id: eventId })
      x.handle(call('stale', 'studio_answer', '{}', 'old'))
      await vi.advanceTimersByTimeAsync(8000)
      expect(x.report).toHaveBeenCalledWith('live_delegation_timeout')
      x.handle(final('unfinished', 'old'))
      expect(x.invoke).not.toHaveBeenCalled()
      expect(x.requestReply('second', () => true)).toBe(true)
    } finally { x.close(); vi.useRealTimers() }
  })
  it('executes complete calls serially, returns their results, and continues once', async () => {
    const x = fixture()
    let release!: (value: unknown) => void
    x.invoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    x.handle(created())
    x.handle(wrap({ type: 'response.function_call_arguments.done', arguments: '{}' }))
    x.handle(call())
    x.handle(call())
    x.handle(call('call_2', 'play_media', '{"id":"synthetic"}'))
    expect(x.invoke).not.toHaveBeenCalled()
    x.handle(final())
    x.handle(final())
    await vi.waitFor(() => expect(x.invoke).toHaveBeenCalledExactlyOnceWith('find_media', '{}'))
    release({ status: 'accepted' })
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(3))
    expect(x.send.mock.calls.map(([event]) => [event.type, event.item?.call_id])).toEqual([
      ['response.item.create', 'call_1'], ['response.item.create', 'call_2'], ['response.create', undefined],
    ])
    expect(JSON.parse(x.send.mock.calls[0][0].item.output)).toEqual({ status: 'accepted' })
    expect(x.invoke).toHaveBeenLastCalledWith('play_media', '{"id":"synthetic"}')
    expect(x.report).toHaveBeenCalledWith('live_delegation_duplicate')
  })

  it('unpacks SDK background results without forcing another backend response', async () => {
    const x = fixture()
    x.invoke.mockResolvedValueOnce(backgroundResult({ status: 'accepted', code: 'image_photo_attached' }))
    x.handle(created())
    x.handle(call('call_1', 'studio_use_photo'))
    x.handle(final())
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledOnce())
    expect(JSON.parse(x.send.mock.calls[0][0].item.output)).toEqual({ status: 'accepted', code: 'image_photo_attached' })
  })

  it('blocks delayed skills from an earlier visitor turn, even across backend continuations', async () => {
    let turn = 1
    const x = fixture(() => turn)
    x.handle({ type: 'session.delegation.created', delegation: { target: 'responses', id: 'delegation_1' } })
    x.handle(created())
    turn++
    x.handle(call())
    x.handle(final())
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledOnce())
    x.handle(created('resp_2'))
    x.handle(call('call_2'))
    x.handle(final('resp_2'))
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(2))
    expect(x.invoke).not.toHaveBeenCalled()
    expect(x.report).toHaveBeenCalledWith('live_tool_stale')
    expect(JSON.parse(x.send.mock.calls[0][0].item.output).status).toBe('ignored')
  })

  it('supports another round of tool calls for the same delegation', async () => {
    const x = fixture()
    x.handle(created())
    x.handle(call())
    x.handle(final())
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(2))
    x.handle(created('resp_2'))
    x.handle(call('call_2'))
    x.handle(final('resp_2'))
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(4))
    expect(x.invoke).toHaveBeenCalledTimes(2)
  })

  it('accepts explicit Responses work that has no delegation id', async () => {
    const x = fixture()
    x.handle(wrap({ type: 'response.created', response: { id: 'resp_1' } }, null))
    x.handle(wrap({ type: 'response.output_item.done', item: { type: 'function_call', call_id: 'call_1', name: 'find_media', arguments: '{}' } }, null))
    x.handle(wrap({ type: 'response.completed', response: { id: 'resp_1', status: 'completed' } }, null))
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(2))
  })

  it('discards incomplete responses, stale ids, and reused call identifiers', async () => {
    const x = fixture()
    x.handle(created())
    x.handle(call())
    x.handle(wrap({ type: 'response.incomplete', response: { id: 'resp_1', status: 'incomplete' } }))
    x.handle(final())
    x.handle(created('resp_2'))
    x.handle(call())
    x.handle(final('resp_2'))
    await Promise.resolve()
    expect(x.invoke).not.toHaveBeenCalled()
    expect(x.send).not.toHaveBeenCalled()
    expect(x.report).toHaveBeenCalledWith('live_delegation_response_failed')
    expect(x.report).toHaveBeenCalledWith('live_delegation_duplicate')
  })

  it('rejects malformed items and gives a bounded error output for invocation failures', async () => {
    const x = fixture()
    x.invoke.mockRejectedValueOnce(Error('synthetic private text'))
    x.handle(created())
    x.handle(call('call_1', 'bad tool name'))
    x.handle(call('call_2'))
    x.handle(final())
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledTimes(3))
    expect(x.invoke).toHaveBeenCalledExactlyOnceWith('find_media', '{}')
    expect(JSON.parse(x.send.mock.calls[0][0].item.output)).toEqual({ status: 'rejected', code: 'tool_arguments_rejected' })
    expect(JSON.parse(x.send.mock.calls[1][0].item.output)).toEqual({ status: 'failed', code: 'tool_execution_failed' })
    expect(JSON.stringify(x.report.mock.calls)).not.toContain('private')
  })

  it.each(['reset', 'close'] as const)('invalidates in-flight work on %s', async operation => {
    const x = fixture()
    let release!: (value: unknown) => void
    x.invoke.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    x.handle(created())
    x.handle(call())
    x.handle(call('call_2'))
    x.handle(final())
    await vi.waitFor(() => expect(x.invoke).toHaveBeenCalledOnce())
    x[operation]()
    release({ status: 'accepted' })
    x.handle(created('resp_2'))
    x.handle(call('call_3'))
    x.handle(final('resp_2'))
    await Promise.resolve()
    expect(x.invoke).toHaveBeenCalledOnce()
    expect(x.send).not.toHaveBeenCalled()
  })
})
