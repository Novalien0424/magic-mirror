# Magic Mirror runtime review, 26 December 2026

The [regression harness](../../.agents/skills/mm-ui-qa/references/runtime-review.md) runs with
`npm run test:review`. Its 17 suites passed all 530 cases. Both TypeScript targets passed.

## Findings and checks

| ID | Change | Regression evidence |
| --- | --- | --- |
| 01 | Retire a timed-out wake worker and wait for its exit before opening the input again | Late acknowledgement ignored, new PCM verified |
| 02 | Report native stop exceptions and keep ownership uncertain until exit | A throwing stop never acknowledges release |
| 03 | Release browser sender clones along with the source microphone | Device change, late acquisition and shutdown tests |
| 04 | Capture music startup revision before waiting for release | STOP during startup prevents playback |
| 05 | Bind staged import requests and UI results to person and avatar | Wrong-scope read, cancel and cancelled picker see no persona |
| 06 | Reactivate explicitly saved superseded facts | Hybrid recall finds the corrected entry |
| 07 | Exclude quoted titles from playback intent | Mandarin verbs in multilingual titles, quoted and explicit requests |
| 08 | Validate the inherited Studio wake phrase after package changes | Publication rejected if validation changes after a successful draft test |
| 09 | Expire Live requests without creation or completion after eight seconds per stage | Subsequent requests proceed, stale replies rejected |
| 10 | Bound Studio status requests at two seconds and discard obsolete poll results | A stalled read allows a new poll and a slower picture test completes |
| 11 | Traverse one code point at a time and reuse command and media keys within a turn | Whole-command tests and timing comparison below |
| 12 | Cache dependency validity and depth per database operation | A shared 24-node graph makes 24 dependency reads |
| 13 | Batch metadata reads four at a time and start ordered local preparation early | A slow later availability probe does not block the first local track |
| 14 | Reduce full HD preview to 960 × 540 before JPEG and Vision, preserving source pixel labels | Native sizing checks for both orientations and smaller input. Full still request remains distinct |
| 15 | Incrementally read startup markers and rotate large logs before fresh bootstrap | Partial writes, unchanged polls, process changes, replacement and truncation |
| Preview access | Recheck the exact developer command in Main, bind to the active Magic session and sender, invalidate pending frames on exit | Unauthorized sender, invalid command, stale generation, exit and re-entry, and independent photo permit checks |

The developer command still originates in the tracked Mirror renderer. Main verifies its
value and ownership, and cannot attest to speech independently of that renderer.

## Local timings

Node 26.15.1 on the field Mac. Median of seven warmed calls to `spokenCommandKey`
with a repeated ASCII character, comparing `6c1f96c` with the updated implementation.
Outputs matched. This measures key generation alone.

| Characters | Before (ms) | After (ms) |
| ---: | ---: | ---: |
| 1,000 | 1.40 | 0.15 |
| 2,000 | 4.87 | 0.23 |
| 4,000 | 16.46 | 0.49 |
| 8,000 | 66.40 | 1.07 |

## Integrated QA

The first cold-cache `npm test` had 3,308 passes, 11 skipped and one failure.
P0-D2 exited 2 with `offline_loop_black_frame` before its first sample.
The harness now waits for the first visible offscreen paint within the existing
startup deadline. Every scheduled sample still rejects black frames. The focused
rerun passed all eight phase-zero checks.

The second cold-cache run, `MIRROR_WAKE_NATIVE_REPLAY=1 npm test`, passed 3,310
tests across 241 files. The native detector recognized the synthetic wake
fixture and rejected silence and an unrelated tone. Ten opt-in live image,
export and settings-maintenance tests were skipped. The updated build passed
`node scripts/qa-build.mjs --verify`. The installed LaunchAgent and field plist
have identical parsed values.

After the Electron harness changes, the same full command on `6c1ed2b`
passed 3,311 tests in 241 files with ten opt-in skips. The added runner
check rejects a combined music and operator mode. Both typechecks, the
post-smoke rebuild and its input/output fingerprint passed. macOS verified
the signatures of camera-tracker, dance-analysis, media-file-prepare and
music-loop. Electron remained stopped and the LaunchAgent unloaded at handoff.

### Electron runs

The first profile run exited 2 in `profile_visual_matrix` after the 1024 px
screenshots, at the wait for a keyboard focus outline. Evidence remains in
`.artifacts/phase4-qa/2026-12-26T14-11-36-495Z`. The control layout and publish
scope were visible. The invalid-save capture showed the footer but omitted
the actual field error.

The profile harness now focuses its own window and checks document focus before
sending Tab. The 1024 px and 1440 px layouts, actual field error, focus ring,
wake configuration and publication scope were inspected. The Console check
waits two animation frames after scene removal. The synthetic video also serves
as the configured background, so its color bars remain behind the returning avatar.

