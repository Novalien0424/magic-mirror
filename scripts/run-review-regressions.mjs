// Node-only regression set. Fail if a suite is renamed instead of silently dropping coverage.
import { accessSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const suites = [
  'renderer/console/field-help-coverage', 'renderer/mirror/image-skill-layer', 'unit/realtime-session-studio',
  'unit/avatar-prompt', 'unit/realtime-session-adapter', 'unit/realtime-session-start-bridge', 'unit/realtime-tools',
  'unit/boot-runtime', 'unit/realtime-runtime-owner', 'unit/realtime-runtime-dependencies',
  'unit/mirror-projection', 'unit/wake-tuning-ui', 'main/wake/runtime-config', 'main/wake/calibration',
  'unit/live-session-broker', 'unit/live-chat-work', 'unit/live-visual-context', 'unit/live-voice-qa', 'unit/raven-conversation-probe', 'unit/airfoil-route', 'unit/shared-music-output',
  'unit/mirror-tv-control', 'unit/jabra-voice-level', 'unit/speaker-levels', 'unit/audio-devices', 'unit/operator-loop',
  'main/wake/capture', 'main/wake/supervisor', 'main/wake/worker', 'unit/microphone-recovery', 'unit/live-session',
  'unit/live-delegation', 'unit/music-loop', 'unit/memory-ipc',
  'unit/memory-store-relationship', 'unit/spoken-command', 'unit/console-config-models',
  'renderer/console/second-audit-status', 'unit/console-ipc', 'unit/boot-ipc',
  'main/camera/tracker', 'unit/camera-native-freshness', 'unit/image-skill-runtime', 'unit/image-skill-ipc', 'unit/magic-portrait', 'unit/raven-button',
].map(name => `tests/${name}.test.ts`)
for (const path of suites) accessSync(new URL('../' + path, import.meta.url))
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...suites], { cwd: root, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
