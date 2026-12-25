import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        // `node:sqlite` ships with Electron's Node runtime (Task 5 uses it). Rollup
        // cannot resolve it, so it must stay external or the main build breaks.
        external: ['node:sqlite'],
        input: {
          index: resolve(__dirname, 'src/main/index.ts'),
          'youtube-qa': resolve(__dirname, 'src/main/youtube-qa.ts'),
          'media-intent-qa': resolve(__dirname, 'src/main/media-intent-qa.ts'),
          'memory-storage-worker': resolve(__dirname, 'src/main/memory/storage-worker.ts'),
          'wake-worker': resolve(__dirname, 'src/main/wake/worker.ts'),
          'wake-evaluator': resolve(__dirname, 'src/main/wake/evaluate-cli.ts'),
        }
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        // Preloads stay CommonJS (package.json has no "type": "module") because
        // sandboxed preloads cannot be ES modules.
        input: {
          mirror: resolve(__dirname, 'src/preload/mirror.ts'),
          console: resolve(__dirname, 'src/preload/console.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    publicDir: resolve(__dirname, 'resources/generated'),
    plugins: [react()],
    // Avoid a cold-start reload during the renderer readiness handshake.
    optimizeDeps: { include: ['@openai/agents'] },
    build: {
      minify: 'esbuild',
      rollupOptions: {
        input: {
          mirror: resolve(__dirname, 'src/renderer/mirror/index.html'),
          console: resolve(__dirname, 'src/renderer/console/index.html')
        }
      }
    }
  }
})
