// Live, isolated QA of the published Raven. No visitor data or credentials are copied.
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { verifyBuild } from './qa-build.mjs'
import { acquireElectronOwner, assertElectronStopped } from './electron-owner.mjs'
import { createQaArtifact, finishQaArtifact } from './qa-artifacts.mjs'
import { runRavenQaLaunchAgent } from './raven-qa-launchagent.mjs'
import { RAVEN_SYNTHETIC_MEDIA, RAVEN_CONVERSATION_SCENARIOS, RAVEN_QUALITY_JUDGE_CONTRACT } from '../src/main/raven-conversation-fixture.ts'
import { defaultExperience } from '../src/shared/portrait-studio.ts'
import { studioQaStory } from '../src/main/studio-qa-stories.ts'
import { isCameraQaCase } from '../src/main/camera/qa-cases.ts'
import { isCameraSnapshot } from '../src/shared/camera-tracking.ts'

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const releaseOwner = acquireElectronOwner('raven-qa')
process.once('exit', releaseOwner)
if (process.platform !== 'darwin' || process.cwd() !== '/Users/novalien0424/magic-mirror') throw Error('raven_qa_canonical_mac_required')
const args = process.argv.slice(2), launchAgent = args.includes('--launch-agent')
if (launchAgent) args.splice(args.indexOf('--launch-agent'), 1)
const physical = args.includes('--physical')
if (physical) args.splice(args.indexOf('--physical'), 1)
if (physical && !launchAgent) throw Error('raven_qa_physical_requires_launchagent')
const nativeCameraJourney = args.includes('--native-camera')
if (nativeCameraJourney) args.splice(args.indexOf('--native-camera'), 1)
if (nativeCameraJourney && !launchAgent) throw Error('raven_qa_native_camera_requires_launchagent')
const portraitFixtureIndex = args.indexOf('--portrait-fixture')
const portraitFixturePath = portraitFixtureIndex < 0 ? null : args[portraitFixtureIndex + 1]
if (portraitFixtureIndex >= 0) args.splice(portraitFixtureIndex, 2)
if (portraitFixtureIndex >= 0 && (!launchAgent || !portraitFixturePath || physical)) throw Error('raven_qa_portrait_fixture_requires_isolated_launchagent')
const portraitFixtureBytes = portraitFixturePath ? await readFile(resolve(portraitFixturePath)) : null
if (portraitFixtureBytes && !isCameraSnapshot(JSON.parse(portraitFixtureBytes.toString()))) throw Error('raven_qa_portrait_fixture_invalid')
const personaIndex = args.indexOf('--persona')
const personaVariant = personaIndex < 0 ? 'published' : args[personaIndex + 1]
if (!['published', 'sage', 'authoritative'].includes(personaVariant)) throw Error('raven_qa_persona_invalid')
if (personaIndex >= 0) args.splice(personaIndex, 2)
const effortIndex = args.indexOf('--effort')
const effort = effortIndex < 0 ? null : args[effortIndex + 1]
if (effortIndex >= 0) {
  if (!['minimal', 'low'].includes(effort)) throw Error('raven_qa_effort_invalid')
  args.splice(effortIndex, 2)
}
const resolvedPromptIndex = args.indexOf('--prompt')
const promptVariant = resolvedPromptIndex < 0 ? 'trimmed' : args[resolvedPromptIndex + 1]
if (!['baseline', 'trimmed', 'merged', 'focused'].includes(promptVariant)) throw Error('raven_qa_prompt_invalid')
if (resolvedPromptIndex >= 0) args.splice(resolvedPromptIndex, 2)
const variantIndex = args.indexOf('--variant')
const variant = variantIndex < 0 ? null : args[variantIndex + 1]
if (variantIndex >= 0) {
  if (!['mini', 'full'].includes(variant)) throw Error('raven_qa_variant_invalid')
  args.splice(variantIndex, 2)
}
const cameraCaseIndex = args.indexOf('--camera-case')
const cameraCase = cameraCaseIndex < 0 ? 'baseline' : args[cameraCaseIndex + 1]
if (!isCameraQaCase(cameraCase)) throw Error('camera_qa_case_invalid')
if (cameraCaseIndex >= 0) args.splice(cameraCaseIndex, 2)
const cameraCheckIndex = args.indexOf('--camera-check')
const cameraCheck = cameraCheckIndex < 0 ? 'screen' : args[cameraCheckIndex + 1]
if (!['screen', 'stable', 'cycles', 'soak'].includes(cameraCheck)) throw Error('camera_qa_check_invalid')
if (cameraCheckIndex >= 0) args.splice(cameraCheckIndex, 2)
// Interactive Studio story (portrait_studio only); --keep-transcript keeps the synthetic visit's
// transcript (and Studio pictures) in the run folder for an owner review, never by default.
// It applies to portrait_studio or one selected synthetic conversation scenario.
const storyIndex = args.indexOf('--studio-story')
const story = studioQaStory(storyIndex < 0 ? 'default' : args[storyIndex + 1])
if (!story) throw Error('raven_qa_studio_story_invalid')
if (storyIndex >= 0) args.splice(storyIndex, 2)
const keepTranscript = args.includes('--keep-transcript')
if (keepTranscript) args.splice(args.indexOf('--keep-transcript'), 1)
const nameOnly = args.includes('--studio-name-only')
if (nameOnly) args.splice(args.indexOf('--studio-name-only'), 1)
const studioPhoto = args.includes('--studio-photo')
if (studioPhoto) args.splice(args.indexOf('--studio-photo'), 1)
const selected = args[0] === '--scenario' && args.length === 2 ? args[1] : ''
if (nativeCameraJourney && (!['camera', 'image_skill', 'portrait_studio'].includes(selected) || keepTranscript)) throw Error('raven_qa_native_camera_journey_invalid')
if (portraitFixtureBytes && (!['image_skill', 'portrait_studio'].includes(selected) || keepTranscript)) throw Error('raven_qa_portrait_fixture_journey_invalid')
const liveVoice = ['live_voice', 'live_natural', 'live_natural_patient', 'live_camera', 'live_magic', 'live_chat_photo', 'live_studio_photo', 'live_engineer', 'live_astronaut', 'live_youtube', 'live_youtube_zh', 'live_youtube_room', 'live_studio_silent', 'live_studio'].includes(selected)
if (liveVoice && (!launchAgent || physical || nativeCameraJourney || portraitFixtureBytes || personaVariant !== 'published'
  || effort !== null || variant !== null || promptVariant !== 'trimmed')) throw Error('raven_qa_live_voice_requires_isolated_published_avatar')