All run IDs below are local directories under `.artifacts/phase4-qa/`, with
`build.json`, `evidence.json` and the original captures. The command is
`node scripts/run-phase4-qa.mjs` with the indicated flag. Counts cover executed
checks only.

| Mode | Run ID | Exit | Evidence |
| --- | --- | ---: | --- |
| `--profiles` | 2026-12-26T14-16-33-687Z | 0 | 42 checks, 39 captures |
| `--studio-journey` | 2026-12-26T14-12-27-804Z | 0 | 24 checks, 19 captures. Mode changes, inline validation and narrow layout visible |
| `--memory` | 2026-12-26T14-12-56-408Z | 0 | 10 checks. Empty person field and private scope notice visible |
| `--console` | 2026-12-26T14-13-01-880Z and 2026-12-26T14-17-12-568Z | 0 | 38 checks and 31 captures each. Finite playback and avatar return visible |
| Default | 2026-12-26T14-13-41-928Z | 0 | Seven motions, five expressions, three scenes, five visual cases and active audio analyser. Portrait output on 1080 × 1920, built-in Ren |
| `--media-skill-functional` | 2026-12-26T14-14-57-063Z | 0 | 23 checks, three visual cases, 15 captures, active audio analyser. Synthetic still and video visible, no skipped captures |
| `--operator-loop` | 2026-12-26T14-16-20-062Z | 2 | `phase4_qa_operator_loop_remote_console_not_beside_avatar`. Correct main display, visible, focus false |
| `--operator-loop` | 2026-12-26T14-18-10-823Z | 2 | `phase4_qa_operator_remote_console_beside_avatar_timeout` after waiting for native focus. Only the first of 29 checks completed |
| `--operator-music` | 2026-12-26T14-19-27-356Z | 2 | `phase4_qa_operator_loop_probe_timeout` while the cold speaker route was pending. Playback acknowledged after the probe exited |
| `--operator-music` | 2026-12-26T14-20-16-279Z | 0 | Five cases, five captures. Cold startup includes the production route budget. Repeated press preserved playback. Empty and oversize states recovered. During a 52-second delay, ready tracks played 24 times and the delayed track joined. Cancellation after 48 seconds had no late restart |

The focused music mode shares the full suite's production mailbox, synthetic
tracks and native helper. It explicitly excludes keyboard focus and video
transitions. The screenshots showed the error and pending download controls.
No music helper remained after shutdown. Recorded capture digests matched the
local files for all seven passing modes.

### Live API checks

Five isolated LaunchAgent runs on `57aa55f` used the published Raven avatar,
real API connections, synthetic inputs and muted hardware playback. The run
IDs identify local evidence under `.artifacts/phase4-qa/`.

| Scenario | Run ID | Live seconds | Result |
| --- | --- | ---: | --- |
| Decline portrait | 2026-12-26T14-36-53-277Z | 41 | Passed. One request for permission and no photo capture. |
| Approve portrait | 2026-12-26T14-37-48-346Z | 78 | Passed. One synthetic capture and a real image edit displayed at 1024 × 1536. |
| Conversation | 2026-12-26T14-39-16-034Z | 50 | Failed. Mandarin, audio and mouth movement passed. The app accepted the language tool call, then output contained Chinese during the English check. |
| Studio silence | 2026-12-26T14-40-26-893Z | 112 | Passed. Name fallback, question timeout and farewell completed without a painting. |
| Conversation retry | 2026-12-26T14-42-33-688Z | 34 | Passed on the same build and criteria, including the English reply. |

All five sessions closed and released their connections after 315 total live
seconds. No unexpected tool calls or protocol errors were reported. The English
switch remains intermittent. The evidence cannot distinguish an incorrect
language selection from an incorrect spoken response.

### Remaining boundaries

- Both full operator runs put the Console on display 4 beside the portrait
  on display 3. The OS reported no keyboard focus. macOS UserNotificationCenter
  held the foreground when checked. Computer Use denied inspection of this
  protected system surface. The contents of the alert and its role in the
  failure are unknown. No system prompt was answered. Repeat `--operator-loop`
  on a clear desktop to cover all 29 cases, including window placement and transitions.
- Physical output controls were quieted to 1% during QA and restored after
  playback. Jabra and A1 read back at their calibrated levels within rounding.
  An Airfoil readback returned `AppleEvent timed out. (-1712)`. Its UI showed
  both Edifiers connected at 49.9%. The runs logged direct audio output,
  `music_output_route_wait_expired` and `music_output_airfoil_unavailable`.
  No AirPlay timing, actual room sound or permanent device health claim follows.
- The camera checks used synthetic data and native sizing logic. Spoken
  activation, camera framing with consenting people, sustained live microphone
  recovery, provider replies after timeouts and actual cloud-library latency
  remain field checks. No settings maintenance or product phase advancement
  was performed.
