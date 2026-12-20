import { isBackgroundResult } from '@openai/agents/realtime'

interface LiveDelegationOptions {
  send(event: Record<string, unknown>): void
  invoke(name: string, args: string): Promise<unknown>
  report(reason: string): void
  finalized?(): void
  visitorTurn?(): number
}

interface PendingCall {
  id: string
  name: string
  args: string
  valid: boolean
}

interface PendingResponse {
  id: string
  delegationId: string | null
  turn: number | undefined
  calls: Map<string, PendingCall>
  completed: boolean
  invalid: boolean
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined

const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9._:-]{1,256}$/.test(value)

const rejected = { status: 'rejected', code: 'tool_arguments_rejected' }
const failed = { status: 'failed', code: 'tool_execution_failed' }

/**
 * Live forwards Responses output items and lifecycle inside response.event.
 * Only a completed response's completed function items can start local tools.
 * The caller retains permission checks, session ownership, and audio control.
 */
export function createLiveDelegation(options: LiveDelegationOptions) {
  // Keep replay tombstones for the lifetime of the data channel. Never retain tool
  // argument/output text beyond the current completed response's execution.
  const seenResponses = new Set<string>()
  const seenCalls = new Set<string>()
  const seenDelegations = new Map<string, number | undefined>()
  const retiredDelegations = new Set<string>()
  let current: PendingResponse | undefined
  let closed = false
  let eventNumber = 0
  let serial = Promise.resolve()
  const active = (response: PendingResponse) => !closed && current === response

  function report(reason: string) {
    try { options.report(reason) } catch { /* diagnostics cannot gate tools */ }
  }

  function send(event: Record<string, unknown>): boolean {
    try {
      options.send({ ...event, event_id: 'mirror_live_tool_' + (++eventNumber) })
      return true
    } catch {
      report('live_delegation_send_failed')
      return false
    }
  }

  async function settle(response: PendingResponse) {
    let silent = false
    for (const call of response.calls.values()) {
      if (!active(response)) return
      let result: unknown = rejected
      if (response.turn !== options.visitorTurn?.()) {
        report('live_tool_stale')
        result = { status: 'ignored', code: 'tool_unavailable' }
        silent = true
      } else if (call.valid) {
        try { result = await options.invoke(call.name, call.args) }
        catch { report('live_delegation_tool_failed'); result = failed }
      }
      if (!active(response)) return
      // The SDK marks application-owned cues with a symbol. Deliver the result
      // but do not force a backend continuation that could speak over the cue.
      if (isBackgroundResult(result)) {
        silent = true
        result = result.content
      }
      let output: string
      try {
        output = JSON.stringify(result)
        if (typeof output !== 'string' || new TextEncoder().encode(output).byteLength > 128 * 1024) throw Error()
      } catch {
        report('live_delegation_output_invalid')
        output = JSON.stringify(failed)
      }
      if (!send({ type: 'response.item.create', item: {
        type: 'function_call_output', call_id: call.id, output,
      } })) return
    }
    if (active(response) && response.calls.size && !silent) send({ type: 'response.create' })
  }

  function discard() {
    current?.calls.clear()
    current = undefined
  }

  function handle(envelope: Record<string, unknown>): void {
    if (closed) return
    if (envelope.type === 'session.delegation.created') {
      const delegation = record(envelope.delegation)
      if (delegation?.target === 'responses' && identifier(delegation.id)) {
        if (!seenDelegations.has(delegation.id)) seenDelegations.set(delegation.id, options.visitorTurn?.())
      }
      return
    }
    if (envelope.type !== 'response.event') return
    const event = record(envelope.event)
    if (!event) { report('live_delegation_event_invalid'); return }
    // Provider-created delegations carry an ID. Explicitly requested Responses
    // work can instead arrive with a null/omitted delegation_id.
    const delegationId = envelope.delegation_id ?? null
    if (delegationId !== null && !identifier(delegationId)) { report('live_delegation_event_invalid'); return }
    if (delegationId && retiredDelegations.has(delegationId)) { report('live_delegation_stale'); return }
    const responseId = record(event.response)?.id
    if (event.type === 'response.created') {
      if (!identifier(responseId)) { report('live_delegation_event_invalid'); return }
      if (seenResponses.has(responseId)) { report('live_delegation_duplicate'); return }
      seenResponses.add(responseId)
      // A later response in the same delegation still belongs to the original speaker's turn.
      if (delegationId && !seenDelegations.has(delegationId)) seenDelegations.set(delegationId, options.visitorTurn?.())
      const turn = delegationId ? seenDelegations.get(delegationId) : options.visitorTurn?.()
      if (current?.calls.size) report('live_delegation_superseded')
      discard()
      current = { id: responseId, delegationId, turn, calls: new Map(), completed: false, invalid: false }
      return
    }

    if (event.type !== 'response.output_item.done' && event.type !== 'response.completed'
      && event.type !== 'response.failed' && event.type !== 'response.incomplete' && event.type !== 'response.cancelled') return
    const response = current
    if (!response || response.delegationId !== delegationId || (responseId !== undefined && responseId !== response.id)) {
      report('live_delegation_stale')
      return
    }
    if (response.completed) { report('live_delegation_duplicate'); return }
    if (event.type === 'response.output_item.done') {
      const item = record(event.item)
      if (item?.type !== 'function_call') return
      if (!identifier(item.call_id)) {
        response.invalid = true
        report('live_delegation_call_invalid')
        return
      }
      if (seenCalls.has(item.call_id)) {
        report('live_delegation_duplicate')
        // A duplicate item in the same response is harmless. A call ID reused
        // in a different response must never run again or accept a new output.
        if (!response.calls.has(item.call_id)) response.invalid = true
        return
      }
      seenCalls.add(item.call_id)
      const valid = typeof item.name === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(item.name)
        && typeof item.arguments === 'string' && item.arguments.length <= 64 * 1024
        && (item.status === undefined || item.status === 'completed')
      if (!valid) report('live_delegation_call_invalid')
      response.calls.set(item.call_id, {
        id: item.call_id, name: valid ? item.name as string : '',
        args: valid ? item.arguments as string : '', valid,
      })
      return
    }

    if (event.type !== 'response.completed' || record(event.response)?.status !== 'completed') {
      report('live_delegation_response_failed')
      discard()
      return
    }
    response.completed = true
    if (response.invalid || !response.calls.size) {
      discard()
      if (!response.invalid) options.finalized?.()
      return
    }
    serial = serial.then(() => settle(response)).catch(() => report('live_delegation_tool_failed')).finally(() => {
      response.calls.clear()
      if (active(response)) current = undefined
    })
  }

  function reset(): void {
    for (const id of seenDelegations.keys()) retiredDelegations.add(id)
    seenDelegations.clear()
    discard()
  }

  return {
    handle,
    reset,
    close() { closed = true; reset() },
  }
}
