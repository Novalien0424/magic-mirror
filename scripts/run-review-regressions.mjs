// Node-only regression set. Fail if a suite is renamed instead of silently dropping coverage.
import { accessSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const suites = [
  'main/wake/supervisor', 'main/wake/worker', 'unit/microphone-recovery', 'unit/live-session',
  'unit/live-delegation', 'unit/realtime-session-studio', 'unit/music-loop', 'unit/memory-ipc',
  'unit/memory-store-relationship', 'unit/spoken-command', 'unit/console-config-models',
  'renderer/console/second-audit-status', 'unit/console-ipc', 'unit/boot-ipc',
  'main/camera/tracker', 'unit/camera-native-freshness', 'unit/raven-button',
].map(name => `tests/${name}.test.ts`)
for (const path of suites) accessSync(new URL('../' + path, import.meta.url))
const result = spawnSync(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...suites], { cwd: root, stdio: 'inherit' })
if (result.error) throw result.error
process.exitCode = result.status ?? 1
