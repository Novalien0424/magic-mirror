# Magic Mirror — current handoff, 2026-12-26

## Current delivery

The runtime and QA fixes are in `6c1ed2b`. The canonical field checkout is `/Users/novalien0424/magic-mirror` on
`field/macmini-deploy`. The [runtime review](docs/testing/runtime-review-2026-12-26.md)
maps 15 findings and the developer-preview access check to implementation and QA.
Run `npm run test:review` for the 17 focused suites. See the
[previous handoff](docs/archive/progress-before-runtime-review-2026-12-26.md)
for the full delivery history, earlier failures and field evidence.

- Wake waits for a retiring worker to exit. Live releases the previous microphone's
  cloned tracks before replacement. A stalled Studio reply expires.
- Import status and cancellation follow the selected person and avatar. Explicit
  saves reactivate superseded facts. Dependency checks reuse results within each read.
- Quoted titles do not request playback. Music startup uses bounded metadata work
  and honors STOP while waiting. Stream Deck readiness reads new markers only.
- Console validates inherited Studio wake phrases when the package changes and
  retries status reads. Main checks access to each developer preview. Full HD
  preview uses one quarter of the source pixels. Photos retain full resolution.

**December 25 behavior retained.** Magic Mirror defaults to 魔鏡阿魔鏡, configured
separately from Conversation and Studio in the avatar editor. During an active Magic
visit, 進入工程模式 opens local USB framing with subject, neighbors, source face
dimensions and crop. 退出工程模式 or sleep clears it. Voice stays mounted.
The preview does not authorize a photo.

## QA and runtime

**23:56 Taipei.** The deployed build fingerprint, four native signatures and
installed LaunchAgent settings matched the field checkout. Electron is stopped
and the app and QA jobs are unloaded. The next operator start uses this build.

The [live API checks](docs/testing/runtime-review-2026-12-26.md#live-api-checks)
covered five isolated sessions on `57aa55f`. Consent, portrait rendering,
Studio silence and shutdown passed. The English switch failed once and passed
on the unchanged retry. Keep both results and check language selection and
spoken output separately in the next live evaluation.

**22:25 Taipei.** The final full run on `6c1ed2b` passed 3,311 tests with
ten opt-in skips. Both typechecks, the rebuilt output stamp, all four native
helper signatures and installed LaunchAgent configuration passed verification.
No camera or music worker remained.
Jabra and A1 read back at 79.9% and 60% after restoration.

Both typechecks passed. The initial cold-cache run found a pre-paint black
frame in the offline video probe. After the harness fix, the focused suite
passed and the complete cold-cache rerun including synthetic native wake replay
passed 3,310 tests with ten opt-in tests skipped. See the
[QA report](docs/testing/runtime-review-2026-12-26.md) for Electron results.

Seven isolated Electron modes passed, including 42 profile checks, 24 Studio
checks, ten memory checks, 38 Console checks, portrait scenes, media and five
native MusicLoop cases. The first profile run missed keyboard focus. The
focused music run needed the production speaker route allowance. Both reruns
passed. The full operator-window run remains open after two exits with code 2.
The Console was on the correct display but never gained keyboard focus. macOS
UserNotificationCenter remained foreground during verification. No system
notification was answered. Repeat `node scripts/run-phase4-qa.mjs --operator-loop`
on a clear desktop. Keep the two failed runs.

Airfoil readback timed out. Its UI listed both Edifiers connected at 49.9%.
The test logs show direct playback and route timeouts. Check Airfoil control
and speaker sync at the venue. Do not infer acoustic or AirPlay acceptance.

## Next work / unresolved boundaries

- Verify spoken wake in all three modes, developer framing and ongoing speech with
  consenting people, including more than one person in view. Verify sustained
  recovery on the deployed microphone and real provider behavior.
- Check the physical Stream Deck Neo keys and page retention, the TV picture on
  cold start and speaker arrival during real music. The A1 has a deliberate
  6.5 minute Bluetooth delay after reboot. Verify charger, cable and auto-sleep.
- Follow [open work](TODO.md) and the [previous field notes](docs/archive/progress-before-runtime-review-2026-12-26.md#next-work--unresolved-boundaries)
  for Wi-Fi multicast loss, the Edifiers and acoustic sync. Firewall fault
  injection and louder speaker measurements still require separate approval.
  Avoid System Information and `system_profiler` on this Mac.
