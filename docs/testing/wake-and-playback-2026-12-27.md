# Wake, portrait and playback checks · December 27, 2026

The canonical Mac runs the field checkout. Runs used one Electron owner at
a time. The playback fixtures were isolated. Live tests used real API calls,
synthetic speech and synthetic camera input. No guest image, speech, text,
credential or session identifier belongs in this record.

## Field diagnosis

The Jabra input was unmuted at about 57%. A real wake reached credential
issuance but hit the 30 s activation timeout in the stalled Mac audio service.
A CoreAudio restart alone did not resolve the Airfoil AppleEvent timeout
(-1712). After the Mac permission interruption cleared, Airfoil readback and
microphone transfer worked again. The new 8 s microphone deadline keeps wake
suspended while late tracks are being released. Only an acknowledged cleanup
permits reacquisition. The existing LaunchAgent remains the sole restart owner.

All three modes inherited threshold 0.32, score 1, one trailing blank before this
change. Wake settings now follow their own phrase and mode. Only the installed
Raven Magic Mirror profile changed to 0.40, 1.50, 1 after a local backup.
On six paired synthetic challenge runs, detections changed from 36/56 to
38/56 and false hits from 10/276 to 11/276. All false hits were from a close
sound-alike. This is a modest tradeoff. It does not establish room accuracy.
The operator reported a miss followed by a successful wake. Two field starts
reached active with avatar mouth movement. The test operator ended those
visits and sent STOP, which put the TV in standby. A fresh Magic start woke
the TV. Engineer preview ends with its visit and now stays above artwork.

## Automated coverage

- The first full run found missing field help on the mode selector. The first
  Swift geometry regression lacked a CoreGraphics import. Both were corrected.
  Edge-crossing Vision rectangles now clip to the visible image before IPC.
- Profile console QA passed 44 checks, including native calibration and three
  distinct published values after reload. The focused review command covers
  camera selection, image rendering, consent isolation, wake and recovery.
- Operator loop QA passed 29 checks. Airfoil reported four attached outputs
  including two AirPlay and one Bluetooth. The shared music route reached
  Airfoil and the CoreAudio clients used the mirror capture path. The
  independent loop decoded 267 frames with one drop in 9.091 seconds. Audio
  and video each wrapped three times. Embedded audio, retry, mode switching,
  stall recovery and STOP passed. Ready tracks played 12 times before a
  download joined at 55.561 s. Cancellation at 49.472 s prevented late restart.
  Audio routing and playback were verified. Acoustic alignment between
  speakers still needs a measurement in the room. Sync offsets were untouched.
- Real API tests require a naturally completed greeting and nonzero mouth
  movement. A Magic Mirror wish must produce one tool call, the text-free
  shimmer, a selected face and one fully revealed 1024 × 1536 portrait.
  No consent or countdown event is allowed in Magic Mirror. Conversation
  and Studio keep their own camera permissions.

## Data handling

During an active Magic Mirror visit the app compares up to three recent
frames with a fresh still. It uses face detail, exposure and size. A missing
current face blocks the portrait. Prior groups, changed positions and old
visits cannot supply the reference. Framing continuity does not identify a
person. The selected still goes to the OpenAI Images API when a wish starts.
Inform guests of this before they approach the mirror. Standard Engineer
preview and production portrait capture have no disk writer.

## Live QA outcomes

All five isolated LaunchAgent sessions passed on the field Mac. The real API
runs used synthetic camera input. The two wishes required no follow-up speech.

| Journey | Taipei start | Result |
| --- | --- | --- |
| Astronaut | 15:36:30 | Greeting peak 0.981, best frame selected, one call, shimmer and full reveal |
| Fairest | 15:37:34 | Greeting peak 0.992, best frame selected, one call, shimmer and full reveal |
| Mirror Chat | 15:38:38 | Mandarin identity and character check, English switch, close confirmed |
| Studio silence | 15:39:17 | Name fallback at 30.001 s, question timeout at 30.002 s, farewell without painting |
| Engineer preview | 15:56:51 | Voice entry, ten consecutive one-second checks with the camera canvas ready, voice exit, zero portrait calls |

