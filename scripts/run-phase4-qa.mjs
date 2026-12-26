import { createHash } from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { cp, lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { verifyBuild } from './qa-build.mjs'
import { acquireElectronOwner, assertElectronStopped } from './electron-owner.mjs'
import { createQaArtifact, finishQaArtifact } from './qa-artifacts.mjs'
import { MEMORY_CONVERSATION_FIXTURE } from '../src/main/memory-conversation-fixture.ts'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const releaseOwner = acquireElectronOwner('phase4-qa')
process.once('exit', releaseOwner)
assertElectronStopped()
const modes = ['--music-only', '--lifecycle-live', '--spells-live', '--video-fades', '--live', '--manual', '--editor', '--console', '--cubism', '--profiles', '--audio', '--field-help', '--active-bgm', '--ritual', '--operator-loop', '--media-skill', '--media-skill-functional', '--memory', '--memory-live', '--memory-conversation', '--studio-journey', '--web-console']
const args = process.argv.slice(2)
modes.push('--dance-floor', '--operator-music')
if (args.some(arg => !modes.includes(arg)) || args.length > 1) {
  throw new Error('phase4_qa_mode_invalid')
}
const musicOnly = process.argv.includes('--music-only')
const spellsLive = process.argv.includes('--spells-live')
const lifecycleLive = process.argv.includes('--lifecycle-live') || spellsLive
const live = process.argv.includes('--live') || lifecycleLive
const webConsole = process.argv.includes('--web-console')
const manual = process.argv.includes('--manual') || webConsole
const cubismOnly = process.argv.includes('--cubism')
const profileOnly = process.argv.includes('--profiles')
const audioOnly = process.argv.includes('--audio')
const activeBgmOnly = process.argv.includes('--active-bgm')
const ritualOnly = process.argv.includes('--ritual')
const operatorMusic = process.argv.includes('--operator-music')
const operatorLoopOnly = operatorMusic || process.argv.includes('--operator-loop')
const danceFloorOnly = process.argv.includes('--dance-floor')
const mediaSkillFunctional = process.argv.includes('--media-skill-functional')
const mediaSkillOnly = process.argv.includes('--media-skill') || mediaSkillFunctional
const memoryLive = process.argv.includes('--memory-live')
const memoryConversation = process.argv.includes('--memory-conversation')
const memoryOnly = process.argv.includes('--memory') || memoryLive || memoryConversation
const fieldHelpOnly = process.argv.includes('--field-help')
const studioJourneyOnly = process.argv.includes('--studio-journey')
const editorOnly = process.argv.includes('--editor') || cubismOnly || profileOnly || audioOnly || fieldHelpOnly || memoryOnly || studioJourneyOnly || webConsole
const videoFades = process.argv.includes('--video-fades')
const consoleOnly = process.argv.includes('--console') || editorOnly || videoFades || activeBgmOnly || ritualOnly || operatorLoopOnly || danceFloorOnly || mediaSkillOnly || memoryOnly
if (consoleOnly && (live || musicOnly)) throw new Error('phase4_qa_incompatible_modes')
if (resolve(process.cwd()).toLowerCase() !== repoRoot.toLowerCase()
  || process.platform === 'win32' && repoRoot.toLowerCase() !== resolve('C:/Project/magic-mirror').toLowerCase()
  || process.platform === 'darwin' && repoRoot !== '/Users/novalien0424/magic-mirror') {
  throw new Error('phase4_qa_requires_canonical_checkout_cwd')
}
// Operator-loop case 19 needs Main's display listeners, which exist only with the production
// MIRROR_DISPLAY target. Take an explicit value, else the installed LaunchAgent's; fail before launch.
let operatorLoopDisplay = operatorLoopOnly ? process.env.MIRROR_DISPLAY?.trim() || '' : ''
if (operatorLoopOnly && !operatorLoopDisplay && process.platform === 'darwin') {
  const plist = join(homedir(), 'Library/LaunchAgents/com.magicmirror.launchagent.plist')
  const read = spawnSync('/usr/bin/plutil', ['-extract', 'EnvironmentVariables.MIRROR_DISPLAY', 'raw', '-o', '-', plist], { encoding: 'utf8', timeout: 10_000 })
  operatorLoopDisplay = read.status === 0 ? read.stdout.trim() : ''
}
if (operatorLoopOnly && !operatorLoopDisplay) throw new Error('phase4_qa_operator_loop_requires_mirror_display')
const buildProvenance = await verifyBuild(repoRoot).catch(() => {
  throw new Error('phase4_qa_build_unverified_run_npm_run_build')
})

const stamp = new Date().toISOString().replaceAll(':', '-').replaceAll('.', '-')
const root = await createQaArtifact(repoRoot, stamp)
const userDataDir = join(root, 'user-data')
const outputDir = join(root, 'screenshots')
const configDir = join(userDataDir, 'config')
const musicDir = join(userDataDir, 'assets', 'music')
const visualDir = join(userDataDir, 'assets', 'visual')
await Promise.all([mkdir(configDir, { recursive: true }), mkdir(musicDir, { recursive: true }), mkdir(visualDir, { recursive: true }), mkdir(outputDir, { recursive: true })])
await writeFile(join(root, 'build.json'), JSON.stringify(buildProvenance))
if (webConsole) await writeFile(join(userDataDir, 'web-console.json'), await readFile(join(homedir(), 'Library/Application Support/magic-mirror/web-console.json')))

function makeToneWav(durationSeconds = 4, sampleRate = 48_000) {
  const sampleCount = durationSeconds * sampleRate
  const dataLength = sampleCount * 2
  const buffer = Buffer.alloc(44 + dataLength)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataLength, 4)
  buffer.write('WAVEfmt ', 8)
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataLength, 40)
  for (let index = 0; index < sampleCount; index += 1) {
    const envelope = Math.min(1, index / 1000, (sampleCount - index) / 1000)
    const sample = Math.sin((index / sampleRate) * Math.PI * 2 * 440) * 0.28 * envelope
    buffer.writeInt16LE(Math.round(sample * 32767), 44 + index * 2)
  }
  return buffer
}

