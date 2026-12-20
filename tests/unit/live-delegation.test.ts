import { backgroundResult } from '@openai/agents/realtime'
import { describe, expect, it, vi } from 'vitest'
import { createLiveDelegation } from '../../src/renderer/realtime/live-delegation'

const wrap = (event: Record<string, unknown>, delegationId: string | null = 'delegation_1') =>
  ({ type: 'response.event', delegation_id: delegationId, event })
const created = (id = 'resp_1', delegation = 'delegation_1') =>
  wrap({ type: 'response.created', response: { id, status: 'in_progress' } }, delegation)
const final = (id = 'resp_1', delegation = 'delegation_1') =>
  wrap({ type: 'response.completed', response: { id, status: 'completed', output: [] } }, delegation)
const call = (id = 'call_1', name = 'find_media', args = '{}', delegation = 'delegation_1') =>
  wrap({ type: 'response.output_item.done', item: { type: 'function_call', status: 'completed', call_id: id, name, arguments: args } }, delegation)

function fixture(visitorTurn?: () => number) {
  const send = vi.fn(), report = vi.fn()
  const invoke = vi.fn<(name: string, args: string) => Promise<unknown>>().mockResolvedValue({ status: 'accepted' })
  const handler = createLiveDelegation({ send, report, invoke, visitorTurn })
  return { ...handler, invoke, send, report }
}

describe('GPT-Live Responses delegation', () => {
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
    x.invoke.mockResolvedValueOnce(backgroundResult({ status: 'accepted', code: 'image_consent_pending' }))
    x.handle(created())
    x.handle(call('call_1', 'create_image'))
    x.handle(final())
    await vi.waitFor(() => expect(x.send).toHaveBeenCalledOnce())
    expect(JSON.parse(x.send.mock.calls[0][0].item.output)).toEqual({ status: 'accepted', code: 'image_consent_pending' })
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
