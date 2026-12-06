# Robustness audit and fixes — 2026-12-06

Owner, 12-06: "do a code audit for whole magic mirror based on robustness and efficiency",
then "Yes now proceed, ensure you do thorough test". Whole-project read-only audit (five
auditors by area, plus the audio route), then the eleven findings below fixed, plus one fault
the work itself exposed. Metadata only.

## Fixed

| # | Fault | Change |
| --- | --- | --- |
| 1 | Replacing the memory session's transport reported a false active disconnect. | `realtime-session-adapter.ts`: a `disconnected` status counts only after ready and not for a transport the adapter closed itself. |
| 2 | Preferred wake microphone missing at conversation end: wake failed for good (audio Maintenance). | `wake/capture.ts`: the error carries `WAKE_SELECTION_UNAVAILABLE`; the supervisor's existing retry re-acquires when the Jabra returns (state `degraded`, not `failed`). |
| 3 | One failed config refresh left conversations disabled until restart. | `console-config.ts`, `boot.ts`: refreshes are serialized; a stale resolution is retried at the next guarded call and at the next session start (`config_refresh_recovered`, `config_refresh_retried`). |
| 4 | Spell refused as `duplicate_turn` after the mirror view remounted. | `scene-transcript-controller.ts`: fallback turn ids are random, not a counter that restarts. |
| 5 | STOP, a mode key, STOP within 3 s: the second STOP was dropped as a repeat, app kept running. | `scripts/raven-button.mjs`: only a direct repeat of the last *successful* key is a repeat. |
| 6 | WebGL context recovery worked once per mount. | `avatar/context-recovery.ts`, `AvatarCanvas.tsx`: one recovery per 10 minutes. |
| 7 | A render error left the mirror on its static fault screen until someone restarted the app. | `mirror/main.tsx`, `preload/mirror.ts`, `index.ts`: the boundary reports to Main, which replaces the renderer under the existing policy (once per run; a second failure exits 1 and the LaunchAgent restarts). |
| 8 | `owner-check.sh` and `music-device/install.sh` ran `system_profiler` (HDMI re-plug bursts on this Mac, 11-14). | Replaced by `displayctl list`, `audiodev` and a CoreAudio name lister. |
| 9 | The LAN watch's Wi-Fi re-join could leave Wi-Fi off. | `net-watch.swift`: power read back after turning on (three tries, `heal=wifi_power_on_failed`); a later run with no LAN and the healed port off turns it on (`restore=wifi_power`). |
| 10 | A STOP could wait behind failing mode keys until it expired. | `raven-button.mjs`: a queued STOP ends every mode key's wait and drops keys still waiting before it (`superseded_by_stop`). |
| 11 | `null` in `airplay-speakers.json` threw in the speaker poll. | `airfoil-route.ts`: only an object is accepted; atomic save. |
| 12 | Found during the work: another process creating "Magic Mirror Speakers" removed the live app's device; the app never noticed (below). | `music-loop.swift`: the helper checks each second that its device still exists and rebuilds it (`music_output_shared_lost`, then `shared_ready`). `sqlite-phase-tests.test.ts`: Main's speaker helpers are mocked. |

## Agent error, disclosed

`tests/unit/sqlite-phase-tests.test.ts` loads real Main, which started the real
`music-loop --shared-output` helper and the Airfoil route. Focused test runs beside the playing
app (10:34:01, 10:34:27, 10:35:17 twice, 10:37:18) each replaced and then removed the app's
"Magic Mirror Speakers" device (`coreaudiod` log); the default output fell back to the Jabra
from 10:34 until the approved STOP at 10:43. MUSIC LOOP uses its own route and kept playing on
four speakers (Airfoil read at 10:42); a video loop or online song in that window would have
played on the Jabra alone. None ran. Any earlier run of that file beside the app would have
done the same, unseen. Fix 12 closes both sides.

## Checks (app stopped 10:43–11:51, sound at 1%)

- `npm test` (with Electron smoke): 3155 passed, 11 skipped, 0 failed, twice (first build and final tree). Typecheck and build clean.
- Electron QA, final build unless noted. Provider dialogue is probabilistic: rates, not verdicts.

