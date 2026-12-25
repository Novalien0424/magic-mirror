# Audio QA on the deployed Mac

**Use 1% unless the owner has authorized a higher level for this test.**
The [speaker sync probe](#speaker-sync-probe) raises volume automatically.
Keep it out of routine QA, even when a quiet test misses an acoustic threshold.

## All sound tests

Capture volume and mute by device identity, including alternate outputs. Never
change input gain. On success, failure or cancellation, release test playback
before restoring levels. Restore the Mac mini speaker's captured volume and mute.
Return external speakers unmuted to their calibrated levels even if they started
lower (Jabra 80%, A1 60%, Edifier 50% per installed `ops/music-device/speaker-levels.json`).
Run `"$HOME/Library/Application Support/MagicMirror/ops/stop-state" --reset-output`
and verify with `--output-status` (1.5 percentage points of hardware rounding).
Check AirPlay levels in Airfoil. Report failed resets or read-backs. Never
bypass `jabra_output_ambiguous` with two attached Jabras.

Electron QA holds the operator lease, so Stream Deck presses fail with
`electron_owner_busy`. Tell the owner before a long batch. Never run System
Information or `system_profiler` on this Mac due to [HDMI re-plug bursts](../../../../docs/testing/video-loop-start-2026-11-14.md).

## Routine QA at 1%

Lower outputs before playback and record the tested level in acoustic evidence.
The AirPlay volume floor is the lower of 5% and the Jabra level. A missed
wake with the Mac mini speaker simulating a visitor at 1% is inconclusive.
START, STOP, MUSIC LOOP, VIDEO LOOP and leaving Dance reset levels. Reapply
1% before further testing with a fresh capture file per `qa-output-volume quiet`.

### Dance welcome

Use the [Phase 4 runner](../../../../scripts/run-phase4-qa.mjs) with `--dance-floor`.
It uses isolated user data and quiets outputs to 1%. Leave the operator's
`dance-welcome-v1/` intact. Check `dance_welcome_recording` followed by
`dance_welcome_clip_saved` on the first start. For replay, verify a completed
welcome with unchanged settings and no new recording attempt.

For a production Dance check, the default volume rises to 90% after the welcome.
With the app stopped, back up `dance-floor.json` in the app's data folder and set
Dance volume to 0.01. Restore and compare the original with the app stopped on
every exit path.

### Cold loop

From STOP, quiet with `deploy/macos/qa-output-volume.swift`, bootstrap the
LaunchAgent and wait for `RENDERER_READY` to avoid a double start. Send
`scripts/operator-command.mjs play_loop|music_loop`. Check that
`music_output_route_settled` precedes playback in `app.out.log`. Release the
test lease so the STOP key works, press STOP and confirm `APP_EXIT` before
restoring levels.

## Speaker sync probe

**Only when the owner has authorized this high-volume measurement.**
[measure-continuous.sh](../../../../deploy/macos/speaker-sync/measure-continuous.sh)
sets system output to **100%** itself. With the app stopped, follow its header
to run under the Electron lease in a fresh RAM-disk directory. Compare speakers
within one continuous mic capture (0–30 s scan). Verify raw audio removal and
level restoration on exit. Report the probe levels separately from quiet QA.

Use the A1 mic with `no-a1` for the Jabras and a Jabra mic with `group` for A1.
The Jabra gates its own sound and the A1 mic switches A1 to HFP. Block `F`
measures the second Edifier. Allow ≥2 min after an Edifier connects and 6.5 min
after A1 or Computer (Jabra) joins before measuring A1 or pressing START.
A1 starts ~130 ms late and drifts into sync after either join. Leave all speakers
connected as STOP does. Disconnecting an Edifier can freeze AirPlay for 120 s.

## Airfoil and device diagnostics

Never select the Edifier in macOS Sound settings. Relaunch Airfoil only in
authorized tests. Music reaches the speakers ≈2.15 s behind the source.

Root cause of the 11-08 2 s echo: the old music device was both what apps played into and
what Airfoil listened to, so its 2.081 s picture delay (`mmlt`) leaked into Airfoil's
timing for the Jabra and A1 whenever coreaudiod loaded it. Producers now use output-only
**Magic Mirror Music**; Airfoil reads input-only **Magic Mirror Capture** (zero). Never
point Airfoil at a device that reports latency. Evidence:
`docs/testing/airfoil-sync-2026-11-08-followup.md`.
Exclusion rule (11-08 misdiagnosis): a test rules a variable out only if it resets the
layer that caches it (Core Audio reads `mmlt` at driver load; an Airfoil relaunch proves
nothing: restart `coreaudiod` with the app stopped and Airfoil quit). Prefer A/B/A and
isolate one change per run; a gap equal to a configured value (2081 ms = 99888 frames)
stays the prime suspect. Test controllable variables before blaming opaque ones
(encrypted AirPlay, firmware); check the runner does not undo the condition; a run
contaminated by an earlier trigger is not a pass.

Edifier missing from Airfoil (11-14): if Airfoil lists only "Computer" (no A1 either), macOS
is refusing its Local Network access (after an upgrade; runbook "Edifier not listed"): the
owner presses Allow. Otherwise suspect the Mac's Wi-Fi link before the speaker. It can
stop receiving Bonjour group traffic after days while unicast works. Check
`/Library/Logs/MagicMirror/net-watch.log` (`state=blind`), `curl http://<ip>:7000/info`, and
`MUSIC_OUTPUT music_output_bonjour_group_blind` / `_airplay_proxied`; runbook "Edifier not
listed". Airfoil merges a second Bonjour record for a visible speaker, so the local-record
fallback cannot be exercised on a healthy network.
The unified log keeps about two days, so a fault older than that has no onset evidence: the
watch log is the record. Airfoil's AirPlay offset slider is not 1:1; iterate and re-measure.

Room recordings (11-14): the Jabra microphone gates to about −72 dB while the Jabra's own
speaker plays, including the ~1 s key-result chime, so it cannot observe the Jabra and shows
false dropouts; mute "Computer" in Airfoil (`set (volume of s) to 0`, parentheses required) to
hear the other speakers, and use another microphone for the Jabra. A recorder must restart
when the app rebuilds its audio devices at start.

Tests on the speakers or Airfoil outside a lease (12-06): the owner can press START at any
moment, so check before every step that Electron is not running (compare `ps -axo comm=` with
the canonical Electron path; `pgrep -f` also matches your own shell) and stop if it is. A looping
connect test once kept disconnecting the Edifiers under live music. To see an Edifier freeze:
`curl -m 1 http://<ip>:<port>/info` (port from `dns-sd -L "<name>" _airplay._tcp`) gets no
answer while ping works.

Node tests beside the playing app (12-06): a test that loads real Main must mock its speaker
helpers. `sqlite-phase-tests.test.ts` did not, and each focused run replaced and removed the
app's "Magic Mirror Speakers" device (default output on the Jabra alone until the next start;
now mocked, and the helper rebuilds the device). After any test beside the app, check that
`audiodev` (`owner-check/wake-media/audiodev.swift`) still reports that device as the default output. A never-ending helper loop in a
test script (a volume quieter, a watcher) needs its own stop before the script's final `wait`.