const music = makeToneWav()
const musicFileName = 'phase4-qa-tone.wav'
await writeFile(join(musicDir, musicFileName), music)

const trialVisualDir = join(repoRoot, 'resources', 'phase4-trial-assets')
if (danceFloorOnly) {
  const shared = join(userDataDir, 'dance-shared')
  await mkdir(join(shared, 'DanceFloor'), { recursive: true })
  const wav = makeToneWav(12, 22050)
  // Known 120 BPM kick + offbeat treble. Ground truth starts at 500 ms.
  for (let i = 0; i < (wav.length - 44) / 2; i++) {
    const t = i / 22050, phase = t % 0.5, hat = (t + 0.25) % 0.5
    const kick = t >= 0.5 && phase < 0.12 ? Math.sin(2*Math.PI*75*phase)*Math.exp(-phase*40)*0.8 : 0
    const treble = t >= 0.5 && hat < 0.035 ? Math.sin(2*Math.PI*6000*hat)*Math.exp(-hat*100)*0.15 : 0
    wav.writeInt16LE(Math.round((kick+treble)*32767), 44+i*2)
  }
  await writeFile(join(shared, 'DanceFloor', '01-known-beats.wav'), wav)
  const linked = JSON.parse(await readFile(join(homedir(), 'Library/Application Support/magic-mirror/media-folders.json'), 'utf8'))
  const actual = process.env.MIRROR_DANCE_QA_TRACK || join(linked.links.shared, 'DanceFloor.m4a')
  const size = (await lstat(actual)).size
  if (size <= 0 || size > 200000000) throw Error('dance_qa_track_size')
  const prepared = spawnSync(join(repoRoot, 'out/native/media-file-prepare'), [actual, String(size), join(shared, 'DanceFloor.m4a'), '200'], { timeout: 205000, stdio: 'ignore' })
  if (prepared.status !== 0) throw Error('dance_qa_track_prepare')
  await writeFile(join(userDataDir, 'media-folders.json'), JSON.stringify({ version: 1, links: { shared: await realpath(shared) } }))
}
if (operatorLoopOnly) {
  // Seed only the isolated Common library. Loop settings and the return avatar
  // are authored later through the real Console, never prewritten here.
  const sharedDir = join(userDataDir, 'operator-loop-shared')
  await mkdir(sharedDir, { recursive: true })
  await writeFile(join(sharedDir, 'operator-loop-qa-video.webm'),
    await readFile(join(trialVisualDir, 'phase4-finite-embedded-audio.webm')))
  await writeFile(join(sharedDir, 'operator-loop-qa-replacement.webm'),
    await readFile(join(trialVisualDir, 'phase4-loop-silent.webm')))
  // Deliberately unlike the ~3.008 s video: independent wraps are observable.
  await writeFile(join(sharedDir, 'operator-loop-qa-music.wav'), makeToneWav(1.25))
  await mkdir(join(sharedDir, 'MusicLoop'))
  await writeFile(join(sharedDir, 'MusicLoop', '01.wav'), makeToneWav(1.0))
  await writeFile(join(sharedDir, 'MusicLoop', '02.wav'), makeToneWav(1.25))
  await writeFile(join(userDataDir, 'media-folders.json'),
    JSON.stringify({ version: 1, links: { shared: await realpath(sharedDir) } }), { mode: 0o600 })
}
const visualFixtures = [
  { id: 'visual-qa-still', fileName: 'phase4-still.png', name: 'QA still', kind: 'image', mimeType: 'image/png', width: 360, height: 640, orientation: 'portrait', audioTrack: 'absent' },
  { id: 'visual-qa-finite', fileName: 'phase4-finite-silent.webm', name: 'QA finite silent', kind: 'video', mimeType: 'video/webm', width: 360, height: 640, orientation: 'portrait', durationMs: 3000, audioTrack: 'absent' },
  { id: 'visual-qa-loop', fileName: 'phase4-loop-silent.webm', name: 'QA loop silent', kind: 'video', mimeType: 'video/webm', width: 360, height: 640, orientation: 'portrait', durationMs: 2000, audioTrack: 'absent' },
  { id: 'visual-qa-embedded', fileName: 'phase4-finite-embedded-audio.webm', name: 'QA embedded audio', kind: 'video', mimeType: 'video/webm', width: 360, height: 640, orientation: 'portrait', durationMs: 3008, audioTrack: 'present' },
];
{
  // Generated fixture assembly never puts source paths into runtime config.
  for (const fixture of visualFixtures) {
    const bytes = await readFile(join(trialVisualDir, fixture.fileName))
    await writeFile(join(visualDir, fixture.fileName), bytes)
    fixture.byteLength = bytes.byteLength
    fixture.sha256 = createHash('sha256').update(bytes).digest('hex')
    fixture.windowsDecode = 'passed'
  }
}
visualFixtures.push({
  id: 'visual-qa-missing', fileName: 'phase4-intentionally-missing.webm', name: 'QA missing video',
  kind: 'video', mimeType: 'video/webm', width: 360, height: 640, orientation: 'portrait',
  durationMs: 1000, audioTrack: 'absent', byteLength: 100, sha256: '0'.repeat(64), windowsDecode: 'passed',
})

