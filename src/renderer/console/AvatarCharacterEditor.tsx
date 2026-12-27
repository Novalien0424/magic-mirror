import * as React from 'react'
import type { ConsoleWakeTuningDefaults } from '../../shared/console-types'
import { useEffect, useRef, useState } from 'react'
import { HelpField } from './HelpField'
import { NumberInput } from './NumberInput'
import { FIELD_HELP } from './field-help-text'
import type { AvatarProfile, AvatarWakeTuning } from '../../shared/avatar-profiles'
import { DEFAULT_CLOUD_SEARCH_PHRASE, LEGACY_SLEEP_PHRASE, validSpokenPhrase } from '../../shared/avatar-commands'
import { avatarWakeSettings, rebindWakeTuning, WAKE_TUNING_FIELDS } from '../../shared/avatar-wake-settings'
import type { MirrorMode } from '../../shared/portrait-studio'
import { DEFAULT_PRESENTATION } from '../../shared/presentation'
import { WakeCalibrationPanel } from './WakeCalibrationPanel'

const WAKE_MODES = {
  conversation: 'Mirror Chat',
  magic: 'Magic Mirror',
  studio: 'Interactive Studio',
} as const satisfies Record<MirrorMode, string>

export function AvatarCharacterEditor({ avatar, onChange, disabled, focusName, onNameFocused, wakeDefaults, calibrationBridge, visible = true }: {
  calibrationBridge?: Pick<import('../../shared/bridge').ConsoleBridge, 'wakeCalibration'> | null
  visible?: boolean
  wakeDefaults?: ConsoleWakeTuningDefaults | null
  focusName?: boolean; onNameFocused?: () => void
  avatar: AvatarProfile; onChange(avatar: AvatarProfile): void; disabled: boolean
}): React.JSX.Element {
  const nameInput = useRef<HTMLInputElement>(null)
  const fieldPath = (field: string): string => `avatar.${avatar.id}.${field}`
  const [tuningOpen, setTuningOpen] = useState(false)
  const [tuningMode, setTuningMode] = useState<MirrorMode>('conversation')
  useEffect(() => {
    if (focusName && !disabled) { nameInput.current?.focus(); nameInput.current?.select(); onNameFocused?.() }
  }, [avatar.id, focusName, disabled, onNameFocused])
  const settings = { name: avatar.name, personality: avatar.personality, speakingStyle: avatar.speakingStyle,
    wakePhrase: avatarWakeSettings(avatar, 'conversation').phrase,
    sleepPhrase: avatar.sleepPhrase ?? LEGACY_SLEEP_PHRASE,
    cloudSearchPhrase: avatar.cloudSearchPhrase ?? DEFAULT_CLOUD_SEARCH_PHRASE,
    spellPhrases: avatar.spells.filter(s => s.enabled).map(s => s.phrase),
    wakeGreeting: avatar.presentation.wakeGreeting ?? DEFAULT_PRESENTATION.wakeGreeting!,
    sleepFarewell: avatar.presentation.sleepFarewell ?? DEFAULT_PRESENTATION.sleepFarewell! }
  const { phrase: tuningPhrase, tuning } = avatarWakeSettings(avatar, tuningMode)
  const tuningField = WAKE_TUNING_FIELDS[tuningMode]
  const magicWakePhrase = avatarWakeSettings(avatar, 'magic').phrase
  const tuningEnabled = tuning?.enabled === true && tuning.phrase === tuningPhrase
  const updateTuning = (change: Partial<AvatarWakeTuning>): void => {
    const next: AvatarWakeTuning = {
      ...(tuning ?? { enabled: false }),
      ...change,
      phrase: tuningPhrase,
    }
    onChange({ ...avatar, [tuningField]: next })
  }
  const effective = (key: 'threshold' | 'score' | 'numTrailingBlanks'): number | '' => (tuningEnabled ? tuning?.[key] : undefined) ?? wakeDefaults?.[key] ?? ''
  const optionalNumber = (value: string): number | undefined => value.trim() === '' ? undefined : Number(value)
  return <fieldset disabled={disabled} className="avatar-character"><legend className="console__sr-only">Persona</legend>
    <div className="console__form-grid">
      <HelpField fieldPath={fieldPath('name')} error={!avatar.name.trim() ? 'Enter an avatar name.' : undefined} help={FIELD_HELP.avatarName}>Avatar name<input required ref={nameInput} aria-label="Avatar name" aria-invalid={!avatar.name.trim() || undefined} maxLength={80} value={avatar.name} onChange={e => onChange({ ...avatar, name: e.currentTarget.value })} /></HelpField>
      <HelpField fieldPath={fieldPath('wakePhrase')} help={FIELD_HELP.avatarWakePhrase}>Conversation wake phrase<input aria-label="Avatar wake phrase" maxLength={96} value={settings.wakePhrase} onChange={e => {
        const wakePhrase = e.currentTarget.value
        onChange({ ...avatar, wakePhrase, wakeTuning: rebindWakeTuning(avatar.wakeTuning, wakePhrase) })
      }} /></HelpField>
      <HelpField fieldPath={fieldPath('magicWakePhrase')} help={FIELD_HELP.magicWakePhrase}
        error={validSpokenPhrase(magicWakePhrase) ? undefined : 'Enter a wake phrase of 1 to 96 characters on one line.'}>Magic Mirror wake phrase<input
          aria-label="Magic Mirror wake phrase" required maxLength={96} value={magicWakePhrase} onChange={e => {
            const magicWakePhrase = e.currentTarget.value
            onChange({ ...avatar, magicWakePhrase, magicWakeTuning: rebindWakeTuning(avatar.magicWakeTuning, magicWakePhrase) })
          }} /></HelpField>
      <HelpField fieldPath={fieldPath('sleepPhrase')} help={FIELD_HELP.avatarSleepPhrase}>Sleep phrase<input aria-label="Avatar sleep phrase" maxLength={96} value={settings.sleepPhrase} onChange={e => onChange({ ...avatar, sleepPhrase: e.currentTarget.value })} /></HelpField>
      <HelpField fieldPath={fieldPath('cloudSearchPhrase')} help={FIELD_HELP.avatarCloudSearchPhrase}>Online search phrase<input aria-label="Avatar online search phrase" maxLength={96} value={settings.cloudSearchPhrase} onChange={e => onChange({ ...avatar, cloudSearchPhrase: e.currentTarget.value })} /></HelpField>
      <HelpField fieldPath={fieldPath('personality')} help={FIELD_HELP.personality}>Personality<textarea rows={5} maxLength={12000} value={avatar.personality} onChange={e => onChange({ ...avatar, personality: e.currentTarget.value })} /></HelpField>
      <HelpField fieldPath={fieldPath('idleSeconds')} help={FIELD_HELP.idle}>Sleep after inactivity (seconds)<NumberInput type="number" min={1} max={86400} value={avatar.idleSeconds} onChange={e => onChange({ ...avatar, idleSeconds: Number(e.currentTarget.value) })} /></HelpField>
    </div>
    <details className="avatar-wake-tuning" onToggle={event => setTuningOpen(event.currentTarget.open)}>
      <summary>Wake sensitivity tuning</summary>
      <HelpField help={FIELD_HELP.avatarWakeMode}>Wake tuning mode <select value={tuningMode} onChange={e => {
        const mode = e.currentTarget.value
        if (mode === 'conversation' || mode === 'magic' || mode === 'studio') setTuningMode(mode)
      }}>
        {Object.entries(WAKE_MODES).map(([mode, label]) => <option key={mode} value={mode}>{label}</option>)}
      </select></HelpField>
      <p>Wake phrase <strong>{tuningPhrase}</strong></p>
      <p className="console__muted">Enable tuning for this mode, then Save all changes → Publish all changes. Clear an override to inherit its package value.</p>
      {wakeDefaults ? <p aria-label="Wake package defaults">Package defaults: threshold {wakeDefaults.threshold} · score {wakeDefaults.score} · trailing blanks {wakeDefaults.numTrailingBlanks}.</p>
        : <p role="status">Package values unavailable. Check the wake package status; existing overrides are retained.</p>}
      <div className="console__form-grid">
        <HelpField fieldPath={fieldPath(`${tuningField}.enabled`)} help={FIELD_HELP.avatarWakeTuningEnable}>Use tuning for this mode<input aria-label="Enable avatar wake tuning" type="checkbox" checked={tuningEnabled} disabled={!validSpokenPhrase(tuningPhrase)} onChange={e => updateTuning({ enabled: e.currentTarget.checked })} /></HelpField>
        <HelpField fieldPath={fieldPath(`${tuningField}.threshold`)} help={FIELD_HELP.avatarWakeThreshold}>Threshold override (0–1)<input aria-label="Wake threshold override" type="number" min={0} max={1} step={0.01} placeholder="Unavailable" disabled={!tuningEnabled} value={effective('threshold')} onChange={e => updateTuning({ threshold: optionalNumber(e.currentTarget.value) })} /></HelpField>
        <HelpField fieldPath={fieldPath(`${tuningField}.score`)} help={FIELD_HELP.avatarWakeScore}>Score override (&gt;0)<input aria-label="Wake score override" type="number" min={0.01} max={100} step={0.01} placeholder="Unavailable" disabled={!tuningEnabled} value={effective('score')} onChange={e => updateTuning({ score: optionalNumber(e.currentTarget.value) })} /></HelpField>
        <HelpField fieldPath={fieldPath(`${tuningField}.numTrailingBlanks`)} help={FIELD_HELP.avatarWakeTrailingBlanks}>Trailing blanks (1–100)<input aria-label="Wake trailing blanks override" type="number" min={1} max={100} step={1} placeholder="Unavailable" disabled={!tuningEnabled} value={effective('numTrailingBlanks')} onChange={e => updateTuning({ numTrailingBlanks: optionalNumber(e.currentTarget.value) })} /></HelpField>
      </div>
      <p aria-label="Effective wake tuning">Effective draft values: threshold {effective('threshold') === '' ? 'unavailable' : effective('threshold')} ({tuningEnabled && tuning?.threshold !== undefined ? 'override' : 'package'}) · score {effective('score') === '' ? 'unavailable' : effective('score')} ({tuningEnabled && tuning?.score !== undefined ? 'override' : 'package'}) · trailing blanks {effective('numTrailingBlanks') === '' ? 'unavailable' : effective('numTrailingBlanks')} ({tuningEnabled && tuning?.numTrailingBlanks !== undefined ? 'override' : 'package'}).</p>
      {calibrationBridge?.wakeCalibration && wakeDefaults && validSpokenPhrase(tuningPhrase) && <WakeCalibrationPanel
        key={`${avatar.id}:${tuningMode}`} bridge={calibrationBridge} visible={visible && tuningOpen} avatarName={avatar.name}
        initial={{ avatarId: avatar.id, phrase: tuningPhrase, threshold: Number(effective('threshold')), score: Number(effective('score')), numTrailingBlanks: Number(effective('numTrailingBlanks')) }}
        onApply={values => updateTuning({ enabled: true, threshold: values.threshold, score: values.score, numTrailingBlanks: values.numTrailingBlanks })} />}
    </details>
    <p className="console__muted">Published voice and character changes apply to the next conversation. Both visitor and avatar speech keep the conversation awake.</p>
  </fieldset>
}