| Run | Result |
| --- | --- |
| `review_ui` | pass. `review_active_renderer_recovery` now goes through the mirror's own failure report: `renderer_boundary_failed`, `RENDERER_GONE`, `WINDOW_RECREATED attempt=1` in 17 ms, wake works after. |
| Phase 4 default, `--spells-live`, `--memory`, `--memory-live`, `--profiles`, `--ritual`, `--active-bgm`, `--operator-loop` | pass (the first `--operator-loop` did not start: my volume helper failed once). |
| `--console` | 1 of 2. Fail: `phase4_qa_preview_playback_stalled` (7 of 43 frames dropped, 4 s after the previous run closed). |
| `--lifecycle-live` | 1 of 3. Fail: `phase4_qa_sleep_dialogue_mismatch`, the model adds a line before the farewell. Previous commit, same day: 2 of 4, same reason. Not a regression. |
| `--media-skill` | failed twice at `media_music_loop_dormant_and_console_stop`, and the same on the previous commit: the step judged the avatar during the Dormant fade that music loops have had since 11-07 (`cdf22ab`). Step now waits for the fade; pass. |
| `--memory-conversation` | 1 of 3. Fail 1: the confirmation question failed its delivery check (`memory_dialogue_failed`); the session was replaced cleanly (`rolled_over`, no disconnect: fix 1 seen live) but the question was not asked again in that visit. Fail 2: the reply recalled one of two stored items. Not compared with the previous commit. |
| Raven, real API: `two_visit_memory`, `identity_denial`, `media_stop`, `local_media`, `spell_control`, `sleep_spells` | pass. |
| Raven `additional_capabilities` | 1 of 2; `avatar_webgl_context_recovery` passed both times. Fail: the model did not open the camera consent step. |

- Real key scripts on the production app (`button.log`):
  - Playing; STOP, MUSIC LOOP, STOP 0.3 s apart: `stopped`, `superseded_by_stop`, `debounced`; app stopped.
  - Stopped; STOP, MUSIC LOOP, STOP 1.8 s later (the audit's failing order): `already_off`,
    `music_cancelled` (`operator_command_cancelled`), `stopped`; app stopped.
  - MUSIC LOOP, STOP 6 s later, STOP 1 s later: `music_preparing`, `stopped`, `debounced`.
- Production start with `null` in `airplay-speakers.json`: four speakers, settled in 1.1 s, file rewritten.
- Second `music-loop --shared-output` beside the playing app for 0.6 s: default output fell to the
  Jabra; `music_output_shared_lost` and `shared_ready` twice within 1.1 s; the default output was
  back on "Magic Mirror Speakers" and stayed (11 s watched); Airfoil kept four speakers.
- Five quick STOP→START cycles (1–12 s apart, MUSIC LOOP 3, VIDEO LOOP 2): each
  `airfoil_ready speakers=4 airplay=2`, settled in 1.11–1.12 s (one 2.15 s), no late join.
- LAN watch installed with `--heal` (owner-approved sudo): daemon ran, exit 0, Wi-Fi on.
  `net-watch --once` with an old state file decodes and clears `healedDevice` when the LAN is up.

Not exercised live: fix 2 (needs the Jabra unplugged at a conversation's end), fix 3 (no way to
fail a config refresh on demand), the second WebGL recovery after 10 minutes, the LAN watch's
re-join and power restore (needs the Wi-Fi fault). Unit tests cover them.

## Risk kept

Fix 7 uses the one renderer replacement an app run has. A render error that repeats at once
ends in exit 1 and a LaunchAgent restart, and if it repeats on every start the mirror restarts
in a loop instead of showing the fault screen.

## Left open

The audit's unfixed findings are in [TODO](../../TODO.md) ("Audit 12-06").

Production restored 11:51 by the real MUSIC LOOP key and folder 1: 84 songs, four speakers
(`airfoil_ready speakers=4 airplay=2`), Jabra 80%, A1 65%, Edifiers at 0.5, default output
"Magic Mirror Speakers".
