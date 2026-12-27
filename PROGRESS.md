# Magic Mirror — current handoff, 2026-12-27

## Current delivery

The deployed runtime is `a055cec`. See the [conversation checks](docs/testing/live-turns-2026-12-27.md)
for Live turn taking and visual recall.
The direct photo and camera paths and Studio shutdown fix are in `832f602`.
The earlier voice-level fix is in `9668a7d` and the wish flow is in `732ead2`.
The canonical Mac checkout is `/Users/novalien0424/magic-mirror` on
`field/macmini-deploy`. See the [field checks](docs/testing/wake-and-playback-2026-12-27.md)
and [previous handoff](docs/archive/progress-before-wish-flow-2026-12-27.md).

- Mirror Chat, Magic Mirror and Studio buttons now restore the same calibrated
  Jabra output (80%) and rearm call volume. Avatar volume defaults to 100%.
  All four button checks, including a return to Magic Mirror, restored
  79.91% from 0.97% with fresh wake data and unchanged 57.14% input gain.
  See the [mode defaults](deploy/macos/stream-deck.md#speaker-levels-calibrated-2026-11-07).
- Conversation, Magic Mirror and Studio have separate phrase-bound tuning.
  The installed Raven profile uses a Magic-only adjustment. A microphone
  timeout now blocks reacquisition until the late request is cleaned up.
- Wake Magic Mirror with 魔鏡阿魔鏡. A wish or the classic question starts
  the portrait directly. A text-free shimmer surrounds the live avatar until
  the picture loads. Camera frames stay in RAM and the selected still goes to
  OpenAI for the requested transformation. Give guests notice before entry.
- Mirror Chat uses one fresh still for a visual question or a requested
  likeness. Studio attaches or replaces a guest-requested photo while
  preserving the question. All modes skip the camera approval screen,
  verbal permission exchange and countdown. Private memory still requires
  verbal identity confirmation. See [visual checks](docs/testing/wake-and-playback-2026-12-27.md#direct-visual-requests-across-modes).
- In an active Magic visit, 進入工程模式 shows framing above the portrait.
  退出工程模式 returns to the artwork. Ending a visit clears the preview.
  The production preview has no save function.
- Raven gets shorter voice instructions and the tools for the current mode.
  Mirror Chat can recall a completed visual answer without another capture.
  A whole picture-stop command cancels pending art. Other conversation
  cannot start a replacement while the picture is being made. Studio
  accepts an early reply once a regular question is audible.
- `npm run test:review` now runs 46 focused suites. Profiles and both
  operator loops passed on the Mac. Automatic device routing through Airfoil
  was present during loop playback. No synchronization settings changed.

## QA and runtime

Both typechecks, 1,199 focused tests and 3,373 full-suite tests passed.
The full run included native wake replay and Electron smoke, with ten skips.
Eight real-service scenarios passed their application checks with synthetic
input. The calibration comparison kept production turn taking on medium.
The camera follow-up recalled both colors after one capture. Studio
preserved the question through two photo attachments and recorded an
early answer once. Overlapping voices left the original video selection
intact. The [report](docs/testing/live-turns-2026-12-27.md) includes the
initial camera, Studio and output restoration failures.

At the 21:13 Taipei clock-out check, the app and all QA jobs were stopped.
The build fingerprint, four native helper signatures and installed
LaunchAgent plist matched. Airfoil retained four connected outputs and
the calibrated Jabra, A1 and Edifier levels were restored. Earlier field
checks covered physical mic openings, TV standby and Engineer entry and exit.
The temporary personal fixture test saved zero photos and its writer was
removed. No manual session is pending.

Cleanup removed [22 reviewed QA runs](docs/testing/qa-cleanup-2026-12-27.md)
and temporary test tools. All 26 failed runs, linked evidence and screenshot
sets were retained. No runtime code or operator settings changed at clock-out.

## Remaining field checks

- Repeat normal-volume starts across representative visitors and real noise.
  A synthetic detection gain came with one extra close-sounding false hit.
- Check physical speaker arrival and alignment, the Stream Deck hardware,
  and cold TV startup. The A1 has a deliberate 6.5 minute Bluetooth settle
  period after reconnecting. See [open work](TODO.md) and [earlier field notes](docs/archive/progress-before-wish-flow-2026-12-27.md#next-work--unresolved-boundaries).
  Avoid System Information and `system_profiler` on this Mac.
