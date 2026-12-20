import type { StudioConceptProvider } from '../../src/main/studio/concept-provider'
import { SAMPLE_STUDIO_CONCEPT } from '../../src/shared/studio-concept'
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import { mirrorConfigSchema } from '../../src/main/config-service'
import { newAvatar } from '../../src/renderer/console/profile-workspace'
import { registerStudioIpc, STUDIO_DEFAULT_START_DEADLINE_MS, STUDIO_IMAGE_PAUSE_MS } from '../../src/main/studio/studio-ipc'
import { createWebConsoleRegistry, isWebConsoleEvent } from '../../src/main/web-console'
import { createAvatarImageService } from '../../src/main/avatar/image-service'
import { avatarProfileSessionSettings, parseAvatarSessionSettings } from '../../src/shared/avatar-prompt'
import { defaultExperience, parseAvatarExperience, parseStudioSessionEvent, parseStudioView, STUDIO_CONSOLE_CHANNEL, STUDIO_MIRROR_CHANNEL,
  STUDIO_PROMPT_STAGES, studioPromptIssue } from '../../src/shared/portrait-studio'
import { PORTRAIT_STUDIO, STUDIO_PROMPT_DEFAULTS, studioPrompt } from '../../src/shared/portrait-studio-config'
import { inspectAvatarPrompts } from '../../src/shared/prompt-inspection'
import type { MirrorConfig } from '../../src/shared/types'
import type { ChatgptCredentialSource } from '../../src/main/chatgpt-auth/token-file'

function fixture(): MirrorConfig {
  const { schemaVersion: _version, ...baseline } = JSON.parse(readFileSync('resources/config/default.json', 'utf8'))
  return { ...baseline, avatarCatalog: { activeAvatarId: 'guide', avatars: [newAvatar('guide')], locks: [], models: [] } }
}

describe('Portrait Studio configuration', () => {
  it('defaults every avatar to conversation mode with four approved questions and validates edits', () => {
    const config = fixture()
    delete (config.avatarCatalog!.avatars[0] as { experience?: unknown }).experience
    const parsed = mirrorConfigSchema.parse(config) as MirrorConfig
    const experience = parsed.avatarCatalog!.avatars[0]!.experience!
    expect(experience.defaultMode).toBe('conversation')
    expect(experience.studio.questions).toHaveLength(4)
    expect(parseAvatarExperience(experience)).not.toBeNull()
    const bad = fixture()
    bad.avatarCatalog!.avatars[0]!.experience = { ...defaultExperience(), studio: { ...defaultExperience().studio, questions: [] } }
    expect(mirrorConfigSchema.safeParse(bad).success).toBe(false)
    const tooMany = defaultExperience()
    tooMany.studio.questions = Array.from({ length: 9 }, (_v, i) => ({ id: `q${i}`, zh: '問', en: 'Q', slot: 'detail' as const }))
    expect(parseAvatarExperience(tooMany)).toBeNull()
  })

  it('keeps the guest list out of renderer session settings', () => {
    const profile = { ...newAvatar('guide'), experience: { ...defaultExperience(), guests: { names: ['王曉明'], match: 'prefer' as const,
      aliases: [{ name: '王曉明', aliases: ['Wang Xiao Ming'] }] } } }
    const settings = avatarProfileSessionSettings(profile, '魔鏡阿魔鏡')
    expect(JSON.stringify(settings)).not.toContain('王曉明')
    expect(JSON.stringify(settings)).not.toContain('Wang Xiao Ming')
    expect(parseAvatarExperience(profile.experience)).toEqual(profile.experience)
    expect(parseAvatarExperience({ ...profile.experience, guests: { ...profile.experience.guests, names: [] } })).toBeNull()
    expect(settings.experience?.guestMatch).toBe('prefer')
    expect(parseAvatarSessionSettings(JSON.parse(JSON.stringify(settings)))).toEqual(settings)
  })

  it('accepts a saved multi-line start script in the enter event the Mirror receives', () => {
    const experience = defaultExperience()
    experience.studio.startScript = '我在。\n今天想讓我為你畫一幅畫像嗎？'
    expect(parseAvatarExperience(experience)).not.toBeNull()
    expect(parseStudioSessionEvent({ event: 'enter', startScript: experience.studio.startScript, firstStep: 'Ask this name question now: 名字？\n', language: 'en' })).not.toBeNull()
    expect(parseStudioSessionEvent({ event: 'enter', startScript: 'tab\tscript', firstStep: '', language: 'zh' })).toBeNull()
    expect(parseStudioSessionEvent({ event: 'enter', startScript: experience.studio.startScript })).toBeNull()
  })

  it('keeps settings saved before stage prompts valid and validates stage overrides', () => {
    const legacy = defaultExperience() as unknown as { studio: Record<string, unknown> }
    delete legacy.studio.prompts
    expect(parseAvatarExperience(legacy)?.studio.prompts).toEqual({})
    const withPrompt = (stage: string, text: string) => parseAvatarExperience({ ...defaultExperience(), studio: { ...defaultExperience().studio, prompts: { [stage]: text } } })
    expect(withPrompt('confirmName', 'Say 「{{name}}」 back.')).not.toBeNull()
    expect(withPrompt('confirmName', 'Say the name back.')).toBeNull()
    expect(withPrompt('askName', '{{question}} {{secret}}')).toBeNull()
    expect(withPrompt('unknownStage', 'x')).toBeNull()
    for (const stage of STUDIO_PROMPT_STAGES) expect(studioPromptIssue(stage, STUDIO_PROMPT_DEFAULTS[stage])).toBe('')
    expect(studioPrompt(undefined, 'painting')).toBe(STUDIO_PROMPT_DEFAULTS.painting)
  })

  it('shows each effective stage prompt and its source in the prompt inspector', () => {
    const profile = { ...newAvatar('guide'), experience: { ...defaultExperience(), studio: { ...defaultExperience().studio, prompts: { comment: '簡短回應：{{answer}}' } } } }
    const sections = inspectAvatarPrompts(profile, []).pages.Session
    const comment = sections.find(s => s.title === 'Interactive Studio stage · Comment on an answer')!
    expect(comment).toMatchObject({ content: '簡短回應：{{answer}}', source: 'avatarCatalog.avatars[guide].experience.studio.prompts.comment' })
    expect(sections.find(s => s.title === 'Interactive Studio fixed transitions and silence policy')?.content).toContain('deferred printer')
  })

  it('pins the image model in versioned config and rejects unsafe view URLs', () => {
    expect(PORTRAIT_STUDIO.image.modelId).toMatch(/^gpt-image-/)
    expect(parseStudioView({ phase: 'reveal', language: 'zh', questionCount: 4, answered: 4, chips: [], lettering: 'nameplate', revisionsLeft: 1,
      imageUrl: 'https://example.com/x.png' })).toBeNull()
  })
})