A later second-wish check added a two-frame selection when the rolling
window is empty. The first full run of the new flow had one obsolete IPC test
reading a removed permission ticket. The test now checks fresh selection,
a single API edit, RAM-only result access and the absence of consent events.
The 23 selection and IPC tests passed in isolation.

Both TypeScript projects passed. The expanded focused suite passed 800 tests
in 33 files. The complete run with native replay and Electron smoke passed
3,346 tests in 243 files. Ten opt-in cases were skipped across nine files.

The additional `live_engineer` scenario ran after the full suite, with
both typechecks and focused tests. Run it from a stopped canonical Mac via
`node scripts/run-raven-conversation-qa.mjs --launch-agent --scenario live_engineer`
using the venue's quiet QA levels. It uses the real voice service with synthetic
speech and frames. The session released both transports on shutdown.

The separate temporary personal-fixture attempt produced zero saved frames.
One preview grant was observed without a completed capture. The second visit
did not produce an eligible capture before the operator switched to automated
testing. These visits used Console start. They do not establish normal-volume
wake reliability. The temporary capture implementation was removed and is
absent from the deployed build.

## Voice mode volume contract and field verification

The [speaker calibration](../../DECISIONS.md#2026-11-07--speakers-calibrated-to-the-jabra-owner-ruling)
and [call volume investigation](jabra-call-volume-2026-11-08.md) distinguish
media playback, Jabra call volume and microphone input gain. The December 13
owner change sets A1 to 60%. Use the installed calibration file for levels.
See [mode defaults](../../deploy/macos/stream-deck.md#speaker-levels-calibrated-2026-11-07).

The old Magic Mirror and Studio button paths explicitly skipped the
normal-output reset. Starting from a 1% test level, both left the Jabra at
0.97% while listening. START restored 79.91%, which the next Magic Mirror
selection inherited. This identified a speaker inconsistency. It does not
explain why a particular spoken wake attempt missed.

After `9668a7d`, the Mac button scripts ran in sequence from STOP. Before
each press the quiet QA helper reduced speaker output to 1%. The test
observed the actual mode acknowledgement, dormant wake data, avatar gain
and CoreAudio readback. Temporary script setup errors were corrected before
the successful sequence. No changes were made to microphone gain or detector
tuning during this investigation.

| Selection | Jabra output before → after | Avatar gain | Mic input | Wake blocks | Latest block age |
| --- | --- | --- | --- | --- | --- |
| Magic Mirror from STOP | 0.97% → 79.91% | 100% | 57.14% | 94 | 373 ms |
| Interactive Studio | 0.97% → 79.91% | 100% | 57.14% | 75 | 503 ms |
| Mirror Chat | 0.97% → 79.91% | 100% | 57.14% | 78 | 266 ms |
| Magic Mirror again | 0.97% → 79.91% | 100% | 57.14% | 75 | 357 ms |

A separate silent one-shot LaunchAgent drove the production call-level
controller through three activations with the real Chromium Jabra input and
echo cancellation. The installed helper read an unmuted 79.91% on each.
All three were already at target, so they required zero corrective writes.
The regression tests cover a helper that finishes before activation, a
second selection during an earlier reset and a failed helper. An older
reset cannot clear the newer selection. Once a selection is covered,
later visits preserve physical-button adjustments.

The shell-launched browser meter reported zeros during a quiet synthetic
stimulus. Under the Mac LaunchAgent, input was nonzero with both default
and explicit Jabra output routing. The diagnostics used different launch
contexts and uncontrolled room noise. Those peak values cannot measure
relative sensitivity. In two isolated runs with Jabra as the default
output, the output rose to 75.24% during microphone opening. It stayed at
0.97% in the initial shared-output test. Input gain remained 57.14%.
The 1% diagnostic cannot establish normal-volume acoustic wake accuracy.
The operator loops intentionally release the mic for Airfoil playback.
Neither source volume, Airfoil delays nor the speaker calibration file changed.

On `9668a7d`, both typechecks passed. The focused run passed 960 tests
in 39 files. The full run with native replay and Electron smoke passed
3,353 tests in 243 files and skipped ten tests in nine files. After the
run, both Edifiers still had the quiet QA setting of 1% in Airfoil.
They were restored to 50% and verified alongside A1 at 60% and Jabra at
79.91%. All four Airfoil outputs were connected. The production rebuild,
build fingerprint, native signatures and installed LaunchAgent checks
passed. The app remained stopped after QA.

## Direct visual requests across modes

The December 27 update in `832f602` removes the spoken approval turn,
confirmation panel, reply tickets and capture countdown. A visual question
uses a single fresh frame. A requested likeness in Mirror Chat starts a
photo-based image directly. Studio attaches or replaces a requested
reference without answering its current question. Magic Mirror still
selects a compatible frame for each wish. The operator should explain
image processing before guests enter. No video recorder was added.

The camera queue shares concurrent previews or diagnostic checks of the
same kind. Each still has its own place in the queue. The app checks that
the request is current before opening the camera and again before using
a result. Camera questions also require an unexpired, single-use ID for
the active session. Closing, changing mode or cancelling revokes it. The
renderer drops duplicate requests within a visitor turn and skips an
answer that has become stale. Studio resumes listening from the attachment
result even if the renderer misses the completion event.

The isolated Mac LaunchAgent used the published Raven, real voice services,
synthetic speech and generated camera fixtures. Hardware playback was
muted. Results describe observed calls, application state and digital
playback. They do not assess physical camera quality or every possible
wording from the speech model.

- `live_camera` at 17:27 Taipei passed. One tool request delivered a frame
  and a spoken answer identified both fixture colors.
- `live_chat_photo` at 17:30 passed. One request and one capture produced
  a displayed portrait with a spoken reveal.
- The first `live_studio_photo` at 17:28 attached a photo and retake and
  recorded the following answer. The run exited 2 during Disconnect. The
  connection guard tripped and zero close acknowledgements were observed.
  Two tests reproduced a second Live connection attempt on session end or
  replacement. Both pass after limiting the return to Chat to in-visit
  exits. The existing in-visit exit case also passed.
- The 17:32 Studio rerun passed. The same question stayed open through
  both attachments. One answer advanced the visit. Disconnect returned
  to Dormant with one Live close acknowledgement, both transports
  released and no connection guard intervention.
- `live_youtube_zh` at 17:34 passed. One Mandarin request selected an
  actual search result and the video played to completion. There was no
  second visitor turn.
- `live_astronaut` at 17:34 passed with one wish, one portrait call,
  a best-frame selection, a visible shimmer and a text-free 1024 × 1536
  reveal. Both transports closed cleanly.

The initial typecheck of the new prompt test found that the test assigned
Magic mode to a publishable experience. It now applies the mode to the
session as production does. Both TypeScript projects passed. The 43-file
focused run passed 1,159 tests before the two shutdown regressions were
added. The complete run includes those additional tests.

The full suite passed 3,356 tests in 243 files with native wake replay
and Electron smoke enabled. Ten opt-in tests in nine files were skipped.
The production rebuild and fingerprint, four signed helpers and installed
LaunchAgent matched. The QA restore left the Airfoil local feed at zero
and both Edifiers at 1%. Restoring and reading back all four connections
confirmed the local and A1 feeds at unity and both Edifiers at 50%.
Hardware output measured 79.91% on Jabra and 60% on A1, with Jabra input
unchanged at 57.14%. At 17:38 Taipei the app and QA jobs were stopped.
