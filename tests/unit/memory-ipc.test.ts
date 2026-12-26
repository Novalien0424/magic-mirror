import { describe, expect, it, vi } from 'vitest'
import { registerMemoryIpc } from '../../src/main/memory/ipc'
import { MemoryImporter } from '../../src/main/memory/import'
import type { MemoryRepository } from '../../src/main/memory/contracts'

function setup(controlPhrases?: () => Promise<string[]>, pickMarkdown?: () => Promise<string | null>) {
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
  let active = true
  const state = () => ({ active, avatarId: 'fixture-avatar', realtimeSessionId: 'session', sessionGeneration: 1 })
  const store = { save: vi.fn(), list: vi.fn(() => []), hybridRecall: vi.fn(async () => ({ entries: [], incomplete: false })), recall: vi.fn(() => []), names: vi.fn(() => []), forget: vi.fn(() => true),
    policy: vi.fn(async () => ({ mode: 'automatic', epoch: 1, cleanupRequired: false })), brief: vi.fn(async () => []), setCleanupRequired: vi.fn(async () => {}) }
  const reset = vi.fn(async () => undefined), report = vi.fn()
  const importer = new MemoryImporter({ repository: store as unknown as MemoryRepository,
    extract: vi.fn(), model: async () => 'fixture-model', canRun: () => !active, report })
  registerMemoryIpc({ handle: (key, handler) => handlers.set(key, handler), authorize: (event, kind) => event === kind,
    interpret: async input => ({ confirmation: input.task === 'confirmation' ? 'yes' : 'unclear', authorized: true,
      name: input.task === 'introduction' ? 'Synthetic Person' : input.request?.name ?? '', language: 'en' }),
    store: () => store as unknown as MemoryRepository, learning: { observe: vi.fn(async () => {}), flush: vi.fn(async () => {}), invalidate: vi.fn(), exclude: vi.fn(), carry: vi.fn() },
    controlPhrases, state, canEdit: () => !active, knownAvatar: async id => id === 'fixture-avatar' || id === 'fixture-avatar-2',
    resetConversation: reset, report, importer, pickMarkdown })
  const identity = { realtimeSessionId: 'session', sessionGeneration: 1 }
  const call = async (key: string, event: string, value: unknown) => await handlers.get(key)!(event, value) as any
  const request = (action: string, extra = {}) => ({ request: { action, name: '', topic: '', text: '', query: '', ...extra }, identity })
  return { store, reset, report, call, request, identity, importer, dormant: () => { active = false } }
}
describe('memory IPC authorization and lifecycle', () => {
  it('scopes staged import status and cancellation to both avatar and person', async () => {
    const p = setup(undefined, async () => null)
    const owner = { avatarId: 'fixture-avatar', name: 'Fixture A' }
    p.dormant()
    p.importer.stage(owner.avatarId, owner.name, '# Persona\nSynthetic draft\n# History\nSynthetic record')
    const call = (scope: typeof owner, action: string) => p.call('console:memory-import', 'console', { ...scope, action })
    for (const other of [{ ...owner, name: 'Fixture B' }, { ...owner, avatarId: 'fixture-avatar-2' }]) {
      for (const action of ['status', 'pick', 'cancel']) expect(await call(other, action)).toMatchObject({ state: 'empty', persona: '' })
      expect(await call(other, 'start')).toMatchObject({ state: 'failed', code: 'memory_import_scope_changed' })
    }
    expect(await call(owner, 'status')).toMatchObject({ state: 'staged', persona: expect.stringContaining('Synthetic draft') })
    expect(await call(owner, 'cancel')).toMatchObject({ state: 'cancelled', persona: '' })
  })
  it('reports a control-cache miss without misclassifying storage and allows the next input to retry', async () => {
    const phrases = vi.fn().mockRejectedValueOnce(Error('memory_control_phrases_unavailable')).mockResolvedValue([])
    const p = setup(phrases), input = { identity: p.identity, itemId: 'synthetic-turn', transcript: '' }
    await p.call('mirror:memory-input', 'mirror', { ...input, phase: 'speech' })
    expect(await p.call('mirror:memory-input', 'mirror', { ...input, phase: 'complete', transcript: 'Synthetic input.' }))
      .toEqual({ status: 'failed', code: 'memory_control_phrases_unavailable' })
    expect(p.report).toHaveBeenCalledWith('memory_control_phrases_unavailable')
    expect(p.report).not.toHaveBeenCalledWith('memory_storage_unavailable')
    expect((await p.call('mirror:memory-input', 'mirror', { ...input, phase: 'complete', transcript: 'Synthetic input.' })).status).not.toBe('failed')
    expect(phrases).toHaveBeenCalledTimes(2)
  })
  it('rejects cross-window requests, forged ownership and stale sessions before storage', async () => {
    const p = setup()
    expect((await p.call('mirror:memory', 'console', p.request('recall'))).status).toBe('rejected')
    expect((await p.call('mirror:memory', 'mirror', { ...p.request('recall'), identity: { ...p.identity, sessionGeneration: 2 } })).status).toBe('rejected')
    expect((await p.call('mirror:memory', 'mirror', p.request('identify', { name: 'Fixture', ownerId: 'forged' }))).status).toBe('rejected')
    expect(p.store.recall).not.toHaveBeenCalled()
  })
  it('joins input start and completion, scopes recall in Main and logs only result codes', async () => {
    const p = setup()
    await p.call('mirror:memory-input', 'mirror', { identity: p.identity, phase: 'speech', itemId: 'first', transcript: '' })
    await p.call('mirror:memory-input', 'mirror', { identity: p.identity, phase: 'complete', itemId: 'first', transcript: 'My name is Synthetic Person.' })
    const q = (await p.call('mirror:memory', 'mirror', p.request('identify', { name: 'Synthetic Person' }))).confirmation
    await p.call('mirror:memory-input', 'mirror', { identity: p.identity, phase: 'question_played', itemId: q.token, transcript: q.text })
    expect((await p.call('mirror:memory-input', 'mirror', { identity: p.identity, phase: 'complete', itemId: 'first', transcript: 'yes' })).code).toBe('memory_transcript_duplicate')
    await p.call('mirror:memory-input', 'mirror', { identity: p.identity, phase: 'start', itemId: 'second', transcript: '' })
    await p.call('mirror:memory-input', 'mirror', { identity: p.identity, phase: 'complete', itemId: 'second', transcript: 'yes' })
    await p.call('mirror:memory', 'mirror', p.request('recall', { name: 'Wrong Person', query: 'tea' }))
    expect(p.store.hybridRecall).toHaveBeenCalledWith('fixture-avatar', 'Synthetic Person', 'tea', undefined)
    expect(JSON.stringify(p.report.mock.calls)).not.toMatch(/Synthetic|Wrong|tea/)
    await p.call('mirror:memory-reset', 'mirror', p.identity)
    expect(p.reset).toHaveBeenCalledOnce()
    expect((await p.call('mirror:memory', 'mirror', p.request('recall'))).code).toBe('memory_identity_required')
  })
  it('allows only Console mutations in Dormant for a known avatar', async () => {
    const p = setup(), command = { action: 'save', avatarId: 'fixture-avatar', name: 'Synthetic', topic: 'Tea', text: 'Synthetic tea fact', query: '' }
    expect((await p.call('console:memory', 'mirror', command)).status).toBe('rejected')
    expect((await p.call('console:memory', 'console', command)).code).toBe('memory_end_conversation_first')
    expect(p.store.save).not.toHaveBeenCalled()
    p.dormant()
    expect((await p.call('console:memory', 'console', { ...command, avatarId: 'other' })).code).toBe('memory_avatar_unavailable')
    expect((await p.call('console:memory', 'console', command)).status).toBe('accepted')
    expect(p.store.save).toHaveBeenCalledExactlyOnceWith('fixture-avatar', 'Synthetic', 'Tea', 'Synthetic tea fact')
  })
})
