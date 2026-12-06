# Edifiers missing or late at START — 2026-12-06

Owner, 12-06: "M330 ... sometimes one of them is not playing", and for MUSIC LOOP, VIDEO LOOP
and Dance "sometimes it plays a very small sound ... then after a while it will play sync for
all speaker ... We can wait for everything to be ready then we play". Asked which sound: quiet
music first, then all speakers (not the key's confirmation sound). Metadata only; the network
capture was headers-only, kept in the session scratch folder and deleted after reading.

## Root cause

**Ending an AirPlay session can freeze an Edifier M330 II's AirPlay service for 120 s.** STOP
ended both Edifier sessions every time and START opened new ones, so a START soon after a STOP
found a frozen speaker. The app then released the music after its 12 s wait on the Jabra and
A1 (the quiet music), and the Edifier joined when it thawed (all speakers). When one Edifier
had joined, the app did not wait for the other at all, and wrote no marker for it.

Evidence (Airfoil alone, app stopped, both speakers silent; capture on the Mac's Wi-Fi port):

| Session end | Speaker's reply to the end request | `GET /info` during the next 2 min |
| --- | --- | --- |
| 09:21:06.70 | 85 ms, then both sides close | answered |
| 09:21:38.89 | none: the packet is acknowledged, the service never answers | none for 120.04 s |
| 09:26:42, 09:27:14 | normal | answered |

- At 09:23:38.93, 120.04 s after the unanswered request, the speaker answered the waiting
  `/info` requests (18 seen) within 80 ms. Its network stack and Bonjour kept answering throughout, so
  one blocked service thread with a 120 s timeout, inside the speaker.
- Airfoil gave up on the old connection after 45 s. A connect asked for **during** the freeze
  never completed (240 s watched, single request); a connect asked again after the thaw joins in
  about 1 s. Main asks again on every 10 s poll, which is why the logs show joins at 105–135 s.
- Frozen ends: 3 of 8 on speaker 8D58 today (08:36, inferred from the join that failed; 09:21;
  09:35), 0 of 9 on 621E.
  The 09:21 end came 30 ms after one of the speaker's 2–3 s timing exchanges; the clean ends were
  0.1–1.3 s after one. A race inside the speaker is the likely trigger, not proven.
- Both speakers: firmware 55.0 (built 2025-10-23), AirPlay SDK 2.0.10. 8D58 listens on port
  7001, not 7000: its AirPlay service has restarted at least once since power-on.

## What the logs show (`app.out.log`, no agent activity)

Cold starts by how many of the two Edifiers had joined when the music was released:

| Period | Starts | Both joined (≈2.3 s) | One | None (12 s wait expired) |
| --- | --- | --- | --- | --- |
| 11-15 … 11-21 | 14 | 14 | 0 | 0 |
| 11-23 … 12-05 | 11 | 5 | 3 | 3 |

Since 12-02 a START within 15 s of a STOP had both in 1 of 6; the late Edifier joined 43–119 s
after the start or not before the next STOP.

Not established:
- Why the same quick STOP→START pairs joined 6 of 6 times on 11-15…11-20.
- 12-05 11:41 (after 2.7 days stopped): one Edifier for the whole 22 min run. The LAN watch
  shows one speaker not answering even direct Bonjour questions from 12-04 22:15Z to after
  12-05 03:17Z (`unicast_hosts=1`); back by 04:17Z. That is longer than a 120 s freeze: the
  speaker was off the network or its AirPlay service was down. No software cure; it is now
  reported (below).

## Change

`src/main/airfoil-route.ts` ([ruling](../../DECISIONS.md)):
- STOP ends no session. Every speaker stays connected in Airfoil while the app is stopped (the
  Jabra and A1 already did), so START has nothing to join.
- A start's music waits for **every** Edifier Airfoil lists, not the first (limits unchanged:
  12 s for the Edifiers, 20 s from app start, then it plays on what is ready).
- `music_output_airplay_partial` once after 30 s when some Edifier plays and another does not,
  including one that played here in the last 14 days and is no longer listed
  (`ops/music-device/airplay-speakers.json`); `music_output_airplay_restored` when all play.

## Checks on the deployed build (09:29–09:40, 1% volume, production app)

- Unit: `airfoil-route.test.ts` 22, with the neighbouring suites 93; typecheck; build.
- Fresh sessions (Edifiers disconnected > 2 min): `airfoil_ready airplay=0`, both joined, music
  released after both, `route_settled ms=3189`.
- 15 quick STOP→START cycles (1–15 s apart; MUSIC LOOP 9, VIDEO LOOP 6, app started as the key
  does, STOP by the real key): every start `airfoil_ready speakers=4 airplay=2`, settled in
  1.10–1.41 s (one 2.14 s), no late join, no degrade marker, no Bluetooth settle; Airfoil listed
  Computer, A1 and both Edifiers connected while playing and after every STOP.
- Failure path: 8D58 frozen on purpose (its session ended 1 s before the start):
  `airfoil_ready airplay=1`, `music_output_airplay_start_wait_expired` at 13.4 s, music on the
  rest, `music_output_airplay_partial` at 33 s, `speaker_reconnected` and
  `music_output_airplay_restored speakers=2` about 130 s after the session end.
- 09:40 real MUSIC LOOP key at normal levels: settled in 1.1 s on four speakers, Edifiers at
  Airfoil volume 0.5, Jabra 80%, A1 65% read back; folder 1 (84 songs) restored.

Not done:
- Dance was not started (it raises the Jabra to 90%); it waits on the same route gate as the
  loops (`operator-loop.test.ts`).
- No acoustic sync measurement: it needs several minutes of chirps at full Jabra volume. Sync
  with sessions kept for days is unmeasured; the 11-16…11-20 run kept one session four days.
- A speaker that drops out while the app is stopped is reconnected only at the next START.

## Agent error, disclosed

The first connect test (08:35) checked once that the app was stopped. The owner pressed MUSIC
LOOP at 08:37:08; the test kept cycling until 08:44 and disconnected the Edifiers eight times
under the playing app (eight `music_output_airfoil_speaker_reconnected` lines). Only cycles
before 08:37 and the 09:20–09:36 series (owner-approved stop, app checked before every step)
are counted above.

## The Mac's Wi-Fi (separate, open)

- The venue LAN is Wi-Fi only (`en1`); the wired port is the TV-board link.
- The group-traffic fault of 11-14 has recurred since 11-21: 17 `state=blind` episodes in
  `net-watch.log`, each with two roams 10 minutes apart just before (12-05: 11:03/11:13,
  15:03/15:13, 20:03/20:13), each healed by the watch's Wi-Fi re-join because the app was
  stopped; 29 hourly samples heard only one of two speakers on the group.
- Not the cause above (the failed starts of 12-05 12:03–12:10 were 46 min after a heal with no
  roam between), but nothing heals it while the app runs. Prevention stays a wired LAN port for
  the Mac (a second adapter) or leaving the multi-link network: owner decision.
