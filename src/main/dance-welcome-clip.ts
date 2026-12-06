import { createHash } from 'node:crypto'
import { lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseWelcomeClip, WELCOME_CLIP_MAX_BYTES } from '../shared/dance-welcome-clip'

/** Everything that changes how the line sounds before voice effects; a change records a new clip. */
export const welcomeClipKey = (parts: readonly string[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/** One saved clip of Raven's DJ welcome (see shared/dance-welcome-clip). An unreadable or
 * invalid file counts as missing, so the next Dance start records it again. */
export function createDanceWelcomeClips(directory: string) {
  const file = (key: string) => join(directory, `${key}.wav`)
  return {
    async read(key: string): Promise<Uint8Array | undefined> {
      try {
        const info = await lstat(file(key))
        if (!info.isFile() || info.size > WELCOME_CLIP_MAX_BYTES) return undefined
        const bytes = new Uint8Array(await readFile(file(key)))
        return parseWelcomeClip(bytes) ? bytes : undefined
      } catch { return undefined }
    },
    async save(key: string, bytes: unknown): Promise<boolean> {
      if (!/^[a-f0-9]{64}$/.test(key) || !(bytes instanceof Uint8Array) || !parseWelcomeClip(bytes)) return false
      await mkdir(directory, { recursive: true, mode: 0o700 })
      const temporary = `${file(key)}.tmp`
      await writeFile(temporary, bytes, { mode: 0o600 }); await rename(temporary, file(key))
      // Only the current line, voice and persona are kept.
      for (const name of await readdir(directory)) if (name !== `${key}.wav`) await rm(join(directory, name), { force: true }).catch(() => undefined)
      return true
    },
  }
}
