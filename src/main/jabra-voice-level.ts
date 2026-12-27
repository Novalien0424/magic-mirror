import type { LifecycleState } from '../shared/types'

export type JabraVoiceLevelReason = 'jabra_voice_level_reset' | 'jabra_voice_level_qa_skipped'

/**
 * The Jabra keeps a separate stored volume for its call path, which a conversation's
 * echo-cancelled capture enters (found 2026-11-08; the app's wake listener does not). A write made
 * there persists, and the level stays after the capture closes. It had been left at step 0
 * (muted) during the 11-07 sound work, and START's and STOP's resets, run outside a call, never
 * reached it. The first conversation after each app start or voice-mode button returns it to the
 * Jabra's normal level (`stop-state --reset-voice`, which watches the switch for 10 s). Later
 * conversations keep what the visitor set with the Jabra's buttons. QA runs keep their quiet
 * levels and only report the skip.
 */
export function createJabraVoiceLevel(input: {
  readonly enabled: boolean
  reset(): Promise<void>
  report(reason: JabraVoiceLevelReason): void
  degraded(reason: 'jabra_voice_level_reset_failed'): void
}) {
  type Visit = { generation: number; active: boolean; attempt: 'pending' | 'after_active' | 'finished' }
  let generation = 0
  let appliedGeneration = -1
  let visit: Visit | undefined
  let running = false
  let skipReported = false

  const startReset = (): void => {
    const target = visit
    if (!target || running || target.generation !== generation || appliedGeneration === generation
      || target.attempt === 'finished' || (target.attempt === 'after_active' && !target.active)) return
    if (!input.enabled) {
      appliedGeneration = generation
      if (!skipReported) { skipReported = true; input.report('jabra_voice_level_qa_skipped') }
      return
    }

    running = true
    target.attempt = 'finished'
    void (async () => {
      try {
        await input.reset()
        if (target.active) appliedGeneration = target.generation
        // A slow activation can outlast the helper. Try once more on the call path.
        else target.attempt = 'after_active'
        input.report('jabra_voice_level_reset')
      } catch {
        input.degraded('jabra_voice_level_reset_failed')
      } finally {
        running = false
        // A newer visit may already have started while the previous helper was exiting.
        startReset()
      }
    })()
  }

  return {
    arm(): void { generation++ },
    /** Main passes every lifecycle change. The helper starts as the conversation opens the microphone. */
    lifecycle(state: LifecycleState): void {
      if (state === 'activating') visit = { generation, active: false, attempt: 'pending' }
      else if (state === 'active' && visit) visit.active = true
      else visit = undefined
      startReset()
    },
  }
}