describe('Portrait Studio IPC', () => {
  type Snapshot = { lifecycle: string; realtimeSessionId: string | null; sessionGeneration: number }
  function harness(options: { enabled?: boolean; lifecycle?: string; auth?: 'signed_in' | 'missing'; experience?: () => Promise<ReturnType<typeof defaultExperience>>; keepAlive?: () => Promise<void>; keepSignedIn?: boolean; mirrorMode?: Parameters<typeof registerStudioIpc>[0]['mirrorMode']
    fetchImpl?: typeof fetch; concepts?: StudioConceptProvider; now?: () => number; photoPending?: () => boolean } = {}) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>()
    const dispatched: unknown[] = []
    const reports: string[] = []
    let snapshot: Snapshot = { lifecycle: options.lifecycle ?? 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 }
    const listeners: ((value: Snapshot) => void)[] = []
    const credentials: ChatgptCredentialSource = { get: async () => options.auth === 'missing' ? null : ({ accessToken: 't', accountId: 'a' }),
      refreshAfterRejection: async () => null, status: async () => ({ status: options.auth ?? 'signed_in' }), keepAlive: options.keepAlive }
    const fetchImpl = options.fetchImpl ?? vi.fn(async () => new Response('', { status: 500 })) as unknown as typeof fetch
    const images = createAvatarImageService({ concepts: options.concepts ?? { select: async () => ({ ok: true, concept: SAMPLE_STUDIO_CONCEPT, elapsedMs: 0 }) }, credentials, keepSignedIn: options.keepSignedIn, report: reason => reports.push(reason), fetchImpl })
    // Registered through the Remote Console registry, which marks its own events as remote.
    const registry = createWebConsoleRegistry({ handle: (channel, handler) => { handlers.set(channel, handler) }, on: () => undefined })
    registerStudioIpc({
      images, imageEnabled: () => options.enabled !== false,
      ipcMain: registry.registrar,
      authorize: (event, kind) => event === kind || kind === 'console' && isWebConsoleEvent(event),
      ...(options.now ? { now: options.now } : {}), ...(options.photoPending ? { photoPending: options.photoPending } : {}),
      payloadRejected: () => reports.push('payload_rejected'),
      snapshot: () => snapshot,
      subscribe: listener => { listeners.push(listener); listener(snapshot) },
      experience: options.experience ?? (async () => defaultExperience()),
      dispatch: command => { dispatched.push(command); return true },
      activity: vi.fn(), stopMedia: vi.fn(), report: reason => reports.push(reason),
      ...(options.mirrorMode ? { mirrorMode: options.mirrorMode } : {}),
    })
    const mirror = (request: unknown, identity: unknown = { realtimeSessionId: 'rt-1', sessionGeneration: 1 }) =>
      handlers.get(STUDIO_MIRROR_CHANNEL)!('mirror', { request, identity })
    const console = (command: unknown, sender = 'console') => handlers.get(STUDIO_CONSOLE_CHANNEL)!(sender, command)
    const remote = (command: unknown) => registry.invoke('studio', [command])
    const move = (next: Snapshot) => { snapshot = next; for (const listener of listeners) listener(next) }
    return { mirror, console, remote, dispatched, reports, move, fetchImpl }
  }
  const lastStep = (h: ReturnType<typeof harness>) => (h.dispatched as { event?: { step?: { id: string } } }[]).filter(c => c.event?.step).at(-1)!.event!.step!.id
  const RT1 = { realtimeSessionId: 'rt-1', sessionGeneration: 1 }

  it('uses the avatar concept direction for an actual Console test picture without changing its art style', async () => {
    const experience = defaultExperience()
    experience.studio.conceptDirection = 'Select a thoughtful mythical animal from the answer themes.'
    const select = vi.fn<StudioConceptProvider['select']>(async () => ({ ok: true, concept: SAMPLE_STUDIO_CONCEPT, elapsedMs: 1 }))
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)])
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] })))
    const h = harness({ experience: async () => experience, concepts: { select }, fetchImpl })
    expect(await h.console({ action: 'test' })).toMatchObject({ ok: true, value: { test: { ok: true } } })
    expect(select).toHaveBeenCalledWith(expect.objectContaining({ operation: 'initial', direction: experience.studio.conceptDirection, answers: expect.any(Array) }))
    expect(JSON.parse(fetchImpl.mock.calls[0]![1]!.body as string).prompt).toContain(experience.studio.artStyle)
    expect(h.reports.join(' ')).not.toContain(experience.studio.conceptDirection)
  })
  it('previews unsaved guest aliases through Console only, without persistence, speech or provider use', async () => {
    const h = harness({ lifecycle: 'dormant', auth: 'missing' })
    const command = { action: 'match_name', name: '艾米', guests: { names: ['Amy'], match: 'only', aliases: [{ name: 'Amy', aliases: ['艾米'] }] } }
    expect(await h.console(command)).toMatchObject({ ok: true, value: { nameMatches: ['Amy'] } })
    expect(await h.console({ ...command, guests: { ...command.guests, match: 'off' } })).toMatchObject({ ok: true, value: { nameMatches: [] } })
    expect(await h.console(command, 'mirror')).toMatchObject({ ok: false })
    expect(await h.console({ ...command, guests: { ...command.guests, names: [] } })).toMatchObject({ ok: false })
    expect(h.dispatched).toEqual([])
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect(h.reports.join(' ')).not.toMatch(/Amy|艾米/)
  })

  it('rejects disabled Studio entry through visitor, Console, mode and test routes without generation', async () => {
    const h = harness({ enabled: false, experience: async () => ({ ...defaultExperience(), defaultMode: 'portrait_studio' }) })
    expect(await h.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'rejected', code: 'studio_skill_disabled' })
    for (const command of [{ action: 'start' }, { action: 'mode', mode: 'studio' }]) {
      expect(await h.console(command)).toMatchObject({ ok: true, value: { action: { code: 'studio_skill_disabled' }, status: { active: false, imageSkillEnabled: false, mirrorMode: 'conversation' } } })
    }
    expect(await h.console({ action: 'test' })).toMatchObject({ ok: true, value: { test: { code: 'studio_skill_disabled' } } })
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect(h.dispatched).not.toContainEqual(expect.objectContaining({ event: expect.objectContaining({ event: 'enter' }) }))
    expect(await h.console({ action: 'exit' })).toMatchObject({ ok: true })
  })

  it('keeps the ChatGPT sign-in alive only when Main asks, at start and every 30 minutes', async () => {
    vi.useFakeTimers()
    try {
      const idle = vi.fn(async () => undefined)
      harness({ keepAlive: idle })
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
      expect(idle).not.toHaveBeenCalled()
      const keepAlive = vi.fn(async () => undefined)
      harness({ keepAlive, keepSignedIn: true })
      expect(keepAlive).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
      expect(keepAlive).toHaveBeenCalledTimes(3)
    } finally { vi.useRealTimers() }
  })

  it('authorizes senders, validates payloads and rejects stale sessions', async () => {
    const h = harness()
    expect(await h.mirror({ action: 'start', source: 'visitor', extra: 1 })).toMatchObject({ status: 'rejected', code: 'studio_request_invalid' })
    expect(await h.mirror({ action: 'start', source: 'visitor' }, { realtimeSessionId: 'old', sessionGeneration: 1 })).toMatchObject({ code: 'studio_session_stale' })
    expect(await h.console({ action: 'status' }, 'mirror')).toMatchObject({ ok: false, error: 'console_request_rejected' })
    expect(await h.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'accepted', code: 'studio_started' })
    // A session-default start is Main's decision; a renderer cannot claim it.
    expect(await harness().mirror({ action: 'start', source: 'session_default' })).toMatchObject({ code: 'studio_request_invalid' })
  })

  it('refuses to start without a ChatGPT sign-in and reports status without token values', async () => {
    const h = harness({ auth: 'missing' })
    expect(await h.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'rejected', code: 'studio_unavailable' })
    const status = await h.console({ action: 'status' }) as { ok: true; value: { status: Record<string, unknown> } }
    expect(status.value.status).toMatchObject({ auth: 'missing', modelId: PORTRAIT_STUDIO.image.modelId, active: false })
    expect(JSON.stringify(status)).not.toMatch(/accessToken|Bearer/)
  })

  it('lets the operator start and end a studio in the live session', async () => {
    const h = harness()
    const started = await h.console({ action: 'start' }) as { ok: true; value: { action: { code: string } } }
    expect(started.value.action.code).toBe('studio_started')
    expect(h.dispatched).toContainEqual({ type: 'studio_event', event: { event: 'enter', startScript: defaultExperience().studio.startScript, firstStep: expect.stringContaining('準備好的話就告訴我你的名字'), language: 'zh', step: expect.objectContaining({ phase: 'name' }) }, identity: RT1 })
    const ended = await h.console({ action: 'exit' }) as { ok: true; value: { action: { code: string } } }
    expect(ended.value.action.code).toBe('studio_operator_exit')
    expect(h.dispatched).toContainEqual({ type: 'studio_event', event: { event: 'closed', reason: 'studio_operator_exit' }, identity: RT1 })
    const dormant = harness({ lifecycle: 'dormant' })
    expect(((await dormant.console({ action: 'start' })) as { value: { action: { code: string } } }).value.action.code).toBe('studio_requires_active_session')
  })

  it('does not start a console studio for a session that ended during the checks', async () => {
    let h: ReturnType<typeof harness> | undefined
    h = harness({ experience: async () => { h!.move({ lifecycle: 'dormant', realtimeSessionId: null, sessionGeneration: 1 }); return defaultExperience() } })
    const started = await h.console({ action: 'start' }) as { value: { action: { code: string } } }
    expect(started.value.action.code).toBe('studio_requires_active_session')
    expect(h.dispatched.some(c => (c as { type: string }).type === 'studio_event')).toBe(false)
  })

  it('cancels Console and visitor starts still checking config when the operator exits', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const h = harness({ experience: async () => { await gate; return defaultExperience() } })
    const consoleStart = h.console({ action: 'start' }) as Promise<{ value: { status: { active: boolean }; action: { status: string; code: string } } }>
    const visitorStart = h.mirror({ action: 'start', source: 'visitor' })
    // Console replies include status, which reads the same config: settle them after the release.
    const exited = h.console({ action: 'exit' })
    release()
    await exited
    expect((await consoleStart).value).toMatchObject({ status: { active: false }, action: { status: 'ignored', code: 'studio_start_cancelled' } })
    expect(await visitorStart).toMatchObject({ status: 'rejected', code: 'studio_start_cancelled', next: studioPrompt(defaultExperience().studio, 'unavailable') })
    expect(h.dispatched.some(c => (c as { type: string }).type === 'studio_event')).toBe(false)
    expect(h.reports.filter(r => r === 'studio_start_cancelled')).toHaveLength(2)
    // A later start is not affected.
    expect(((await h.console({ action: 'start' })) as { value: { action: { code: string } } }).value.action.code).toBe('studio_started')
  })

  it('does not report a studio-default failure when a Console start won the race', async () => {
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    let calls = 0
    const h = harness({ lifecycle: 'activating', experience: async () => {
      if (calls++ === 0) await gate
      return { ...defaultExperience(), defaultMode: 'portrait_studio' as const }
    } })
    h.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
    const started = await h.console({ action: 'start' }) as { value: { action: { code: string } } }
    expect(started.value.action.code).toBe('studio_started')
    release()
    await new Promise(resolve => setTimeout(resolve, 0))
    const studioEvents = h.dispatched.filter(c => (c as { type: string }).type === 'studio_event').map(c => (c as { event: { event: string } }).event.event)
    expect(studioEvents).toEqual(['enter'])
    expect(h.reports).not.toContain('studio_default_unavailable')
  })

  it('starts the studio when a studio-default session wakes, but not on a rollover', async () => {
    const studioDefault = async () => ({ ...defaultExperience(), defaultMode: 'portrait_studio' as const })
    const h = harness({ lifecycle: 'activating', experience: studioDefault })
    h.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
    await vi.waitFor(() => expect(h.dispatched).toContainEqual({ type: 'studio_event',
      event: { event: 'enter', startScript: defaultExperience().studio.startScript, firstStep: expect.stringContaining('準備好的話就告訴我你的名字'), language: 'zh', step: expect.objectContaining({ phase: 'name' }) }, identity: RT1 }))
    h.move({ lifecycle: 'active', realtimeSessionId: 'rt-2', sessionGeneration: 2 })
    expect(h.dispatched).toContainEqual({ type: 'studio_event', event: { event: 'closed', reason: 'studio_session_replaced' }, identity: RT1 })
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(h.dispatched.filter(c => (c as { event?: { event?: string } }).event?.event === 'enter')).toHaveLength(1)
    const signedOut = harness({ lifecycle: 'activating', auth: 'missing', experience: studioDefault })
    signedOut.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
    await vi.waitFor(() => expect(signedOut.dispatched).toContainEqual({ type: 'studio_event',
      event: { event: 'closed', reason: 'studio_default_unavailable' }, identity: RT1 }))
    expect(signedOut.reports).toContain('studio_auth_required')
  })

  it('reports every non-accepted Mirror reply once, with its code as the metadata reason', async () => {
    let pending = false
    const h = harness({ photoPending: () => pending })
    await h.mirror({ action: 'start', source: 'visitor' })
    expect(await h.mirror({ action: 'step_ready', stepId: 'studio-not-the-current-step' })).toMatchObject({ status: 'ignored', code: 'studio_step_stale' })
    expect(await h.mirror({ action: 'finish' })).toMatchObject({ status: 'rejected', code: 'studio_wrong_step' })
    expect(await h.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'ignored', code: 'studio_start_duplicate' })
    expect(await h.mirror({ action: 'set_name', name: 'Amy', confirmed: false, language: 'en' })).toMatchObject({ status: 'accepted' })
    pending = true
    expect(await h.mirror({ action: 'repeat' })).toMatchObject({ status: 'ignored', code: 'studio_photo_pending' })
    for (const code of ['studio_step_stale', 'studio_wrong_step', 'studio_start_duplicate', 'studio_photo_pending']) expect(h.reports.filter(r => r === code)).toHaveLength(1)
    expect(h.reports).not.toContain('studio_name_heard')
    // A reply the runtime already reported is not reported twice.
    const off = harness({ experience: async () => ({ ...defaultExperience(), visitorMayRequest: false }) })
    expect(await off.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ code: 'studio_not_enabled' })
    expect(off.reports.filter(r => r === 'studio_not_enabled')).toHaveLength(1)
  })

  it('pauses new visits after a plan-limit failure, shows it in Console status, and resumes on a test picture or after 15 minutes', async () => {
    let clock = Date.parse('2026-11-08T10:00:00Z'), quota = true
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)])
    const fetchImpl = vi.fn(async () => quota ? new Response('{"error":{"code":"usage_limit_reached"}}', { status: 429 })
      : new Response(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))) as unknown as typeof fetch
    const h = harness({ fetchImpl, now: () => clock })
    // A full interview whose picture hits the plan limit.
    await h.mirror({ action: 'start', source: 'visitor' })
    await h.mirror({ action: 'set_name', name: 'Amy', confirmed: false, language: 'en' })
    await h.mirror({ action: 'set_name', name: 'Amy', confirmed: true, language: 'en' })
    for (let question = 1; question <= 4; question++) await h.mirror({ action: 'answer', question, answer: 'owl', language: 'en' })
    await h.mirror({ action: 'paint', stepId: lastStep(h) })
    await vi.waitFor(() => expect(h.reports).toContain('studio_failed_quota_exhausted'))
    // A plan limit is not retried.
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(await h.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'rejected', code: 'studio_unavailable' })
    expect(h.reports).toContain('studio_paused_quota_exhausted')
    const refused = await h.console({ action: 'start' }) as { value: { action: { code: string }; status: { lastImageFailure: unknown } } }
    expect(refused.value.action.code).toBe('studio_paused_quota_exhausted')
    expect(refused.value.status.lastImageFailure).toEqual({ code: 'studio_quota_exhausted', at: '2026-11-08T10:00:00.000Z', pausedUntil: '2026-11-08T10:15:00.000Z' })
    expect(JSON.stringify(refused)).not.toContain('usage_limit')
    clock += STUDIO_IMAGE_PAUSE_MS
    expect(await h.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'accepted', code: 'studio_started' })
    // A successful test picture lifts a pause at once; the failure stays visible without it.
    const tested = harness({ fetchImpl, now: () => clock })
    expect(await tested.console({ action: 'test' })).toMatchObject({ value: { test: { ok: false, code: 'studio_quota_exhausted' } } })
    expect(await tested.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'rejected' })
    quota = false
    expect(await tested.console({ action: 'test' })).toMatchObject({ value: { test: { ok: true }, status: { lastImageFailure: { code: 'studio_quota_exhausted' } } } })
    const status = await tested.console({ action: 'status' }) as { value: { status: { lastImageFailure: Record<string, unknown> } } }
    expect(status.value.status.lastImageFailure).not.toHaveProperty('pausedUntil')
    expect(await tested.mirror({ action: 'start', source: 'visitor' })).toMatchObject({ status: 'accepted', code: 'studio_started' })
  })

  it('gives up a slow studio-default start before the Mirror does and never enters late', async () => {
    vi.useFakeTimers()
    try {
      let release!: () => void
      const gate = new Promise<void>(resolve => { release = resolve })
      const h = harness({ lifecycle: 'activating', experience: async () => { await gate; return { ...defaultExperience(), defaultMode: 'portrait_studio' as const } } })
      h.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
      await vi.advanceTimersByTimeAsync(STUDIO_DEFAULT_START_DEADLINE_MS - 1)
      expect(h.dispatched).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(h.dispatched).toEqual([{ type: 'studio_event', event: { event: 'closed', reason: 'studio_default_unavailable' }, identity: RT1 }])
      expect(h.reports).toContain('studio_default_timeout')
      release()
      await vi.advanceTimersByTimeAsync(0)
      expect(h.dispatched).toHaveLength(1)
      expect(h.reports).not.toContain('studio_started_session_default')
    } finally { vi.useRealTimers() }
  })

  it('lets the operator end the current visit as if it had finished', async () => {
    const h = harness()
    expect(await h.console({ action: 'end' })).toMatchObject({ ok: true, value: { action: { status: 'ignored', code: 'studio_not_active' } } })
    await h.console({ action: 'start' })
    expect(await h.console({ action: 'end' })).toMatchObject({ ok: true, value: { status: { active: false }, action: { status: 'accepted', code: 'studio_operator_ended' } } })
    expect(h.dispatched).toContainEqual({ type: 'studio_event', event: { event: 'keepsake_done', afterPortrait: 'continue' }, identity: RT1 })
    expect(h.dispatched).not.toContainEqual(expect.objectContaining({ event: expect.objectContaining({ event: 'closed' }) }))
    expect(h.reports).toContain('studio_operator_ended')
  })

  it('keeps the name-match test and the test picture on the Mac; Remote Console keeps the live controls', async () => {
    const h = harness()
    const command = { action: 'match_name', name: 'Amy', guests: { names: ['Amy'], match: 'prefer' } }
    expect(await h.remote(command)).toEqual({ ok: false, error: 'console_request_rejected', reason: 'cause=mac_local_only' })
    expect(await h.remote({ action: 'test' })).toEqual({ ok: false, error: 'console_request_rejected', reason: 'cause=mac_local_only' })
    expect(h.reports).toEqual(expect.arrayContaining(['studio_remote_match_name_rejected', 'studio_remote_test_rejected']))
    expect(h.fetchImpl).not.toHaveBeenCalled()
    expect(await h.remote({ action: 'status' })).toMatchObject({ ok: true })
    expect(await h.remote({ action: 'start' })).toMatchObject({ ok: true, value: { action: { code: 'studio_started' } } })
    expect(await h.console(command)).toMatchObject({ ok: true, value: { nameMatches: ['Amy'] } })
  })

  describe('Mirror mode switch', () => {
    const store = (initial: 'conversation' | 'studio' | 'magic' = 'conversation', saveOk = true) => {
      let mode = initial
      type Mode = 'conversation' | 'studio' | 'magic'
      const listeners: ((mode: Mode, previous: Mode, source: 'console' | 'operator') => void)[] = []
      const sessions = new Map<string, 'conversation' | 'studio' | 'magic'>()
      return {
        get: () => mode,
        set: (next: Mode) => { if (!saveOk) return false; if (next !== mode) { const previous = mode; mode = next; listeners.forEach(l => l(next, previous, 'console')) } return true },
        sessionMode: (identity: { realtimeSessionId: string; sessionGeneration: number }) => {
          const key = `${identity.realtimeSessionId}#${identity.sessionGeneration}`
          if (!sessions.has(key)) sessions.set(key, mode)
          return sessions.get(key)!
        },
        subscribe: (listener: (mode: Mode, previous: Mode, source: 'console' | 'operator') => void) => { listeners.push(listener); return () => undefined },
      }
    }
    const events = (h: ReturnType<typeof harness>) => h.dispatched.filter(c => (c as { type: string }).type === 'studio_event').map(c => (c as { event: { event: string } }).event.event)

    it('selects Magic Mirror without starting an Interactive Studio interview', async () => {
      const h = harness({ mirrorMode: store() })
      expect(await h.console({ action: 'mode', mode: 'magic' })).toMatchObject({
        value: { status: { mirrorMode: 'magic', active: false }, action: { code: 'mirror_mode_magic' } } })
      expect(await h.console({ action: 'start' })).toMatchObject({ value: { action: { status: 'rejected' } } })
      expect(events(h)).not.toContain('enter')
    })
    it('reports the mode in Console status and switches it with a result the operator sees', async () => {
      const mirrorMode = store()
      const h = harness({ lifecycle: 'dormant', mirrorMode })
      const status = await h.console({ action: 'status' }) as { value: { status: { mirrorMode: string } } }
      expect(status.value.status.mirrorMode).toBe('conversation')
      const switched = await h.console({ action: 'mode', mode: 'studio' }) as { value: { status: { mirrorMode: string }; action: { status: string; code: string } } }
      expect(switched.value).toMatchObject({ status: { mirrorMode: 'studio' }, action: { status: 'accepted', code: 'mirror_mode_studio' } })
      // Dormant: nothing starts now; the next wake does.
      expect(events(h)).toEqual([])
      const failing = harness({ lifecycle: 'dormant', mirrorMode: store('conversation', false) })
      const refused = await failing.console({ action: 'mode', mode: 'studio' }) as { value: { action: { status: string; code: string } } }
      expect(refused.value.action).toEqual({ status: 'failed', code: 'mirror_mode_save_failed' })
      expect(await h.console({ action: 'mode', mode: 'party' })).toMatchObject({ ok: false, error: 'console_request_invalid' })
    })

    it('starts the studio for the visitor now when switched on mid-conversation, and closes it when switched off', async () => {
      const mirrorMode = store()
      const h = harness({ mirrorMode })
      await h.console({ action: 'mode', mode: 'studio' })
      await vi.waitFor(() => expect(h.dispatched).toContainEqual({ type: 'studio_event',
        event: { event: 'enter', startScript: defaultExperience().studio.startScript, firstStep: expect.stringContaining('準備好的話就告訴我你的名字'), language: 'zh', step: expect.objectContaining({ phase: 'name' }) }, identity: RT1 }))
      expect(h.reports).toContain('studio_started_mode')
      await h.console({ action: 'mode', mode: 'conversation' })
      expect(h.dispatched.at(-1)).toEqual({ type: 'studio_event', event: { event: 'closed', reason: 'studio_operator_exit' }, identity: RT1 })
      // Signed out: the switch is saved, the start is refused with a metadata reason.
      const signedOut = harness({ auth: 'missing', mirrorMode: store() })
      await signedOut.console({ action: 'mode', mode: 'studio' })
      await vi.waitFor(() => expect(signedOut.reports).toContain('studio_mode_start_unavailable'))
      expect(events(signedOut)).toEqual([])
    })

    it('wakes into the studio from the mode captured for that session, whatever the saved per-avatar default', async () => {
      const mirrorMode = store('studio')
      const h = harness({ lifecycle: 'activating', mirrorMode })
      h.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
      await vi.waitFor(() => expect(events(h)).toEqual(['enter']))
      // Switched on while the session was waking (after it captured Conversation): it starts like a live switch.
      const late = store('conversation')
      const l = harness({ lifecycle: 'activating', mirrorMode: late })
      late.sessionMode(RT1)
      late.set('studio')
      l.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
      await vi.waitFor(() => expect(events(l)).toEqual(['enter']))
      expect(l.reports).toContain('studio_started_mode')
      // Conversation mode wakes into a normal conversation.
      const normal = harness({ lifecycle: 'activating', mirrorMode: store('conversation') })
      normal.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(events(normal)).toEqual([])
    })

    it('does not open a studio switched back to Conversation while its start was still checking config', async () => {
      let release!: () => void
      let gate = new Promise<void>(resolve => { release = resolve })
      const experience = async () => { await gate; return defaultExperience() }
      // Live switch: Studio, then Conversation before the checks finish.
      const mirrorMode = store()
      const h = harness({ mirrorMode, experience })
      // Console replies include status, which reads the same config: settle them after the release.
      const switched = [h.console({ action: 'mode', mode: 'studio' }), h.console({ action: 'mode', mode: 'conversation' })]
      release()
      await Promise.all(switched)
      await new Promise(resolve => setTimeout(resolve, 0))
      const status = await h.console({ action: 'status' }) as { value: { status: { mirrorMode: string; active: boolean } } }
      expect(status.value.status).toMatchObject({ mirrorMode: 'conversation', active: false })
      expect(events(h)).toEqual([])
      expect(h.reports).toContain('studio_start_cancelled')
      // Studio wake: switched off while waking, the Mirror is told to greet normally.
      gate = new Promise<void>(resolve => { release = resolve })
      const waking = store('studio')
      const w = harness({ lifecycle: 'activating', mirrorMode: waking, experience })
      w.move({ lifecycle: 'active', realtimeSessionId: 'rt-1', sessionGeneration: 1 })
      const off = w.console({ action: 'mode', mode: 'conversation' })
      release()
      await off
      await vi.waitFor(() => expect(w.dispatched).toContainEqual({ type: 'studio_event', event: { event: 'closed', reason: 'studio_start_cancelled' }, identity: RT1 }))
      expect(events(w)).toEqual(['closed'])
      // Off and on again: only the newer start opens the studio, once.
      gate = new Promise<void>(resolve => { release = resolve })
      const again = harness({ mirrorMode: store(), experience })
      const toggled = (['studio', 'conversation', 'studio'] as const).map(mode => again.console({ action: 'mode', mode }))
      release()
      await Promise.all(toggled)
      await vi.waitFor(() => expect(events(again)).toEqual(['enter']))
      await new Promise(resolve => setTimeout(resolve, 0))
      expect(events(again)).toEqual(['enter'])
    })
  })
})

describe('retired Studio picture hold', () => {
  it('loads settings saved with holdSeconds and drops the unused value', () => {
    const legacy = structuredClone(defaultExperience()) as unknown as { studio: Record<string, unknown> }
    legacy.studio.holdSeconds = 45
    const parsed = parseAvatarExperience(legacy)
    expect(parsed).not.toBeNull()
    expect(parsed!.studio).not.toHaveProperty('holdSeconds')
    expect(parseAvatarExperience(parsed)).toEqual(parsed)
  })
})