const conversationScenario = RAVEN_CONVERSATION_SCENARIOS.some(s => s.id === selected)
if ((storyIndex >= 0 || keepTranscript && !conversationScenario || studioPhoto || nameOnly) && selected !== 'portrait_studio') throw Error('raven_qa_studio_story_requires_portrait_studio')
// A real room microphone could hear non-synthetic speech; keep no conversation transcript then.
if (keepTranscript && conversationScenario && physical) throw Error('raven_qa_keep_transcript_physical_invalid')
if (nameOnly && (studioPhoto || keepTranscript || story.visitor.silentName || !story.visitor.name)) throw Error('raven_qa_name_capture_invalid')
if ((cameraCaseIndex >= 0 || cameraCheckIndex >= 0) && selected !== 'camera_availability') throw Error('camera_qa_scenario_required')
const mediaBgm = selected === 'media_bgm'
const nativeCamera = ['camera_native', 'camera_delivery', 'camera_availability'].includes(selected)
const reviewUi = ['review_ui', 'memory_calendar', 'camera_native', 'camera_delivery', 'camera_availability'].includes(selected)
if (args.length !== 0 && (!selected || ![...RAVEN_CONVERSATION_SCENARIOS.map(s => s.id), 'review_ui', 'memory_calendar', 'live_voice', 'live_natural', 'live_natural_patient', 'live_camera', 'live_magic', 'live_chat_photo', 'live_studio_photo', 'live_engineer', 'live_astronaut', 'live_youtube', 'live_youtube_zh', 'live_youtube_room', 'live_studio_silent', 'live_studio', 'media_bgm', 'media_stop', 'portrait_studio', 'image_skill', 'additional_capabilities', 'camera', 'camera_native', 'camera_delivery', 'camera_availability', 'judge_calibration', 'memory_intent_calibration', 'wake_diagnostic', 'wake_media', 'wake_media_routes', 'wake_media_mac', 'wake_soak', 'wake_soak_mac', 'wake_replay', 'wake_capture', 'wake_control', 'wake_aec', 'wake_aec_alignment', 'wake_aec_alignment_native', 'wake_browser', 'wake_levels', 'wake_levels_asr'].includes(selected))) throw Error('raven_qa_scenario_invalid')
// The caller must preserve operator edits and quit the ordinary app first.
try { assertElectronStopped() } catch (error) {
  if (error.message === 'electron_already_running') throw Error('raven_qa_electron_already_running')
  throw error
}
const build = await verifyBuild(repo)
const operator = join(process.env.HOME, 'Library/Application Support/magic-mirror')
const published = await readFile(join(operator, 'config/active.json'))
const config = JSON.parse(published)
const modelTrial = variant === null && effort === null ? null : JSON.parse(await readFile(join(repo, 'resources/testing/raven-model-ab.v1.json'), 'utf8'))
if (modelTrial) {
  if (modelTrial.version !== 1 || variant !== null && typeof modelTrial.variants?.[variant] !== 'string'
    || effort !== null && !modelTrial.reasoningEfforts?.includes(effort)) throw Error('raven_qa_trial_config_invalid')
  if (variant !== null) config.aiModels.realtimeDialogue.modelId = modelTrial.variants[variant]
  if (effort !== null) config.reasoningEffort = effort
  config.configVersion += 100000
}
if (liveVoice) {
  const live = JSON.parse(await readFile(join(repo, 'resources/config/live.v1.json'), 'utf8'))
  if (live.version !== 'live.v1' || typeof live.model !== 'string' || typeof live.backendModel !== 'string'
    || live.maxOutputTokens > 1536) throw Error('raven_qa_live_voice_config_invalid')
  config.aiModels.realtimeDialogue.modelId = live.model
}
const avatar = config.avatarCatalog?.avatars.find(a => a.id === config.avatarCatalog.activeAvatarId)
const model = config.avatarCatalog?.models.find(m => m.id === avatar?.modelId)
if (avatar?.name !== 'Raven' || !model || avatar.modelId === 'builtin-ren') throw Error('raven_qa_published_raven_required')
if (personaVariant !== 'published') {
  const persona = JSON.parse(await readFile(join(repo, `resources/testing/raven-${personaVariant}-persona.v1.json`), 'utf8'))
  if (persona.version !== 1 || typeof persona.personality !== 'string' || typeof persona.speakingStyle !== 'string') throw Error('raven_qa_persona_invalid')
  avatar.personality = persona.personality
  avatar.speakingStyle = persona.speakingStyle
}
const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const root = await createQaArtifact(repo, stamp)
const data = join(root, 'user-data'), output = join(root, 'screenshots')
for (const path of ['config', 'assets/music', 'assets/visual', 'assets/avatars', 'fixtures/own', 'fixtures/shared']) await mkdir(join(data, path), { recursive: true })
await mkdir(output)
if (selected === 'portrait_studio') await writeFile(join(data, 'studio-qa-story.json'), JSON.stringify({ version: 1, story: story.id, keepTranscript, photo: studioPhoto, nameOnly }))
if (conversationScenario) await writeFile(join(data, 'raven-qa-transcript.json'), JSON.stringify({ version: 1, keepTranscript }))
if (portraitFixtureBytes) await writeFile(join(data, 'portrait-fixture.json'), portraitFixtureBytes, { mode: 0o600 })
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const fingerprint = digest(JSON.stringify(avatar))
const promptPath = { baseline: 'resources/testing/raven-prompt-baseline.v1.json',
  merged: 'resources/testing/raven-merged-media.v1.json', focused: 'resources/testing/raven-focused.v1.json',
  trimmed: 'resources/config/prompts/realtime.v1.json' }[promptVariant]
