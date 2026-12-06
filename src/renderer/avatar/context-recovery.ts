// The mirror's avatar mount can live for days, so a WebGL context loss (a GPU process
// restart) recovers again once the previous recovery has stayed healthy this long. A
// repeated loss inside the window keeps the visible fallback.
export const WEBGL_CONTEXT_RECOVERY_WINDOW_MS = 10 * 60_000

export function mayRecoverWebglContext(lastRecoveryAt: number | null, now: number): boolean {
  return lastRecoveryAt === null || now - lastRecoveryAt >= WEBGL_CONTEXT_RECOVERY_WINDOW_MS
}