const config = JSON.parse(await readFile(join(repoRoot, 'resources', 'config', 'default.json'), 'utf8'))
if (process.platform === 'darwin' && process.arch === 'arm64') {
  const packageId = 'sherpa-magic-mirror-mac-v1'
  const manifest = JSON.parse(await readFile(join(repoRoot, 'resources/wake-models', packageId, 'manifest.json'), 'utf8'))
  config.wake = { packageId, modelVersion: manifest.modelVersion, phrase: manifest.phrase }
}
config.configVersion = 41
// Renderer capture takes longer than the developer-mode product idle timeout.
// Keep this isolated QA session alive until the live dialogue assertions run.
config.idleSeconds = 300
config.visualAssets = visualFixtures
config.musicAssets = [{
  id: 'music-qa-tone',
  name: 'Phase 4 QA tone',
  fileName: musicFileName,
  mimeType: 'audio/wav',
  byteLength: music.byteLength,
  sha256: createHash('sha256').update(music).digest('hex'),
}]
config.sceneActions = [
  { id: 'dialogue-opening', name: 'Opening dialogue', enabled: true, kind: 'avatar_dialogue', text: 'The mirror awakens now.' },
  { id: 'dialogue-ending', name: 'Ending dialogue', enabled: true, kind: 'avatar_dialogue', text: 'The scene is complete.' },
  { id: 'motion-opening', name: 'Opening motion', enabled: true, kind: 'avatar_motion', motionGroup: 'Waking' },
  { id: 'motion-ending', name: 'Ending motion', enabled: true, kind: 'avatar_motion', motionGroup: 'Scene' },
  { id: 'expression-one', name: 'Expression one', enabled: true, kind: 'avatar_expression', expression: 'exp_01' },
  { id: 'music-play', name: 'Play QA tone', enabled: true, kind: 'music', command: 'play', assetId: 'music-qa-tone', gain: 0.65, loop: true },
  { id: 'music-fade', name: 'Fade QA tone', enabled: true, kind: 'music', command: 'fade', targetGain: 0.2, durationMs: 150 },
  { id: 'music-stop', name: 'Stop QA tone', enabled: true, kind: 'music', command: 'stop', fadeDurationMs: 150 },
  { id: 'light-on', name: 'Light on', enabled: true, kind: 'lighting', command: 'on', presetId: 'qa-blue' },
  { id: 'light-off', name: 'Light off', enabled: true, kind: 'lighting', command: 'off', presetId: 'qa-blue' },
  { id: 'fog-on', name: 'Fog on', enabled: true, kind: 'fog', command: 'on', presetId: 'qa-soft' },
  { id: 'fog-value', name: 'Fog value', enabled: true, kind: 'fog', command: 'value', presetId: 'qa-soft', value: 0.4 },
  { id: 'fog-off', name: 'Fog off', enabled: true, kind: 'fog', command: 'off', presetId: 'qa-soft' },
  { id: 'visual-still', name: 'Show QA still', enabled: true, kind: 'visual', assetId: 'visual-qa-still', fit: 'contain', playback: 'still', audio: 'muted', gain: 0 },
  { id: 'visual-finite', name: 'Play QA finite', enabled: true, kind: 'visual', assetId: 'visual-qa-finite', fit: 'cover', playback: 'once', audio: 'muted', gain: 0 },
  { id: 'visual-loop', name: 'Loop QA silent', enabled: true, kind: 'visual', assetId: 'visual-qa-loop', fit: 'cover', playback: 'loop', audio: 'muted', gain: 0 },
  { id: 'visual-embedded', name: 'Play QA embedded audio', enabled: true, kind: 'visual', assetId: 'visual-qa-embedded', fit: 'contain', playback: 'once', audio: 'embedded', gain: 0.5 },
  { id: 'visual-missing', name: 'Play missing QA video', enabled: true, kind: 'visual', assetId: 'visual-qa-missing', fit: 'contain', playback: 'once', audio: 'muted', gain: 0 },
]
config.scenes = [
  {
    id: 'scene-avatar-music', name: 'Avatar and music', enabled: true,
    stages: [
      { id: 'avatar-open', name: 'Open', endCondition: { kind: 'duration', durationMs: 700 }, actionIds: ['dialogue-opening', 'motion-opening', 'music-play', 'light-on'] },
      { id: 'avatar-effect', name: 'Effect', endCondition: { kind: 'duration', durationMs: 700 }, actionIds: ['expression-one', 'fog-on', 'fog-value'] },
      { id: 'avatar-release', name: 'Release', endCondition: { kind: 'duration', durationMs: 300 }, actionIds: ['music-fade', 'fog-off', 'light-off'] },
      { id: 'avatar-ending', name: 'Ending', endCondition: { kind: 'duration', durationMs: 700 }, actionIds: ['dialogue-ending', 'motion-ending', 'music-stop'] },
    ],
  },
  {
    id: 'scene-fog-light', name: 'Fog and light', enabled: true,
    stages: [
      { id: 'fog-start', name: 'Start', endCondition: { kind: 'duration', durationMs: 250 }, actionIds: ['fog-on', 'light-on'] },
      { id: 'fog-level', name: 'Level', endCondition: { kind: 'duration', durationMs: 250 }, actionIds: ['fog-value'] },
      { id: 'fog-stop', name: 'Stop', endCondition: { kind: 'duration', durationMs: 250 }, actionIds: ['fog-off', 'light-off'] },
    ],
  },
  {
    id: 'scene-ending', name: 'Ending', enabled: true,
    stages: [
      { id: 'ending-motion', name: 'Motion', endCondition: { kind: 'duration', durationMs: 350 }, actionIds: ['motion-ending'] },
      { id: 'ending-dialogue', name: 'Dialogue', endCondition: { kind: 'duration', durationMs: 350 }, actionIds: ['dialogue-ending'] },
    ],
  },
  {
    id: 'scene-visual-still', name: 'Still visual', enabled: true,
    stages: [{ id: 'visual-still-stage', name: 'Still', endCondition: { kind: 'duration', durationMs: 1000 }, actionIds: ['visual-still'] }],
  },
  {
    id: 'scene-visual-finite', name: 'Finite visual', enabled: true,
    stages: [{ id: 'visual-finite-stage', name: 'Finite', endCondition: { kind: 'video_complete', visualActionId: 'visual-finite' }, actionIds: ['visual-finite'] }],
  },
  {
    id: 'scene-visual-loop', name: 'Loop visual', enabled: true,
    stages: [{ id: 'visual-loop-stage', name: 'Loop', endCondition: { kind: 'until_stopped', maxRuntimeMs: 15_000 }, actionIds: ['visual-loop', 'music-play'] }],
  },
  {
    id: 'scene-visual-embedded', name: 'Embedded audio visual', enabled: true,
    stages: [{ id: 'visual-embedded-stage', name: 'Embedded', endCondition: { kind: 'video_complete', visualActionId: 'visual-embedded' }, actionIds: ['visual-embedded'] }],
  },
  {
    id: 'scene-visual-missing', name: 'Missing visual fallback', enabled: true,
    stages: [{ id: 'visual-missing-stage', name: 'Missing', endCondition: { kind: 'video_complete', visualActionId: 'visual-missing' }, actionIds: ['visual-missing'] }],
  },
]
config.spells = [
  { id: 'spell-avatar-music', name: 'Avatar music spell', phrase: 'Mirror begin the ceremony', sceneId: 'scene-avatar-music', enabled: true, cooldownMs: 1000 },
  { id: 'spell-fog-light', name: 'Fog light spell', phrase: 'Mirror call the mist', sceneId: 'scene-fog-light', enabled: true, cooldownMs: 1000 },
  { id: 'spell-ending', name: 'Ending spell', phrase: 'Mirror end the ceremony', sceneId: 'scene-ending', enabled: true, cooldownMs: 1000 },
  { id: 'spell-visual-still', name: 'Still visual spell', phrase: 'Mirror show the portrait', sceneId: 'scene-visual-still', enabled: true, cooldownMs: 0 },
  { id: 'spell-visual-finite', name: 'Finite visual spell', phrase: 'Mirror play the finite vision', sceneId: 'scene-visual-finite', enabled: true, cooldownMs: 0 },
  { id: 'spell-visual-loop', name: 'Loop visual spell', phrase: 'Mirror hold the vision', sceneId: 'scene-visual-loop', enabled: true, cooldownMs: 0 },
  { id: 'spell-visual-embedded', name: 'Embedded visual spell', phrase: 'Mirror play the sounding vision', sceneId: 'scene-visual-embedded', enabled: true, cooldownMs: 0 },
  { id: 'spell-visual-missing', name: 'Missing visual spell', phrase: 'Mirror play the missing vision', sceneId: 'scene-visual-missing', enabled: true, cooldownMs: 0 },
]
config.adapters = { lighting: 'mock', fog: 'mock', music: 'mock' }
// Greeting has its own lifecycle suite; scene speech must not race it here.
if (live && !lifecycleLive) config.presentation = { mode: 'always_visible', backgroundId: '',
  ambienceId: '', ambienceGain: 0.25, entranceMs: 800, exitMs: 900,
  wakeGreeting: '', sleepFarewell: '如你所願，再會' }