for (const file of model.files) {
  const target = join(data, 'assets/avatars', model.id, file)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(join(operator, 'assets/avatars', model.id, file), target)
}
// Keep Raven's actual presentation, effects, voice, persona and model settings.
// Only media/scene fixtures and external hardware adapters are substituted.
config.avatarCatalog = { ...config.avatarCatalog, avatars: [avatar], models: [model], locks: [] }
if (liveVoice) {
  const studioLive = ['live_studio_silent', 'live_studio', 'live_studio_photo'].includes(selected)
  const mode = studioLive ? 'studio' : ['live_voice', 'live_natural', 'live_natural_patient', 'live_camera', 'live_chat_photo', 'live_youtube', 'live_youtube_zh', 'live_youtube_room'].includes(selected) ? 'conversation' : 'magic'
  avatar.experience = { ...defaultExperience(), ...avatar.experience, defaultMode: 'conversation' }
  if (studioLive) {
    const studio = avatar.experience.studio
    if (studio.askName === false || studio.questions.length !== 4) throw Error('raven_qa_live_studio_published_flow_changed')
    avatar.experience.guests = structuredClone(defaultExperience().guests)
  }
  await writeFile(join(data, 'mirror-mode.json'), JSON.stringify({ version: 1, mode }))
}
if (selected === 'portrait_studio') {
  // The default story edits one stage prompt of the published studio, proving configurable
  // stage prompts reach the live avatar; any other story replaces the whole studio.
  const experience = avatar.experience ?? defaultExperience()
  avatar.experience = { ...experience, studio: story.id === 'default'
    ? { ...experience.studio, prompts: { ...experience.studio.prompts, ...story.studio.prompts } }
    : { ...(story.id === 'soul' ? experience.studio : defaultExperience().studio), ...story.studio } }
  if (story.guests) avatar.experience.guests = structuredClone(story.guests)
}
const presentationIds = new Set([avatar.presentation.backgroundId, avatar.presentation.entranceVideoId, avatar.presentation.exitVideoId])
config.visualAssets = config.visualAssets.filter(a => presentationIds.has(a.id))
config.musicAssets = config.musicAssets.filter(a => a.id === avatar.presentation.ambienceId)
for (const [kind, assets] of [['visual', config.visualAssets], ['music', config.musicAssets]]) {
  for (const asset of assets) await copyFile(join(operator, 'assets', kind, asset.fileName), join(data, 'assets', kind, asset.fileName))
}
function tone(seconds) {
  const count = seconds * 48000, wav = Buffer.alloc(44 + count * 2)
  wav.write('RIFF'); wav.writeUInt32LE(36 + count * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(count * 2, 40)
  for (let i = 0; i < count; i++) wav.writeInt16LE(Math.round(Math.sin(i / 48000 * Math.PI * 2 * 330) * 3500), 44 + 2 * i)
  return wav
}
const wav = tone(selected === 'media_stop' ? 90 : 8)
if (mediaBgm) await writeFile(join(data, 'assets/music/phase4-qa-tone.wav'), wav)
// The real folder scanner supplies opaque IDs and enforces own/shared scope.
for (const [folder, names] of [['own', ['Folder Beacon', '雨夜鋼琴']], ['shared', ['Shared Lantern']]]) {
  for (const name of names) await writeFile(join(data, 'fixtures', folder, name + '.wav'), wav)
}
await copyFile(join(repo, 'resources/phase4-trial-assets/phase4-finite-silent.webm'), join(data, 'fixtures/own', 'Sky.webm'))
await writeFile(join(data, 'media-folders.json'), JSON.stringify({ version: 1, links: { [`avatar:${avatar.id}`]: join(data, 'fixtures/own'), shared: join(data, 'fixtures/shared') } }))
for (const media of RAVEN_SYNTHETIC_MEDIA) {
  const video = media.kind === 'video', bytes = video ? await readFile(join(repo, 'resources/phase4-trial-assets/phase4-finite-silent.webm')) : wav
  const fileName = media.assetId + (video ? '.webm' : '.wav')
  await writeFile(join(data, 'assets', video ? 'visual' : 'music', fileName), bytes)
  const asset = { id: media.assetId, name: media.name, fileName, mimeType: video ? 'video/webm' : 'audio/wav', byteLength: bytes.length, sha256: digest(bytes) }
  if (video) config.visualAssets.push({ ...asset, kind: 'video', width: 360, height: 640, orientation: 'portrait', durationMs: 3000, audioTrack: 'absent', windowsDecode: 'passed' })
  else config.musicAssets.push(asset)
}
avatar.mediaSkill = { ...avatar.mediaSkill, resources: mediaBgm ? [] : RAVEN_SYNTHETIC_MEDIA }
config.adapters = { lighting: 'mock', fog: 'mock', music: 'mock' }
const action = { id: 'qa-spell-light', name: 'QA light', enabled: true, kind: 'lighting', command: 'on', presetId: 'qa-blue' }
const scene = { id: 'qa-spell-scene', name: 'QA scene', enabled: true, stages: [{ id: 'qa-spell-stage', name: 'QA stage', endCondition: { kind: 'duration', durationMs: 500 }, actionIds: [action.id] }] }
config.sceneActions = [action]; config.scenes = []; config.spells = []
avatar.scenes = [scene]
avatar.spells = [{ id: 'qa-spell', name: 'QA exact spell', phrase: '施放咒語，點亮銀燈', sceneId: scene.id, enabled: true, cooldownMs: 1000 }]
for (const slot of ['active', 'draft', 'previous']) await writeFile(join(data, 'config', slot + '.json'), JSON.stringify(config), { mode: 0o600 })
// Preserve device routing and gain, without copying device-independent visitor data.
await copyFile(join(operator, 'audio-devices.json'), join(data, 'audio-devices.json'))
await writeFile(join(root, 'build.json'), JSON.stringify(build))
await writeFile(join(root, 'raven-provenance.json'), JSON.stringify({ publishedConfigSha256: digest(published), avatarFingerprint: fingerprint,
  promptVariant, personaVariant,
  reasoningEffort: config.reasoningEffort,
  promptCatalogSha256: digest(await readFile(join(repo, promptPath))),
  toolCatalogSha256: promptVariant !== 'trimmed'
    ? digest(JSON.stringify(JSON.parse(await readFile(join(repo, promptPath), 'utf8')).tools))
    : digest(await readFile(join(repo, 'resources/config/prompts/realtime-tools.v1.json'))),
  judgeVersion: RAVEN_QUALITY_JUDGE_CONTRACT.version,
  probeSha256: digest(await readFile(join(repo, 'src/main/raven-conversation-probe.ts'))),
  // Include the scenario criteria and supplemental runtime judge instructions.
  judgeCriteriaSha256: digest(Buffer.concat(await Promise.all(['src/main/raven-conversation-fixture.ts', 'src/main/raven-conversation-qa.ts',
    'src/main/raven-camera-input-qa.ts', 'src/main/raven-conversation-judge.ts'].map(path => readFile(join(repo, path)))))),
  modelTrial: modelTrial ? { version: modelTrial.version, variant, configVersion: config.configVersion } : null,
  name: avatar.name, rig: model.name, modelId: model.id, voice: avatar.voice, models: config.aiModels,
  substitutions: ['isolated identity database', 'synthetic media folders', ...(physical || nativeCamera || nativeCameraJourney || portraitFixtureBytes ? [] : ['synthetic camera frame']),
    ...(portraitFixtureBytes ? [nativeCameraJourney ? 'owner-authorized public portrait replaces each successfully captured native still' : 'owner-authorized public portrait fixture; native capture verified separately'] : []), 'one fixture spell with mock hardware'],
  deviceRoute: nativeCamera ? 'native_camera_only_silent' : physical ? 'mac_speaker_to_jabra_microphone_and_native_camera' : nativeCameraJourney ? 'virtual_microphone_and_native_camera' : portraitFixtureBytes ? 'virtual_microphone_and_public_portrait_fixture' : 'virtual_microphone_and_camera_fixture',
  imageRetention: nativeCameraJourney && !portraitFixtureBytes ? 'none_including_derived_artwork_and_screenshots' : 'synthetic_or_public_fixture_qa_screenshots',
  portraitFixtureSha256: portraitFixtureBytes ? digest(portraitFixtureBytes) : null,
  tvShutdown: 'session_scoped_qa_exemption',
  humanAcousticAcceptance: 'not_executed', portraitAcceptance: 'not_executed' }, null, 2))
const env = { ...process.env, MIRROR_PHASE4_QA: '1', MIRROR_RAVEN_CONVERSATION_QA: '1', MIRROR_PHASE4_QA_LIVE: '1',
  MIRROR_RAVEN_CONVERSATION_QA_SCENARIO: selected,
  MIRROR_PHASE4_QA_CONSOLE: '1', MIRROR_PHASE4_QA_OUTPUT_DIR: output, MIRROR_PHASE0_USER_DATA_ROOT: root,
  MIRROR_USER_DATA_DIR: data, MIRROR_SMOKE_MS: ['live_studio', 'live_studio_photo'].includes(selected) ? '400000' : selected === 'live_studio_silent' ? '180000' : liveVoice ? '140000' : ['wake_soak', 'wake_soak_mac'].includes(selected) ? '2400000' : selected === 'camera_availability' && cameraCheck === 'soak' ? '2100000' : '1800000', MIRROR_DEVELOPER_MODE: 'disabled' }
for (const key of Object.keys(env)) if (key.startsWith('MIRROR_') && !['MIRROR_PHASE4_QA', 'MIRROR_RAVEN_CONVERSATION_QA', 'MIRROR_RAVEN_CONVERSATION_QA_SCENARIO', 'MIRROR_PHASE4_QA_LIVE', 'MIRROR_PHASE4_QA_CONSOLE', 'MIRROR_PHASE4_QA_OUTPUT_DIR', 'MIRROR_PHASE0_USER_DATA_ROOT', 'MIRROR_USER_DATA_DIR', 'MIRROR_SMOKE_MS', 'MIRROR_DEVELOPER_MODE'].includes(key)) delete env[key]
env.MIRROR_QA_PROMPT_VARIANT = promptVariant
if (selected === 'camera_availability') Object.assign(env, { MIRROR_CAMERA_QA_CASE: cameraCase, MIRROR_CAMERA_QA_CHECK: cameraCheck })
if (physical) env.MIRROR_QA_PHYSICAL_DEVICES = '1'
if (nativeCameraJourney) env.MIRROR_QA_NATIVE_CAMERA = '1'
if (portraitFixtureBytes) env.MIRROR_QA_PORTRAIT_FIXTURE = '1'
if (mediaBgm) Object.assign(env, { MIRROR_RAVEN_CONVERSATION_QA: '0', MIRROR_PHASE4_QA_LIVE: '0',
  MIRROR_MEDIA_SKILL_QA: '1', MIRROR_MEDIA_SKILL_QA_FUNCTIONAL: '1' })
if (reviewUi) Object.assign(env, { MIRROR_RAVEN_CONVERSATION_QA: '0', MIRROR_PHASE4_QA_LIVE: '0', MIRROR_REVIEW_UI_QA: '1',
  ...(selected === 'memory_calendar' ? { MIRROR_MEMORY_CALENDAR_QA: '1' } : {}) })
let exit
if (launchAgent) exit = await runRavenQaLaunchAgent({ repo, root, stamp, environment: env })
else {
  const child = spawn(join(repo, 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'), [repo], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] })
  // Production logs are metadata-only; never expose native/provider diagnostic text.
  let pending = '', resultCount = 0, passed = false
  child.stdout.on('data', chunk => {
    pending += chunk.toString()
    const lines = pending.split(/\r?\n/); pending = lines.pop() ?? ''
    for (const line of lines) if (/^(?:PHASE4_|BOOT_|LIFECYCLE_|WAKE_|SHUTDOWN_|WINDOW_)/.test(line)) {
      process.stdout.write(line + '\n')
      if (line.includes('PHASE4_QA_RESULT')) { resultCount++; passed = /status=passed|"status":"passed"/.test(line) }
    }
  })
  child.stderr.resume()
  const code = await new Promise(resolveExit => { child.once('error', () => resolveExit(2)); child.once('exit', c => resolveExit(c ?? 2)) })
  exit = code === 0 && resultCount === 1 && passed ? 0 : 2
}
await finishQaArtifact(repo, stamp, exit)
console.log(JSON.stringify({ event: 'raven_qa_complete', exit, evidence: join(root, 'evidence.json') }))
process.exitCode = exit
