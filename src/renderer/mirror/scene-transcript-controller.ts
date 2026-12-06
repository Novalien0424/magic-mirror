import { createSpellTriggerGuard, type SpellTriggerGuard } from '../../main/scenes/spell-trigger'
import { isSpellAttempt, spokenCommandKey } from '../../shared/spoken-command'
import type { ScenePublicCatalog, SceneStartResult, SceneStatusEvent } from '../../shared/types'
import type { SpellAnnouncementResult } from './spell-announcement'

interface SceneTranscriptBridge {
  getSceneCatalog(): Promise<ScenePublicCatalog>
  triggerScene(request: Readonly<{ spellId: string; turnId: string }>): Promise<SceneStartResult>
  stopScene(request: Readonly<{ runId: string; turnId: string }>): Promise<'stopped' | 'stale'>
}

export type SceneTranscriptDecision =
  | Readonly<{ decision: 'triggered'; result: SceneStartResult }>
  | Readonly<{ decision: 'stopped'; result: 'stopped' | 'stale' }>
  | Readonly<{ decision: 'ignored' | 'failed'; reason: string }>

export interface SceneTranscriptController {
  handleStatus(event: SceneStatusEvent): void
  handleInputItemCreated(itemId: string, turnId?: string): void
  handleCompletedTranscript(input: Readonly<{
    itemId: string
    transcript: string
    realtimeSessionId: string
  }>): Promise<SceneTranscriptDecision>
}

const TURN_LIMIT = 2048

export function createSceneTranscriptController(input: Readonly<{
  bridge: SceneTranscriptBridge
  interrupt: () => Promise<unknown>
  announceSpell?: () => Promise<SpellAnnouncementResult>
  retrySpell?: () => Promise<SpellAnnouncementResult>
  claimControlTurn?: (itemId: string) => void
  isCurrentSession?: (sessionId: string) => boolean
  metadataSink?: (reason: string, realtimeSessionId: string) => void
}>): SceneTranscriptController {
  const boundaries = new Map<string, { runId: string | null; turnId: string }>()
  const turnOrder: string[] = []
  const consumed = new Set<string>()
  let activeRunId: string | null = null
  let catalogVersion = -1
  let stopPhrase = ''
  let spellGuard: SpellTriggerGuard | null = null

  const report = (reason: string, sessionId: string): void => {
    try { input.metadataSink?.(reason, sessionId) } catch { /* metadata is non-gating */ }
  }

  const refreshCatalog = async (): Promise<void> => {
    const catalog = await input.bridge.getSceneCatalog()
    if (catalog.configVersion === catalogVersion) return
    catalogVersion = catalog.configVersion
    stopPhrase = spokenCommandKey(catalog.stopPhrase)
    spellGuard = createSpellTriggerGuard(catalog.spells.map((spell) => ({
      spellId: spell.id,
      phrase: spell.phrase,
    })))
  }

  return Object.freeze({
    handleStatus(event: SceneStatusEvent): void {
      if (event.type === 'finished') {
        if (event.result.runId === activeRunId) activeRunId = null
      } else {
        activeRunId = event.runId
      }
    },

    handleInputItemCreated(itemId: string, turnId?: string): void {
      if (boundaries.has(itemId) || consumed.has(itemId)) return
      // Main's consumed turn IDs outlive this controller across avatar remounts.
      boundaries.set(itemId, {
        runId: activeRunId,
        turnId: turnId ?? `scene-turn-${crypto.randomUUID()}`,
      })
      turnOrder.push(itemId)
      if (turnOrder.length > TURN_LIMIT) {
        const expired = turnOrder.shift()
        if (expired !== undefined) {
          boundaries.delete(expired)
          consumed.delete(expired)
        }
      }
    },

    async handleCompletedTranscript(completed: Readonly<{
      itemId: string; transcript: string; realtimeSessionId: string
    }>): Promise<SceneTranscriptDecision> {
      if (consumed.has(completed.itemId)) return { decision: 'ignored', reason: 'duplicate_turn' }
      const boundary = boundaries.get(completed.itemId)
      if (boundary === undefined || completed.transcript.trim() === '') {
        report('transcript_unavailable', completed.realtimeSessionId)
        return { decision: 'ignored', reason: 'transcript_unavailable' }
      }
      boundaries.delete(completed.itemId)
      consumed.add(completed.itemId)
      try {
        await refreshCatalog()
        const normalized = spokenCommandKey(completed.transcript)
        if (stopPhrase !== '' && normalized === stopPhrase) {
          input.claimControlTurn?.(completed.itemId)
          if (boundary.runId === null) {
            report('stale_scene_stop', completed.realtimeSessionId)
            return { decision: 'ignored', reason: 'stale_scene_stop' }
          }
          await input.interrupt()
          const result = await input.bridge.stopScene({ runId: boundary.runId, turnId: boundary.turnId })
          if (result === 'stale') report('stale_scene_stop', completed.realtimeSessionId)
          return { decision: 'stopped', result }
        }
        const decision = spellGuard?.evaluate({
          turnId: boundary.turnId,
          status: 'final',
          transcript: completed.transcript,
        })
        if (decision === undefined || decision.decision === 'ignore') {
          const reason = decision?.reason === 'not_exact_match' && isSpellAttempt(completed.transcript)
            ? 'spell_command_not_recognized' : decision?.reason ?? 'invalid_config'
          report(reason, completed.realtimeSessionId)
          if (reason === 'spell_command_not_recognized' && input.isCurrentSession?.(completed.realtimeSessionId) !== false) {
            input.claimControlTurn?.(completed.itemId)
            await input.interrupt()
            if (input.isCurrentSession?.(completed.realtimeSessionId) !== false && input.retrySpell) {
              void input.retrySpell().then(result => report(result.status === 'completed' ? 'spell_retry_completed' : result.reason, completed.realtimeSessionId))
                .catch(() => report('spell_retry_unavailable', completed.realtimeSessionId))
            }
          }
          return { decision: 'ignored', reason }
        }
        if (input.isCurrentSession?.(completed.realtimeSessionId) === false) {
          report('spell_session_stale', completed.realtimeSessionId)
          return { decision: 'ignored', reason: 'spell_session_stale' }
        }
        input.claimControlTurn?.(completed.itemId)
        await input.interrupt()
        if (input.isCurrentSession?.(completed.realtimeSessionId) === false) {
          report('spell_session_stale', completed.realtimeSessionId)
          return { decision: 'ignored', reason: 'spell_session_stale' }
        }
        // The exact completed command authorizes the scene. Speech is feedback,
        // not a second authorization gate that ambient VAD can revoke.
        const result = await input.bridge.triggerScene({ spellId: decision.spellId, turnId: decision.turnId })
        report(result.status === 'accepted' ? 'spell_command_accepted' : 'spell_command_rejected', completed.realtimeSessionId)
        if (result.status === 'accepted' && input.announceSpell && input.isCurrentSession?.(completed.realtimeSessionId) !== false) {
          void Promise.resolve().then(() => input.announceSpell!()).then(announcement => {
            report(announcement.status === 'completed' ? 'spell_announcement_completed' : announcement.reason, completed.realtimeSessionId)
          }).catch(() => report('spell_announcement_unavailable', completed.realtimeSessionId))
        }
        return {
          decision: 'triggered',
          result,
        }
      } catch {
        report('scene_trigger_failed', completed.realtimeSessionId)
        return { decision: 'failed', reason: 'scene_trigger_failed' }
      }
    },
  })
}
