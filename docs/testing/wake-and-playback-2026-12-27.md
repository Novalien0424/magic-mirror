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
