# Raven conversation checks, 27 December 2026

## Setup and scope

The Mac ran isolated, one-shot LaunchAgent visits with the published Raven
profile, synthesized speech through a virtual microphone, and real Live,
Realtime and delegated provider calls as needed. The camera input was a
synthetic fixture. The test windows were muted and the system was set to
1% output during each run. Jabra measured 0.97% with input unchanged at
57.14%. Speech detection, gain, Airfoil synchronization and operator
preferences were outside the change.

The checks use playback, avatar motion, timing, action counts and
in-memory assertions. Only metadata is reported. They cannot assess
the acoustics of the room or how personable the voice sounds to a guest.

## Voice and tool routing

The published character and delivery stay in the voice prompt. The backend
receives the enabled tool procedures and the relevant mode instructions.
Measured with the same operator profile against `67d8a31`, the assembled
lengths below use UTF-16 code units. Tool counts stayed constant.

| Mode | Voice before → after | Backend before → after | Tools |
| --- | ---: | ---: | ---: |
| Mirror Chat | 6,293 → 3,851 | 11,060 → 5,037 | 12 |
| Magic Mirror | 4,715 → 3,597 | 5,276 → 2,061 | 5 |
| Interactive Studio | 5,967 → 4,066 | 10,645 → 4,932 | 12 |

## Live results

For the paired conversation check, the guest paused for 500 ms within
a sentence, changed plans, then asked a short follow-up. Both visits
used the corrected day, companion and activity, then answered briefly.
Neither spoke across the pause. Each reply produced one speech segment,
with no tool use. Measured from the end of injected speech to the first
detected Live output, including the service and client path, in milliseconds.

| Scenario | Corrected plan | Follow-up |
| --- | ---: | ---: |
| `live_natural`, medium | 1,501 | 1,094 |
| `live_natural_patient`, low | 1,454 | 1,496 |

One paired sample does not establish a general speed or quality difference.
Keep medium in production. The low override is restricted to isolated QA.

- `live_voice` passed the Mandarin character, mouth motion and explicit
  English switch checks. One language action was accepted.
- `live_camera` initially captured and described the fixture once, then
  failed recall. The runtime reported `live_visual_context_dropped` when
  the next turn arrived during the effects tail. Sending silent context
  on completion and natural buffer drain fixed the race. The next run
  recalled both colors, with one capture across both turns and a follow-up
  onset of 1,333 ms. Audio playback still retains its effects tail.
- `live_chat_photo` captured the fixture once, requested one portrait,
  rendered the image, played the reveal and released the visit without a
  photo approval or countdown.
- `live_astronaut` rendered a 1024 × 1536 portrait from one selection
  and one request. The shimmer was visible and the display stayed text-free.
  After a clean API and visit exit, the volume wrapper returned 2 with
  `jabra_output_missing`. The following media test stopped before launch.
  Jabra reappeared at 75.24%. Applying the calibrated preset restored
  79.91%. All four Airfoil outputs remained connected. Later checks
  allowed two seconds for the device to settle before restoration.
- The first `live_studio_photo` run recorded the intended two answers,
  including one interruption, then failed its strict speech check with
  `studio_speech_failed`. That event did not identify the failed cue.
  The old 12-second timer covered both startup and playback. A regression
  now covers a reaction starting after 4 seconds and continuing past 12.
  The two limits now run separately, with distinct diagnostic reasons. The live check still
  rejects any speech failure or skipped question.
- A second Studio check stopped at the greeting. The QA guard observed
  an unexpected tool proposal with zero guest transcripts and no accepted
  Studio action. The original session required the backend to choose a tool
  during the application's own cues. Structured steps now disable calls
  while waiting, then require the tool on the first eligible guest turn.
  Painting and revision keep automatic selection.
- The final `live_studio_photo` visit passed with six inputs and six
  corresponding actions. Name and confirmation, first photo and retake,
  and two answers each executed once. The early second answer interrupted
  one audible question. The next question played, the visit closed, both
  connections released and the speech check passed. The test ends there,
  before Studio painting or print delivery.
- `live_youtube_room` introduced two overlapping voices during the original
  lookup. One search returned five candidates. The original selection
  started once, advanced and finished. One progress acknowledgment was
  received and the visit returned to dormant.

## Regression cases

- The renderer correlates a single bounded quote to a completed camera
  description or picture reveal. Only the active Live visit can receive
  it. Interrupted, failed, unheard, superseded and closed responses are
  discarded. No image is passed to Live through this channel.
- In Mirror Chat a configured, whole final picture-stop phrase cancels
  pending art. Quoted, negated, generic, duplicate and stale input cannot
  authorize it. A delayed start result cannot restore a cancelled task.
  The shared microphone cannot identify which person said an exact command.
- An edit suggested during painting stays conversational. It cannot
  launch a second paid job. A new request after the reveal can apply it.
- Ordinary Studio questions allow early replies once audible. Protected
  cues and stale, duplicate or incomplete input cannot advance a question.

## Final verification

Both TypeScript checks passed. The review harness passed 1,199 tests
across 46 suites. The full run with native wake replay and Electron smoke
passed 3,373 tests across 244 suites, with ten skipped tests. The release
rebuild passed the fingerprint check. All four native helpers passed
strict signature validation. The installed LaunchAgent matched the field
definition and the app and QA jobs were stopped.

The final readback showed unmuted Jabra output at 79.91% and input at
57.14%. A1 was at 60%. Magic Mirror Capture remained the Airfoil source
with four connected outputs, local and A1 gains at 100% and both Edifier
gains at 50%. No speaker delays or loop settings changed.