if (lifecycleLive) config.presentation = { mode: 'emerge', backgroundId: 'visual-qa-loop',
  ambienceId: 'music-qa-tone', ambienceGain: 0.25, entranceMs: 800, exitMs: 900,
  wakeGreeting: '我在，請說。', sleepFarewell: '如你所願，再會' }
if (lifecycleLive) {
  // Two public synthetic characters, no visitor profiles or private context.
  config.visualAssets = config.visualAssets.filter(a => a.id !== 'visual-qa-missing')
  config.sceneActions = config.sceneActions.filter(a => a.id !== 'visual-missing')
  config.scenes = config.scenes.filter(s => s.id !== 'scene-visual-missing')
  config.spells = config.spells.filter(s => s.id !== 'spell-visual-missing')
  config.avatarCatalog = { activeAvatarId: 'qa-host', locks: [], models: [], avatars: [
    { id: 'qa-host', name: 'QA Host', personality: 'QA warm host. Be welcoming and brief.', speakingStyle: 'Warm Traditional Chinese.', voice: 'coral', idleSeconds: 300, modelId: 'builtin-ren', presentation: { ...config.presentation }, scenes: config.scenes, spells: config.spells },
    { id: 'qa-guide', name: 'QA Raven', personality: '省話 帶點神祕感 睿智', speakingStyle: 'Speak slowly and solemnly, with clear consonants.', sleepPhrase: '恭送渡鴉大人', voice: 'cedar', idleSeconds: 300, modelId: 'builtin-ren', presentation: { ...config.presentation, wakeGreeting: '來者何人？所問何事？', sleepFarewell: '如你所願，再會' }, scenes: [], spells: [] },
  ] }
}
if (spellsLive) {
  config.avatarCatalog.avatars[0].personality = 'QA proud rain spirit. Speak playfully and stay in character.'
  config.avatarCatalog.avatars[0].spells.push({ id: 'spell-short-rain', name: 'Rain', phrase: '施放咒語，下雨',
    sceneId: 'scene-visual-finite', enabled: true, cooldownMs: 0 })
}
if (consoleOnly) {
  config.visualAssets = []
  config.sceneActions = []
  config.scenes = []
  config.spells = []
}
if (memoryOnly) {
  config.avatarCatalog = { activeAvatarId: 'qa-memory-avatar', locks: [], models: [], avatars: [
    { id: 'qa-memory-avatar', name: 'QA Memory Companion', personality: 'A friendly, concise conversational companion.',
      speakingStyle: 'Natural, short replies in the visitor language.', voice: config.voice, idleSeconds: 300,
      modelId: 'builtin-ren', presentation: { mode: 'always_visible', backgroundId: '', ambienceId: '', ambienceGain: 0.25,
        entranceMs: 800, exitMs: 900, wakeGreeting: 'Hello.', sleepFarewell: 'Goodbye.' }, scenes: [], spells: [] },
  ] }
  if (memoryConversation) config.avatarCatalog.avatars[0].personality = MEMORY_CONVERSATION_FIXTURE.avatarPersona
}
if (ritualOnly) {
  const legacyPresentation = { mode: 'always_visible', backgroundId: '', ambienceId: '',
    ambienceGain: 0.25, activeAmbienceGain: 0, entranceMs: 1800, exitMs: 1800,
    wakeGreeting: '', sleepFarewell: 'Rest now.' }
  config.presentation = legacyPresentation
  config.avatarCatalog = { activeAvatarId: 'qa-ritual', locks: [], models: [], avatars: [
    ['qa-ritual', 'always_visible'], ['qa-legacy-visible', 'always_visible'], ['qa-legacy-emerge', 'emerge'],
  ].map(([id, mode]) => ({ id, name: id, personality: 'Synthetic local QA fixture.',
    speakingStyle: '', voice: config.voice, idleSeconds: 300, modelId: 'builtin-ren',
    presentation: { ...legacyPresentation, mode }, scenes: [], spells: [] })) }
}

