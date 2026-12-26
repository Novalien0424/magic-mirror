import { isBackgroundResult } from '@openai/agents/realtime'

export interface LiveTaskHooks {
  begin(turn: number): void
  preserves(turn: number, name: string): boolean
  end?(turn: number): void
}

interface LiveDelegationOptions {
  send(event: Record<string, unknown>): void
  invoke(name: string, args: string, turn?: number): Promise<unknown>
  report(reason: string): void
  finalized?(turn?: number): void
  visitorTurn?(): number
  applicationOwnsReply?(): boolean
  task?: LiveTaskHooks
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
  stillCurrent?: () => boolean
  calls: Map<string, PendingCall>
  completed: boolean
  invalid: boolean
  replyTimer?: ReturnType<typeof setTimeout>
}

const REPLY_TIMEOUT_MS = 8000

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
  const pending = new Map<string | null, PendingResponse>()
  // A response.create command cannot select a delegation on the wire.
  // When the provider supplies the command correlation, retain its owner.
  // Keep only metadata, for the lifetime of this session.
  const continuations = new Map<string, Pick<PendingResponse, 'turn' | 'delegationId'> & { consumed: boolean }>()
  const retiredContinuations = new Set<string>()
  let current: PendingResponse | undefined
  let requested: (Pick<PendingResponse, 'turn'> & {
    eventId: string; delegationId?: string; stillCurrent(): boolean; timer: ReturnType<typeof setTimeout>
  }) | undefined
  let requireReplyCorrelation = false
  let closed = false
  let eventNumber = 0
  let serial = Promise.resolve()
  const active = (response: PendingResponse) => !closed && pending.get(response.delegationId) === response

  function begin(delegationId: string, origin?: Pick<PendingResponse, 'turn'>) {
    if (seenDelegations.has(delegationId)) return
    const turn = origin ? origin.turn : options.visitorTurn?.()
    seenDelegations.set(delegationId, turn)
    if (!origin && turn !== undefined) options.task?.begin(turn)
  }

  function allows(response: PendingResponse, call: PendingCall): boolean {
    if (response.stillCurrent && !response.stillCurrent()) return false
    if (response.turn === options.visitorTurn?.()) return true
    return response.turn !== undefined && !!options.task?.preserves(response.turn, call.name)
  }

  function report(reason: string) {
    try { options.report(reason) } catch { /* diagnostics cannot gate tools */ }
  }

  function send(event: Record<string, unknown>, origin?: PendingResponse): string | undefined {
    try {
      const event_id = 'mirror_live_tool_' + (++eventNumber)
      options.send({ ...event, event_id })
      if (options.task && origin) continuations.set(event_id, { turn: origin.turn, delegationId: origin.delegationId, consumed: false })
      return event_id
    } catch {
      report('live_delegation_send_failed')
      return undefined
    }
  }

  function retireRequested(): void {
    if (!requested) return
    clearTimeout(requested.timer)
    retiredContinuations.add(requested.eventId)
    requested = undefined
  }

  async function settle(response: PendingResponse) {
    // Never continue a required-tool step on its own result. Even a rejected
    // action needs a fresh visitor turn before it can try another tool.
    let silent = options.applicationOwnsReply?.() ?? false
    let stopTask = false
    for (const call of response.calls.values()) {
      if (!active(response)) return
      let result: unknown = rejected
      if (stopTask || !allows(response, call)) {
        report('live_tool_stale')
        result = { status: 'ignored', code: 'tool_unavailable' }
        silent = true
        stopTask = !!options.task
      } else if (call.valid) {
        try {
          result = options.task
            ? await options.invoke(call.name, call.args, response.turn)
            : await options.invoke(call.name, call.args)
        }
        catch { report('live_delegation_tool_failed'); result = failed }
      }
      if (!active(response)) return
      // The SDK marks application-owned cues with a symbol. Deliver the result
      // but do not force a backend continuation that could speak over the cue.
      if (isBackgroundResult(result)) {
        silent = true
        result = result.content
      }
      if (options.task && response.turn !== options.visitorTurn?.()
        && (!call.valid || !allows(response, call) || record(result)?.status !== 'accepted')) {
        // The original action may have completed during later speech. Return
        // its result, but never restart unauthorized or rejected work.
        silent = true
        stopTask = true
      }
      let output: string
      try {
        output = JSON.stringify(result)
        if (typeof output !== 'string' || new TextEncoder().encode(output).byteLength > 128 * 1024) throw Error()
      } catch {
        report('live_delegation_output_invalid')
        output = JSON.stringify(failed)
        if (options.task && response.turn !== options.visitorTurn?.()) {
          silent = true
          stopTask = true
        }
      }
      if (!send({ type: 'response.item.create', item: {
        type: 'function_call_output', call_id: call.id, output,
      } })) return
    }
    if (active(response) && response.calls.size && !silent) send({ type: 'response.create' }, response)
    if (stopTask) {
      if (response.delegationId) retiredDelegations.add(response.delegationId)
      if (response.turn !== undefined) options.task?.end?.(response.turn)
    }
  }

  function discard(response?: PendingResponse) {
    if (response) {
      clearTimeout(response.replyTimer)
      response.calls.clear()
      if (pending.get(response.delegationId) === response) pending.delete(response.delegationId)
      if (current === response) current = undefined
      return
    }
    for (const pendingResponse of pending.values()) {
      clearTimeout(pendingResponse.replyTimer)
      pendingResponse.calls.clear()
    }
    pending.clear()
    current = undefined
  }

  function handle(envelope: Record<string, unknown>): void {
    if (closed) return
    const correlationId = typeof envelope.client_event_id === 'string' ? envelope.client_event_id : undefined
    const correlated = correlationId ? continuations.get(correlationId) : undefined
    const retired = !!correlationId && retiredContinuations.has(correlationId)
      || !!correlated?.delegationId && retiredDelegations.has(correlated.delegationId)
    if (envelope.type === 'session.delegation.created') {
      const delegation = record(envelope.delegation)
      if (delegation?.target === 'responses' && identifier(delegation.id)) {
        if (retired || correlated?.consumed) {
          if (!seenDelegations.has(delegation.id)) retiredDelegations.add(delegation.id)
          report('live_delegation_stale')
          return
        }
        const reply = correlationId && correlationId === requested?.eventId ? requested : undefined
        if (reply) reply.delegationId = delegation.id
        if (!retiredDelegations.has(delegation.id)) begin(delegation.id, correlated ?? reply)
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
      if (retired || correlated?.consumed) {
        if (delegationId && !seenDelegations.has(delegationId)) retiredDelegations.add(delegationId)
        report('live_delegation_stale')
        return
      }
      if (correlated) correlated.consumed = true
      // A later response in the same delegation still belongs to the original speaker's turn.
      const requestedReply = requested && (correlationId === requested.eventId
        || !correlationId && (delegationId === requested.delegationId || !requireReplyCorrelation))
        ? requested : undefined
      if (requireReplyCorrelation && !correlationId && (!delegationId || !seenDelegations.has(delegationId))) {
        report('live_delegation_stale')
        return
      }
      if (delegationId) begin(delegationId, correlated ?? requestedReply)
      // An explicit user item can resume the delegation waiting at a background
      // tool result. Only that requested response gets the new turn. Ordinary
      // continuations stay bound to their original delegation, as before.
      const origin: Pick<PendingResponse, 'turn' | 'stillCurrent'> = requestedReply
        ?? { turn: correlated ? correlated.turn : delegationId ? seenDelegations.get(delegationId) : options.visitorTurn?.() }
      if (requestedReply) retireRequested()
      if (options.task && correlated && delegationId && seenDelegations.get(delegationId) !== correlated.turn) {
        report('live_delegation_stale')
        return
      }
      const previous = options.task ? pending.get(delegationId) : current
      if (options.task) {
        if (previous) {
          // Output items have no response id. Two unfinished responses for
          // one delegation cannot be associated safely. Preserve a completed
          // response's in-flight tool, or invalidate an unfinished response.
          report('live_delegation_superseded')
          if (!previous.completed) previous.invalid = true
          return
        }
      } else {
        if (previous?.calls.size) report('live_delegation_superseded')
        discard()
      }
      if (options.task && !delegationId && !correlated && !origin.stillCurrent) {
        // Null delegations without correlation cannot safely establish a task
        // owner. They may be continuations of work from a previous visitor.
        report('live_delegation_stale')
        return
      }
      const response: PendingResponse = { id: responseId, delegationId, ...origin, calls: new Map(), completed: false, invalid: false }
      if (requestedReply) response.replyTimer = setTimeout(() => {
        if (!active(response)) return
        requireReplyCorrelation = true
        if (delegationId) retiredDelegations.add(delegationId)
        discard(response)
        report('live_delegation_timeout')
      }, REPLY_TIMEOUT_MS)
      current = response
      pending.set(delegationId, response)
      return
    }

    if (event.type !== 'response.output_item.done' && event.type !== 'response.completed'
      && event.type !== 'response.failed' && event.type !== 'response.incomplete' && event.type !== 'response.cancelled') return
    const response = options.task ? pending.get(delegationId) : current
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
      discard(response)
      if (response.turn !== undefined) options.task?.end?.(response.turn)
      return
    }
    response.completed = true
    clearTimeout(response.replyTimer)
    if (response.invalid || !response.calls.size) {
      discard(response)
      if (!response.invalid) {
        if (options.task) options.finalized?.(response.turn)
        else options.finalized?.()
      }
      if (response.turn !== undefined) options.task?.end?.(response.turn)
      return
    }
    serial = serial.then(() => settle(response)).catch(() => report('live_delegation_tool_failed')).finally(() => {
      discard(response)
    })
  }

  function reset(): void {
    if (requested) requireReplyCorrelation = true
    retireRequested()
    for (const id of continuations.keys()) retiredContinuations.add(id)
    continuations.clear()
    for (const id of seenDelegations.keys()) retiredDelegations.add(id)
    seenDelegations.clear()
    discard()
  }

  return {
    handle,
    requestReply(text: string, stillCurrent: () => boolean) {
      if (closed || pending.size || requested || !stillCurrent()) return false
      const turn = options.visitorTurn?.()
      if (!send({ type: 'response.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })) return false
      const eventId = send({ type: 'response.create' })
      if (!eventId) return false
      const timer = setTimeout(() => {
        if (requested?.eventId !== eventId) return
        requireReplyCorrelation = true
        if (requested.delegationId) retiredDelegations.add(requested.delegationId)
        retireRequested()
        report('live_delegation_timeout')
      }, REPLY_TIMEOUT_MS)
      requested = { turn, stillCurrent, eventId, timer }
      return true
    },
    reset,
    close() { closed = true; reset() },
  }
}