if (mediaSkillOnly) {
  config.visualAssets = visualFixtures.filter(a => a.id !== 'visual-qa-missing')
  config.presentation = { mode: 'always_visible', backgroundId: '', ambienceId: '', ambienceGain: 0.25,
    entranceMs: 0, exitMs: 0, wakeGreeting: '', sleepFarewell: 'Rest now.' }
}

if (danceFloorOnly) {
  const id = 'model-290002c3-7e18-466c-b547-d98a67e054eb'
  const destination = join(userDataDir, 'assets/avatars', id)
  await cp(join(homedir(), 'Library/Application Support/magic-mirror/assets/avatars', id), destination, { recursive: true })
  const files = (await readdir(destination, { recursive: true })).filter(name => /\.(json|moc3|png)$/.test(name) && name !== 'avatar-label.json')
  config.avatarCatalog = { activeAvatarId: 'qa-dj', locks: [], models: [{ id, name: 'Raven QA', manifestFileName: 'raven-lord.model3.json', files }], avatars: [
    { id: 'qa-dj', name: 'Raven', personality: 'A proud, dry-witted raven guardian hosting a heavy metal dance floor.', speakingStyle: 'Brief Traditional Chinese.', voice: config.voice, idleSeconds: 300, modelId: id,
      presentation: { mode: 'always_visible', backgroundId: '', ambienceId: '', ambienceGain: 0, entranceMs: 200, exitMs: 200, wakeGreeting: '', sleepFarewell: '再會。' }, scenes: [], spells: [] },
  ] }
}
for (const slot of ['active', 'draft', 'previous']) {
  await writeFile(join(configDir, `${slot}.json`), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
}

const electronExecutable = process.platform === 'win32' ? ['electron.exe']
  : process.platform === 'darwin' ? ['Electron.app', 'Contents', 'MacOS', 'Electron'] : ['electron']
const electron = join(repoRoot, 'node_modules', 'electron', 'dist', ...electronExecutable)
const environment = {
  ...process.env,
  MIRROR_PHASE4_QA: '1',
  MIRROR_SPELL_QA: spellsLive ? '1' : '0',
  MIRROR_VIDEO_FADE_QA: videoFades ? '1' : '0',
  MIRROR_PROFILE_QA: profileOnly ? '1' : '0',
  MIRROR_AUDIO_VOLUME_QA: audioOnly ? '1' : '0',
  MIRROR_ACTIVE_BGM_QA: activeBgmOnly ? '1' : '0',
  MIRROR_REFLECTIVE_RITUAL_QA: ritualOnly ? '1' : '0',
  MIRROR_OPERATOR_MUSIC_QA: operatorMusic ? '1' : '0',
  MIRROR_OPERATOR_LOOP_QA: operatorLoopOnly ? '1' : '0',
  MIRROR_DANCE_FLOOR_QA: danceFloorOnly ? '1' : '0',
  MIRROR_MEDIA_SKILL_QA: mediaSkillOnly ? '1' : '0',
  MIRROR_MEDIA_SKILL_QA_FUNCTIONAL: mediaSkillFunctional ? '1' : '0',
  MIRROR_MEMORY_QA: memoryOnly ? '1' : '0',
  MIRROR_MEMORY_LIVE_QA: memoryLive ? '1' : '0',
  MIRROR_MEMORY_CONVERSATION_QA: memoryConversation ? '1' : '0',
  MIRROR_FIELD_HELP_QA: fieldHelpOnly ? '1' : '0',
  MIRROR_STUDIO_JOURNEY_QA: studioJourneyOnly ? '1' : '0',
  MIRROR_PHASE4_QA_MANUAL: manual ? '1' : '0',
  MIRROR_PHASE4_QA_MUSIC_ONLY: musicOnly ? '1' : '0',
  MIRROR_PHASE4_QA_LIVE: live || memoryLive || memoryConversation ? '1' : '0',
  MIRROR_PHASE4_QA_LIFECYCLE_LIVE: lifecycleLive ? '1' : '0',
  MIRROR_PHASE4_QA_CONSOLE: consoleOnly ? '1' : '0',
  MIRROR_PHASE4_QA_EDITOR: editorOnly ? '1' : '0',
  MIRROR_PHASE4_QA_CUBISM: cubismOnly ? '1' : '0',
  MIRROR_PHASE4_QA_OUTPUT_DIR: outputDir,
  MIRROR_PHASE0_USER_DATA_ROOT: root,
  MIRROR_USER_DATA_DIR: userDataDir,
  MIRROR_SMOKE_MS: manual ? '1800000' : cubismOnly || memoryLive || memoryConversation ? '300000' : operatorLoopOnly || danceFloorOnly ? '240000' : '120000',
  MIRROR_DEVELOPER_MODE: audioOnly || activeBgmOnly ? 'enabled' : 'disabled',
  MIRROR_BUILD_COMMIT: 'phase4-qa',
  ...(operatorLoopDisplay ? { MIRROR_DISPLAY: operatorLoopDisplay } : {}),
}
delete environment.MIRROR_PHASE0_DEMO
delete environment.MIRROR_PHASE1_LIVE_SMOKE

const qaVolumeHelper = join(root, 'qa-output-volume'), qaVolumeSnapshot = join(root, 'output-volumes.json')
let volumeRestored = false
const restoreDanceQaVolume = () => {
  if (!danceFloorOnly || volumeRestored) return true
  volumeRestored = true
  const result = spawnSync(qaVolumeHelper, ['restore', qaVolumeSnapshot], { timeout: 5000, stdio: 'inherit' })
  const reset = spawnSync(join(homedir(), 'Library/Application Support/MagicMirror/ops/stop-state'), ['--reset-output'], { timeout: 5000, stdio: 'inherit' })
  return result.status === 0 && reset.status === 0
}
if (danceFloorOnly) {
  if (spawnSync('xcrun', ['swiftc', '-O', join(repoRoot, 'deploy/macos/qa-output-volume.swift'), '-o', qaVolumeHelper], { stdio: 'inherit' }).status !== 0) throw Error('dance_qa_volume_build')
  process.once('exit', restoreDanceQaVolume)
  if (spawnSync(qaVolumeHelper, ['quiet', qaVolumeSnapshot], { timeout: 5000, stdio: 'inherit' }).status !== 0) throw Error('dance_qa_volume_quiet')
}
const child = spawn(electron, [repoRoot], {
  cwd: repoRoot,
  env: environment,
  windowsHide: false,
  stdio: ['ignore', 'pipe', 'pipe'],
})
child.stdout.pipe(process.stdout)
child.stderr.pipe(process.stderr)
let resultCount = 0
let reportedPassed = false
let pendingOutput = ''
child.stdout.on('data', chunk => {
  pendingOutput += chunk.toString()
  const lines = pendingOutput.split(/\r?\n/)
  pendingOutput = (lines.pop() ?? '').slice(-4096)
  for (const line of lines) {
    const result = /^PHASE4_QA_RESULT status=([a-z_]+)(?: |$)/.exec(line)
    if (result) { resultCount += 1; reportedPassed = result[1] === 'passed' }
  }
})

let timedOut = false
let cancelled = false
const cancel = () => { cancelled = true; child.kill('SIGTERM') }
process.on('SIGINT', cancel); process.on('SIGTERM', cancel)
const childExitCode = await new Promise((resolveExit, reject) => {
  const timer = setTimeout(() => {
    timedOut = true
    if (process.platform === 'win32' && child.pid !== undefined) {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 5000, stdio: 'ignore' })
    }
    child.kill()
  }, manual ? 1_810_000 : memoryLive || memoryConversation ? 310_000 : cubismOnly ? 310_000 : operatorLoopOnly || danceFloorOnly ? 250_000 : mediaSkillOnly ? 190_000 : 130_000)
  child.once('error', (error) => {
    clearTimeout(timer)
    reject(error)
  })
  child.once('close', (code) => {
    clearTimeout(timer)
    resolveExit(code ?? 2)
  })
})
process.off('SIGINT', cancel); process.off('SIGTERM', cancel)
const volumeOkay = restoreDanceQaVolume()
const exitCode = !volumeOkay || cancelled || timedOut || !manual && childExitCode === 0 && (resultCount !== 1 || !reportedPassed) ? 2 : childExitCode
await finishQaArtifact(repoRoot, stamp, exitCode)

process.stdout.write(`${JSON.stringify({ marker: 'PHASE4_QA_ARTIFACTS', root, outputDir, exit: exitCode, timedOut, resultCount })}\n`)
process.exitCode = exitCode
