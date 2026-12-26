# Magic Mirror — current handoff, 2026-12-26

## Current delivery

**12-26 Field deployment, 07:51 Taipei.** The canonical Mac checkout has
the verified build from `a8340a9`. The installed LaunchAgent matches the field
definition. Electron was stopped and the job unloaded on arrival and at handoff.
The next operator start uses this build.

Initial `npm test` had two failures. The camera budget test omitted
`liveVoice` from its runner context. The first Electron boot reported
`lifecycle_still_starting` after Vite reloaded to optimize `@openai/agents`.
Restored the test context and added the dependency to Vite's initial bundle.
Both typechecks and a cold-cache full run passed (3,294 passed, 11 skipped).
Rebuilt after smoke, verified the build stamp and checked all four native
helper signatures. No physical wake, framing or room audio checks this run.

**12-25 Wake audit, 18:03 Taipei.** Magic Mirror previously inherited
Conversation’s 有請渡鴉大人. It now defaults to 魔鏡阿魔鏡, configurable
per avatar in Avatars → Persona. The live status and transcription hint use
the published phrase. Edited Magic and Studio phrases undergo package checks
at draft test and publication. Conversation tuning stays separate.
The initial manual start timed out before renderer mic acquisition. Wake
restarts stalled inside Core Audio registration even with Electron stopped.
Restarted Core Audio after checking active clients, then registration and
release passed. Node/web typechecks, build and 223 tests passed after updating
the control list expectation and invalid fixture voice. On Mac all three modes
reacquired live input. Console start reached Active with camera, Live and output
events, then manual stop released the camera and restored wake listening.
Left Magic Mirror Dormant. Physical wake, audible speech, live developer
framing and long-term audio stability remain unverified. Profile Electron
scenario updated but not run. No operator draft published.

**12-25 Magic Mirror calibration.** After wake, 進入工程模式 shows the local
USB frame with the portrait selector's green subject, face size in pixels,
amber neighbours and white multi-person crop. 退出工程模式 or sleep clears
the preview. The avatar and voice stay mounted. No preview upload or archive.
Node/web typechecks, build, 289 voice/selection tests and 180 bridge tests
passed. Synthetic portrait viewport checked with two face boxes. Operator
Magic start at 17:49 Taipei returned magic_ready, tv_awake and renderer ready.
Left running for physical Mandarin, live framing and continued speech checks.

**12-21 Mirror Chat in crowded rooms.** A pending media job now keeps its
original turn, source permission, results and single playback claim across
later speech. Separate Live delegations no longer discard each other's work.
Raven can answer conversationally during a lookup. Competing actions cannot
replace pending media or an image in production. Use the exact 停止播放
command to cancel a pending media request before requesting a different one.
Operator STOP, session teardown, privacy checks and Studio step ownership
remain authoritative. Playback waits for Raven's speech, bounded at 6 s.
Progress is optional once at 8 s for media or 15 s for images. A positive
online play request can recover the original first result after 12 s without
a selection. The media job expires at 45 s. No extra microphone or changed
audio profile. Live prompt steers attention without authenticating speakers.

Six of eight initial simulated overlap checks reproduced losses before
integration. A local test also assumed one lookup on a miss and was corrected
to verify both the query and the existing original-clue retry. Final Node
and web typechecks, verified build, and 594 tests across 24 suites passed.
Two isolated LaunchAgent `live_youtube_room` visits exited 0 using Raven,
real Live/Astra, YouTube, virtual speech and muted output at 1%. The QA
wrapper held the search result 7 s. In [run one](../../.artifacts/phase4-qa/2026-12-21T07-43-59-195Z/evidence.json)
overlapping Mandarin clips after the English request produced later ASR
at 6.06 s before the result at 10.65 s. [Run two](../../.artifacts/phase4-qa/2026-12-21T07-47-05-232Z/evidence.json)
used zh-TW and zh-CN profiles at different rates, with later ASR at 5.96 s
before the result at 10.71 s. Each had one search, one original selection,
matched player progress and natural completion, no fallback, one progress
event acknowledged, Dormant and transport release. The acknowledgement
alone does not prove audible delivery. Electron stopped, display Asleep/OFF,
Jabra/A1 and both Airfoil levels restored. Physical crowd acoustics,
speaker attribution and live overlapping image/other skills remain unverified.

**12-20 Interactive Studio on GPT-Live.** All three modes now use
`gpt-live-1.2`. Studio gets a separate Live conversation, Raven's Studio
character and a Studio-only tool list. Entering from Chat pauses Chat's
microphone sender until exit. Main owns questions, read-back, 30-second
timeouts, portrait and transfer. Realtime Mini speaks scripted cues.
Live reacts to answers and uses `gpt-6-astra` for skills. A pending final
transcript can be forwarded once after 2.5 seconds. It remains bound to its
visitor turn and step. Silence never triggers that path. The concept still
uses Astra and the portrait uses the owner's ChatGPT image provider.

Earlier paid visits exposed a [missed name confirmation](../../.artifacts/phase4-qa/2026-12-20T13-39-32-290Z/evidence.json),
[a rejected continuation](../../.artifacts/phase4-qa/2026-12-20T13-43-21-141Z/evidence.json),
[a stale answer number after a timeout](../../.artifacts/phase4-qa/2026-12-20T13-46-42-893Z/evidence.json)
and [acceptance handled by reveal timeout](../../.artifacts/phase4-qa/2026-12-20T13-51-43-163Z/evidence.json).
Timeouts and reveals now update backend history directly, skipped slots
cannot be overwritten as corrections and structured replies require tools.
The [first fully silent test](../../.artifacts/phase4-qa/2026-12-20T13-37-04-475Z/evidence.json)
passed before the follow-up fixes. A missing close reason in a new test
was fixed after typecheck.

Both final LaunchAgent scenarios exited 0 on the same verified build.
[Interactive](../../.artifacts/phase4-qa/2026-12-20T13-58-04-165Z/evidence.json)
confirmed the name, recorded answers 1/3/4, skipped 2 at 30.003 s without a
transcript or tool, played three Live reactions, generated and displayed a
real portrait, accepted `studio_finish`, transferred and said farewell.
[Silent](../../.artifacts/phase4-qa/2026-12-20T14-03-08-598Z/evidence.json)
used the fallback name after 30.003 s and ended after 30.000 s at question
one with no transcript, tool, Astra response or picture. Both returned
Dormant and released both transports. Node and web typechecks, stamped build
and 419 tests across 18 suites passed. Electron stopped, display Asleep/OFF
and calibrated audio restored. Virtual Mandarin speech and muted hardware
output. Physical room audio, camera, printing and in-person character
delivery were not exercised. Printer remains deferred.

**12-20 YouTube in Mirror Chat.** Explicit English and Mandarin requests now
go straight to YouTube. Local-only and generic requests retain their source
rules. A slow media lookup can ask Live for one brief in-character acknowledgment
after about a second if Raven has not already spoken. Typechecks, stamped build,
and 425 tests across 15 suites passed. An initial Airfoil script syntax error
was fixed before launching Electron.

Ran `node scripts/run-raven-conversation-qa.mjs --launch-agent --scenario`
with `live_youtube` and `live_youtube_zh` on the Mac at 1% with virtual visitor
speech. All three visits exited 0. Each skipped local discovery, obtained five
real results and played Astra's selection in YouTube. [First English](../../.artifacts/phase4-qa/2026-12-20T13-24-24-322Z/evidence.json)
verified 2 s of progress at 8.88 s startup. Discard its pre-request audio timestamp.
The corrected probe tracked Live speech and natural completion. From request end,
[Mandarin](../../.artifacts/phase4-qa/2026-12-20T13-26-08-855Z/evidence.json)
took 1.66 s to voice onset and 6.61 s to playback.
[English](../../.artifacts/phase4-qa/2026-12-20T13-26-52-836Z/evidence.json)
took 1.91 s and 9.34 s. Both finished in Dormant. Live spoke on its own,
so the delay and cancellation of the additional cue have unit coverage only.
Physical microphone and room audio remain unverified. Electron stopped,
display asleep, Jabra/A1 and both Airfoil speakers restored.

**12-20 GPT-Live dialogue.** Packaged v10 and installed v27 use
`gpt-live-1.2` for conversation and turn timing in all three modes.
[Live settings](../../resources/config/live.v1.json) select `gpt-6-astra` for
delegated reasoning and skill selection. Main retains authorization.
Realtime Mini handles scripted cues and the separate transcription
connection with `gpt-live-transcribe`. One mic capture feeds the two transports.
Raven's published design, voice, effects and the separate unpublished draft
are preserved. Previous holds v26. Backup under user data at
`config/backups/before-live-voice-2026-12-20-SIRu8P/`.

Node and web typechecks, stamped build and 652 tests across 34 suites passed.
Isolated paid checks used the published avatar, virtual speech and muted output.
[Chat](../../.artifacts/phase4-qa/2026-12-20T12-58-25-995Z/evidence.json)
verified Mandarin character markers, audio and mouth movement, one English
switch and shutdown. [Magic Mirror](../../.artifacts/phase4-qa/2026-12-20T13-00-29-488Z/evidence.json)
verified a single fairest portrait request, permission and cancellation without capture.
[Astronaut](../../.artifacts/phase4-qa/2026-12-20T13-06-12-602Z/evidence.json)
verified consent, one synthetic face, a real image edit, display at 1024 × 1536 and sleep.
Earlier failures retained in the same evidence directory include
[muted output measurement](../../.artifacts/phase4-qa/2026-12-20T12-53-35-981Z/evidence.json),
[disconnect before backend completion](../../.artifacts/phase4-qa/2026-12-20T12-55-38-488Z/evidence.json)
and [pending context on reveal](../../.artifacts/phase4-qa/2026-12-20T13-03-51-289Z/evidence.json).
The probe now samples before mute and waits for the backend. Shutdown mutes
immediately and waits briefly for outstanding context acknowledgments.
Electron stopped, display asleep and output levels restored. Room acoustics,
physical wake and real-person likeness remain unverified.

**12-20 Memory and Studio models.** Packaged v9 and installed v26 introduced `gpt-6-astra` for memory extraction and intent. Studio concepts already
use that ID. No automatic upgrade to 6.3 is documented. Verified active and
draft independently, preserving unpublished changes and v25 as Previous.
Backup in `config/backups/before-memory-astra-2026-12-20-agNjnI/` under user data.
180 focused tests and stamped build passed. Live synthetic provider checks
passed for [calendar extraction](../../.artifacts/phase4-qa/2026-12-20T11-29-46-551Z/evidence.json)
(4/4) and [memory intent](../../.artifacts/phase4-qa/2026-12-20T11-30-20-965Z/evidence.json)
(6/6).

**12-18 Original Magic Mirror.** Added a third Console and operator mode with
per-photo consent, an OpenAI API portrait edit and role transformations.
[Deck layout and use](../../deploy/macos/stream-deck.md) puts Console and Desktop
under Controls. Built and verified the app, installed the signed Original Magic
Mirror launcher, and verified the separate four-profile package in
`~/Applications/Magic Mirror Controls/Magic Mirror - Original Mode.streamDeckProfile`.
The approved [Neo layout](../../deploy/macos/stream-deck.md) was imported and selected.
Mirror Chat keeps the original Start action. Verified both rows in the editor,
the preferred profile, all three navigation targets and their return links.
56 Deck tests passed. The previous profiles remain available for rollback.
The app was left stopped. Node/web typechecks and
702 focused tests passed across 20 suites, including simulated capture → API edit
→ display URL → cleanup. The initial Deck parity failure cleared with Main’s
action registration. Physical key presses, wake, camera and live likeness remain unverified. The synthetic paid edit is covered above.

**12-18 Codex skills.** [Audio QA](../../.agents/skills/mm-ui-qa/references/audio-qa.md)
isolates Dance welcome tests and separates routine 1% QA from the high-volume sync probe.
[Wake handoff](../../.agents/skills/mm-wake-word/references/handoff-platform.md#mic-handoff-and-sleep)
keeps the mic released during Dormant music. All eight repo skills and the personal
TV skill passed validation and local link checks. Documentation only, no runtime changes.

**12-13 16:25 A1 normal level 60%; one Edifier was off the network for 42 h (Claude).** Owner:
"default volume A1 tune down to 60 it is too loud" and "ensure both edifier is now all ON, it
dropped off sometime". A1 is 0.60 in `speaker-levels.json` ([ruling](../../DECISIONS.md)), applied
and read back with the app stopped (Jabra 80%, A1 60%); no code change. Edifier 8D58 stopped
answering on the network between 14:52 and 15:52 on 12-11 while the app was stopped
(`net-watch.log` `unicast_hosts=1`; 621E and the Mac's group reception stayed fine), so six
starts from 12-11 17:51 logged `music_output_airplay_partial`. macOS saw it again at 09:35:20
on 12-13 and the running app reconnected it at 09:35:37; the 10:02 start had four speakers. Now
both Edifiers are connected in Airfoil (0.5) and answer `/info`; no sound was played. Why the
speaker left (power, its Wi-Fi or a hang) is not known from the Mac. The same pattern, one
speaker absent for about 6 h, is in the log for the morning of 12-05.

**12-06 20:26 Dance: welcome is a saved recording, Raven moves from the first second (Claude).**
Owner after a Dance start at 14:30: the line was said twice and Raven stood still for the
first seconds. Causes, both older than today's audit commit: the voice model repeated the line
inside one reply (inferred: one request, one audio path; spoken words are not logged), and
the track's saved beat analysis has no beat before 4.1 s. Fixed with the owner's go-ahead:
the welcome is recorded once without sound, kept only when its transcript equals the line,
and replayed at every start ([ruling](../../DECISIONS.md)); the dance opening continues the first
beat's grid backwards (at most 8 s). At 1%: `--dance-floor` QA 1 of 1 passed; production app,
two starts: the first recorded the clip (1.2 s of audio), the second replayed it, welcome
2.8 s instead of 6.7-8.4 s. `npm test` 3163 passed. Nobody listened to the clip, and the
venue track's opening was not watched: the owner's next Dance start checks both.
[Record](../../docs/testing/dance-welcome-2026-12-06.md).

**12-06 11:51 whole-project audit, eleven faults fixed, deployed (Claude).** Owner: audit for
robustness and efficiency, then "proceed, ensure you do thorough test". Fixed: a false active
disconnect when the memory session is replaced; a missing wake microphone never retried; one
failed config refresh disabling conversations until restart; a spell refused after the mirror
view remounts; STOP, mode key, STOP dropping the second STOP; STOP waiting behind failing
keys; WebGL recovery only once; a render error leaving a static fault screen (Main now
replaces the renderer); `system_profiler` in two scripts; the LAN watch able to leave Wi-Fi
off (daemon reinstalled, owner-approved sudo); `null` in the speaker state file. Found on the
way and fixed: agent test runs beside the playing app removed its "Magic Mirror Speakers"
device from 10:34 to the 10:43 stop (MUSIC LOOP unaffected; the helper now rebuilds the
device, the test no longer touches it). `npm test` 3155 passed twice; Electron QA and real-API
visits at 1% passed except provider-variance runs (`--lifecycle-live` 1 of 3, same reason 2
of 4 on the previous commit; `--memory-conversation` 1 of 3; one `--console` and one
`additional_capabilities` rerun passed); `--media-skill` had a stale step since 11-07, fixed.
Real keys, a `null` state file, a removed shared device and five quick STOP→START cycles
behaved on the production app. App stopped 10:43–11:51, restored by the real MUSIC LOOP key
(folder 1, four speakers, normal levels). Not exercised live: the wake-microphone retry,
config-refresh retry, LAN-watch re-join. Risk kept: a render error that repeats on every
start now restarts the app in a loop instead of showing the fault screen.
[Record](../../docs/testing/audit-fixes-2026-12-06.md); unfixed findings in [TODO](../../TODO.md).

**12-06 09:40 Edifiers late or missing at START: root cause fixed, deployed (Claude).** Owner:
one M330 sometimes silent, and loops/Dance starting quietly and becoming full later. Cause:
ending an Edifier's AirPlay session can freeze the speaker's AirPlay service for 120 s (seen in
a packet capture: the end request is acknowledged and never answered; 3 of 8 ends on 8D58),
and STOP ended both sessions every time. Since 12-02 only 1 of 6 quick STOP→START pairs had
both Edifiers when the music was released. Now STOP ends no session
([ruling](../../DECISIONS.md)), a start waits for every listed Edifier, and a missing one is
reported (`music_output_airplay_partial`). On the deployed build at 1%: 15 of 15 quick
STOP→START cycles started on four speakers in ~1.1 s; a deliberately frozen Edifier gave the
bounded start, the marker and its own return after ~130 s. Production restored 09:40 by the
real MUSIC LOOP key (four speakers, normal levels). Not done: Dance live (90% volume), an
acoustic sync measurement (needs loud chirps), sync after days on one session. My first test
overlapped the owner's 08:37 START and dropped the Edifiers eight times under live music.
[Record](../../docs/testing/speaker-join-2026-12-06.md). Open, owner: the Mac's Wi-Fi has lost group
traffic 17 times since 11-21 (roam pairs every 4–5 h; healed only while the app is stopped);
one Edifier was off the network for ~5 h on 12-05.

**11-16 16:18 stickers cleaned for a cutter, deployed (Claude):** owner asked whether
the stickers suit an automatic cutter, then "go ahead with the clean-up step, white
margin is fine" ([ruling](../../DECISIONS.md)). Main now clears invisible dust, makes the
body solid and grows the canvas to 8% empty space on every side; the mirror, the
Console test picture and the printer seam get that copy. The frame and the concept
step ask for one connected shape. Three fresh real pictures: one piece each (13
pieces before with the same answers), dust 0, 8% space. Studio journey with the
real camera at 1% sound **26/26**, `studio_sticker_cleaned` on the picture and on
the change. Also fixed: `37205a4` imported `./studio-concept` without `.ts` in
`src/shared/portrait-studio.ts`, so `run-raven-conversation-qa.mjs` crashed at
launch; a test now loads the runners' imports under Node. Not done: a real cut (the
cutter's model and sticker size are unknown; printing is not connected).
[Record](../../docs/testing/studio-sticker-cut-2026-11-16.md). The 11-16 audit of Codex's
Studio and camera work left three open items in [TODO](../../TODO.md): a Studio photo
against the creature rule, no log line for camera faults, cutter acceptance.

**11-16 13:56 minimalist symbolic style deployed:** owner requested clean modern
shapes instead of sophisticated painterly texture/detail. Astra now uses medium
reasoning and meaning-first direction: express spirit through behavior, posture,
emotion or purposeful carrying, not species alone. Scoped active/draft24→25 changes
only Raven Art style; quality and other fields preserved.92tests/build/typecheck,
4 live concept cases and3fresh exports passed. Six prior Drive images deleted as
requested; [three new originals](https://drive.google.com/drive/folders/1Tin39EMvbxbkdH19cqN6SB5fTaHYt_Ak)
uploaded/verified, no rerolls. Chair-answer image passed minimalist/creature/expression
judgments. Runtime ready; prior edge-quality limit remains. [Audit](../../docs/testing/studio-minimal-symbolism-2026-11-16.md).


**11-16 13:43 Astra creative call deployed:** owner-required `gpt-6-astra` replaces
Sol in versioned Studio concept config (latest official/account catalog verified).
GPT Image Flare renders the images; editable creature direction/style preserved.
72 focused tests, Node typecheck/build and3 real generation runs pass. Original
transparent PNGs uploaded to [Astra review folder](https://drive.google.com/drive/folders/1hbVxZAHuU-rEqIcYzsm-VoSYqM5HRhT9).
Normal runtime ready; source stamp `9386aba8…`. [Audit](../../docs/testing/studio-creature-direction-2026-11-16.md).


**11-16 13:37 editable creature direction deployed:** owner accepted painterly style,
rejected chair subject. New default selects animals/mythical creatures from selective
meaning rather than literal answer nouns. Operators edit **Avatars → Interactive
Studio → 4 · Picture → Concept direction**, save/publish, then start a new session;
reset follows versioned animal default. Art style and saved version24 configs unchanged.
92 focused tests, typechecks/build, 24 rendered UI checks passed. Live three-default
concepts, custom override and chair-answer creature image passed sampled judgments.
Normal app/audio restored. [Audit and retained failure](../../docs/testing/studio-creature-direction-2026-11-16.md).


**11-16 owner review samples:** three actual concept/image generations with different
synthetic answers and published version24/medium settings completed. Original
transparent PNGs uploaded to [Drive](https://drive.google.com/drive/folders/1Z5Otqj3KNi3JrDDuItvYQ116h7z-f1JI).
No rerolls, runtime restart or settings changes. Format verified; prior edge-quality
issue remains open pending visual acceptance. Audit appended below.


**Concept-first art deployed 11-15 16:32; visual edge issue remains:** Main now
selects a symbolic concept before rendering; raw answer checklists are removed,
refine/reimagine differ, and Raven active/draft version24 use sophisticated
hand-painted fantasy style. White-border requirements removed. Unrelated settings
and medium/low quality difference preserved. Functional QA: 345 focused tests,
typechecks/build, native-camera Studio26/26 and Conversation image15/15 pass.
Final five-image matrix: all requests/alpha/style/concept checks pass, but clean
edges fail3/5; manual review confirms pale fringes, and sparse sample has wider
glow/tight crop. Strict visual QA is NOT accepted. Failures retained, RAM review
images deleted. Final source stamp `887a8ae2…`, Main/renderer ready; calibrated
audio restored and normal runtime running.
[Plan, reasons, failures and full evidence](../../docs/testing/studio-art-direction-plan-2026-11-15.md).

**Studio prompts implemented/deployed, 11-15 15:49:** sticker format is separated
from operator art style; custom frames cannot silently omit Art style. Default
photo-likeness contradiction removed, revisions simplified, reflective examples
and new-session help updated. `gpt-image-2.6-flare` deployed; no supported moving
latest-fast alias verified. Checks: 89 prompt/runtime/editor tests + 7 judge-input
tests, full typechecks/build; native-camera guided journey **26/26**. Initial
visual comparison exposed scenery inside the border; after composition correction,
**3/3** affected real engraving/watercolor generation/edit checks passed square,
alpha, medium, border and no-scene criteria via configured visual judge. Earlier
flow pass reused for the final wording-only correction. Final build/Main/renderer
ready, outputs restored; published/draft hashes unchanged. Real-person likeness
and repeated visual reliability unverified. [Plan, failures and evidence](../../docs/testing/studio-prompt-implementation-2026-11-15.md).

**Photo: several people allowed, deployed 11-15 15:29** (owner: "multiple
people is allowed. we will lock into the nearest people that has the full face";
[ruling](../../DECISIONS.md)): the still now reports where each clear face is; with several people
the photo is cut to the nearest person whose whole face is in the frame (largest face not
touching the edge, else the largest), at the camera's own pixels, and one person keeps the
whole picture. Only a still with no clear face is refused. The consent line no longer asks the
visitor to stand alone, and the photo prompt names the nearest person as the guest. Checks:
typecheck, helper type-check, 442 focused tests, build; at 1% sound 20 open/capture cycles and
the real-camera conversation 8/8 passed on the new build (stills now carry face boxes; the room
had no face). The owner approved the stop and the build, which also carries the other
operator's uncommitted Studio image-model change (`gpt-image-2.6-flare`), so the build stamp
matches the working folder, not the last commit, until that change is committed.
Not tested: a real still with one or several people, so the cut itself is proven only by tests.
[Evidence](../../docs/testing/camera-paths-highest-resolution-2026-11-14.md).

**Camera gates simplified and a daylight defect fixed, 11-15 14:37** (owner: "high resolution
but not unnecessary gates"; [ruling](../../DECISIONS.md)): the helper picks the camera's best mode
within the snapshot limit and keeps one resolution check (delivered frame = selected mode);
Main's and the photo path's extra full-HD rejections are removed; the one-face photo rule was
unchanged then (superseded above). The daylight run then showed that Raven could not answer camera questions since the
11-14 HD change: the 359 KB picture exceeded the Realtime message limit (~256 KiB) and the send
was refused silently (it passed at night with a small picture). Main now fits that picture
(full size, lower JPEG quality first) and a refused send is reported and spoken. Checks at 1%:
410 focused tests, typecheck, build, native recovery, 20 cycles, real-camera conversation 8/8
after two retained failures. Photo path with a person still untested.
[Evidence](../../docs/testing/camera-paths-highest-resolution-2026-11-14.md).

**Highest-resolution path enforcement, 11-14 20:33 (partly superseded above):** native capture now refuses
input/output below the selected maximum and never resizes snapshots; Main and
Conversation/Studio photo validation reject sub-HD. Current camera: 1920×1080
NV12 near 5 FPS. Fresh evidence: 296 focused tests, typechecks/build, production
USB recovery, **20/20 reopen cycles / 27 HD snapshots**, real-camera Conversation
**8/8**, and default Studio with real image generation/revision **26/26** pass.
Real-person photo-reference/retake runs await a consenting person (last native
samples: zero faces); those paths are not claimed live-passed. Normal app restored,
output reset/readback passed. [Changes, evidence and next real runs](../../docs/testing/camera-paths-highest-resolution-2026-11-14.md).

**USB camera audit, 11-14 evening (Codex):** Arducam now enumerates. Per the
owner's updated request, production selects maximum resolution near 5 FPS:
actual **1920×1080 NV12**. **30-minute normal-processing soak passed** with
30/30 decoded HD snapshots, zero stale timestamps/resets/restarts; source/receipt
gaps 184/381 ms. Production HD recovery also passed (six snapshots before/six
after targeted reset, fresh frames in 4.682 s). Fixed production timestamp
freshness and the QA executable guard's shell-argument false positive. 217 focused
tests, typechecks and build pass. Real-camera consent/room-description journey
passed 8/8 with synthetic speech; physical speech at 1% failed before capture
(camera wake/sleep ownership passed). Normal app restored 19:32, outputs restored;
portrait likeness/reboot/days-long acceptance excluded. [Audit and retained failures](../../docs/testing/usb-camera-audit-2026-11-14.md).
Earlier compact repository/Claude knowledge: [index](../../docs/testing/claude-knowledge-2026-11-14.md).

**Codex harness updated 11-10:** user-wide Astra orchestration, Sol implementation
and Terra computer-use roles; catalog-resolved local aliases with login/hourly
refresh. Two redundant skill entrypoints retired; useful details retained;
project skill entrypoints 38% smaller. Invariants and app runtime unchanged.
[Audit, checks and limits](../../docs/testing/codex-harness-audit-2026-11-10.md).
New Codex sessions use the installed defaults; existing chats retain their model.

**Historical 11-16 runtime.** The canonical Mac ran the 16:10 field build
under the user LaunchAgent on macOS 27.2.1 after START at 16:18:08.
Speaker defaults
(Jabra 80% in normal playback and in its call volume, A1 60% since 12-13, Edifiers 50%, Mac mini speaker 1%).
A1 joined again at 14:44:35 and 15:04:46 (below). Products and stories: [PRD](../../PRD.md); open work:
[TODO](../../TODO.md); rulings: [DECISIONS](../../DECISIONS.md). Previous handoff:
[archived 11-14](../../docs/archive/progress-before-sound-system-2026-11-14.md).

**Speakers after the macOS 27.2.1 upgrade, 11-14 evening:** the 18:14 start had only the Jabra
(`music_output_airplay_not_found`, no A1). macOS now enforces Local Network privacy on Airfoil,
which had no recorded choice: its Bonjour search was refused (`-65570`) while both Edifiers
answered on the network. An Airfoil relaunch raised the dialog; the owner pressed Allow at 18:29
and both Edifiers and A1 joined within a minute. 1% check 18:35–18:38 on the production app:
cold VIDEO LOOP settled the route in 2.3 s (two Edifiers, A1 after its hold at 18:36:37, TV
display `reason=match`), then MUSIC LOOP played 5 tracks; app markers and Airfoil state only,
nothing was recorded or heard by the agent, the TV picture was not looked at. The agent's STOP
inside its own lease was refused, so MusicLoop played ~17 s at normal level before the second
STOP. Runbook: [Stream Deck](../../deploy/macos/stream-deck.md) "Edifier not listed".

**A1 runs flat, 11-15:** A1 reports its battery to macOS (Bluetooth log, "Battery changed"):
100% at 18:30 11-14, falling about 10% per 1.4 h to 30% at 03:00, link ended from A1's side at
04:24:55 (reason 10721). It linked again at 13:55:44 at 30%, joined after its hold at 14:04:57
and went off again at 14:08:15 while MUSIC LOOP played. So A1 is not charging; the app and
Airfoil are not the cause. Owner: check A1's charger and cable. The app logs nothing when A1
drops (gap, no marker yet). When A1 is on and linked, Main connects it at its 10 s check and it
joins after the 6.5 min hold without a START. Seen in the middle of a run: the owner switched
A1 on at 14:37:58 (owner: "A1 has auto sleep"), Main connected it at 14:38:01 and it joined at
14:44:35; it reported 30% again. Auto sleep versus a flat battery is not separated: ~10 h
linked without music before the 04:24 drop fits the battery trend better than a sleep timer.
It linked once more at 14:58:03 and joined at 15:04:46, and its battery now rises (30% at
14:47, 50% at 14:58, 60% at 15:25), so it is charging again.

**Stream Deck page lost during a loop, 11-14** ([evidence](../../docs/testing/stream-deck-page-2026-11-14.md)):
the main profile was marked default, and Stream Deck selects the default profile whenever
another app comes to the front, so the Music page fell back to the main keys (no VOL±), and
MUSIC LOOP then restarted the music. Fixed: no profile is marked default (proven on/off/on
with the plugin's new page log `deck.log`); MUSIC LOOP keeps a playing subfolder (live at 1%).
Rapid-press audit of 09:46:54–09:47:31: a VOL− press brought its own helper app to the front,
the main keys came back under the finger and three presses meant for VOL− started DANCE FLOOR;
same cause, same fix. The queue and its 3 s same-key debounce worked. One gap closed: a folder
key pressed again keeps its playing folder (live at 1%, 16:51).
Rulings: DECISIONS 2026-11-14. Owner's own presses 17:02:40–17:05:35: MUSIC LOOP showed the
Music page and it stayed until the STOP key (`deck.log`); app switching and rapid VOL− at the
physical keys are not yet confirmed. Stream Deck updated to 7.6.1 at 17:55 (owner's request);
profiles, no-default setting, plugin and the page test re-verified on it.

**Open from the owner's test 17:05, 11-14** ([measurements](../../docs/testing/video-loop-start-2026-11-14.md)):
- VIDEO LOOP from STOP: "short sound first, then it plays later". The app's output is
  continuous; A1 and the Edifiers start ~2.3 s later without a burst; the Jabra appears to start
  ~1 s ahead of them, not observable with its own microphone. Cause not established, nothing
  changed. Needs a non-Jabra microphone (owner: tests at 1% only).
- TV without picture 16:57–17:07 while the Mac rendered: the HDMI link to the board was down
  (board receiver errors), probably set off by the agent's System Information /
  `system_profiler`; not proven. Do not run those here.

**Sound system 11-14** ([investigation, evidence and limits](../../docs/testing/sound-system-2026-11-14.md)):
- **Edifiers missing (09:05):** the Mac's Wi-Fi link (6 GHz multi-link, Orbi RBE771, up 5 d 18 h)
  received no group (multicast) traffic while unicast worked, so Airfoil, which finds AirPlay
  speakers only by Bonjour group replies, listed neither. Both speakers were healthy. The
  owner's reboot cured it at once. Router vs Mac is not separated: the system log did not reach
  back to the onset.
- **Deployed fallback:** when no Edifier is listed, Main asks by the unicast-reply path and
  announces the speakers to the Mac's own Bonjour (`src/main/airplay-bonjour.ts`). 31 tests,
  typecheck, build; the 15:48 START joined both Edifiers in 2.2 s with no fallback marker.
  Listing a local record in Airfoil is proven; connecting and playing through one is **not**
  (Airfoil merges a second record for a visible speaker).
- **Installed watch:** root LaunchDaemon `com.magicmirror.net-watch` (every 5 min, owner chose
  self-heal: Wi-Fi off/on when blind and the app is not running). Log
  `/Library/Logs/MagicMirror/net-watch.log`; first line `state=ok`. Heal path not exercised.
- **Second Edifier (621E):** was 112 ms behind the first; Airfoil offset −0.130 s leaves it
  6–13 ms behind (measured, three runs). Not heard by a person.
- **A1 silent after a reboot:** the designed 6.5 min hold after Airfoil reconnects it; it joined
  at 11:54:25 by itself. No change.

Earlier delivery, detail in the archived handoff and the linked reports:
- 11-08/09 speaker sync: split Music/Capture driver (2 s echo), STOP keeps the Jabra and A1
  connected (A1 late after START), a loop pressed from STOP waits for the final route.
  [Evidence](../../docs/testing/airfoil-sync-2026-11-08-followup.md).
- 11-08 audit fixes across Raven, the loops and Studio
  ([report](../../docs/testing/audit-fixes-2026-11-08.md)); Jabra call-path volume reset at the first
  conversation ([report](../../docs/testing/jabra-call-volume-2026-11-08.md)).
- 11-07 speaker levels, A1 settle hold, online songs in Dormant, Jabras sit out music while
  their microphone is open ([evidence](../../docs/testing/online-songs-2026-11-07.md)).

## Last observed runtime — not a live health guarantee

- 12-26 07:51 Electron stopped, app LaunchAgent unloaded. Field build verified in place.

- 12-13 16:25 app stopped (owner's STOP 10:03:30 after a 35 s MUSIC LOOP on four speakers).
  Airfoil: Computer, A1 and both Edifiers connected; Jabra 80%, A1 60% read back.
- 12-06 20:26:18 app stopped. The owner stopped it at 14:31; the Dance build's tests (two
  production Dance starts at 1%, 20:25-20:26) ended with STOP. Levels read back at the
  defaults; the Dance volume setting (90%) restored and compared.

- 12-06 11:51:29 MUSIC LOOP by the real key after the audit-fix build (owner-approved STOP
  10:43:43): folder 1 (84 songs), four speakers, route settled in 2.1 s, Jabra 80%, A1 65%,
  Edifiers 0.5, default output "Magic Mirror Speakers". `net-watch` daemon reinstalled 10:49.

- 11-16 16:18:08 START after the sticker clean-up build (owner-approved STOP 16:09:32):
  Main/renderer ready, TV display `reason=match`, route settled in 2.4 s; levels read
  back at the defaults (Jabra 80%, A1 65%).

- 11-15 16:32:36 START after the concept-first art build: Main/renderer ready, TV display
  `reason=match`, route settled in 2.2 s. Still running 11-16 13:04; levels read back at the
  defaults (Jabra 80%, A1 65%).

- 11-15 15:49:46 START after final Studio prompt build: Main/renderer ready, target TV
  matched, audio route settled in 2.267 s. QA speaker restore/readback passed; saved
  published and draft settings unchanged. Build stamp matches final source/output.

- 11-15 14:37:09 START after the camera work: Main/renderer ready, TV display `reason=match`,
  route settled in 1.1 s with the Jabra and both Edifiers, no A1 (off since 14:08:15); levels
  read back at the defaults (Jabra 80%). Owner's own STOP was at 14:18:29.
- 11-15 14:04:57 A1 joined after its hold; Airfoil: Jabra, A1 and both Edifiers connected,
  MUSIC LOOP playing since 14:01:43 (owner). Codex's camera work committed as `090b410` after
  typecheck and its eight changed test files (202 tests) passed again.

- 11-14 20:33 production restored after strict-HD path testing; speaker restoration
  passed. Real-person photo-reference tests await physical availability.

- 11-14 19:32 production restored after HD camera QA: Main/renderer ready, named TV
  display matched, music route settled in 2.3 s, two speakers reconnected. Calibrated
  output restoration passed. Camera owns no worker while Dormant by design.

- 11-14 18:38 app stopped by the STOP key; levels read back at the defaults (Jabra 80%, A1 65%);
  Airfoil keeps the Jabra and A1 connected, Edifiers released. `net-watch` `state=ok` at 18:29.
- 11-14 17:45 app stopped after the VIDEO LOOP measurements (17 starts 17:21–17:45, all found
  the named TV display); levels read back at the defaults (Jabra 80%, A1 65%); Airfoil keeps
  the Jabra and A1 connected, Edifiers released; recordings deleted, RAM disk removed.
- 11-14 16:58 START: both Edifiers joined, route settled in 2.4 s; owner test 17:02–17:06
  (MUSIC LOOP, folder 1, STOP, VIDEO LOOP from STOP). TV dark 16:57–17:07 (HDMI link, above).
- 11-14 16:51, 1% check: repeated folder-key presses kept the song; 16:38: MUSIC LOOP kept a
  playing folder. 15:48:57 START on the fallback build: route settled in 2.2 s, no fallback
  marker; `net-watch` `state=ok`.
- 11-14 11:47 cold boot: both Edifiers joined in 5 s; A1 joined after its 6.5 min hold.
- Focused checks 11-14: 31 tests in the three music-output files, 151 in the music and
  operator files, typecheck, build (16:50). The full
  unit suite was last run 11-08 (151 files / 2364 tests); the six `phase4-qa-runner` cases
  still fail intermittently in the first full run after a build and pass alone (TODO).

## Next work / unresolved boundaries

0. After the macOS 27.2.1 upgrade (done 11-14 18:13; music route, Airfoil permission, TV
   display match, `net-watch` and the board adb daemon checked): still to confirm at the Neo are
   that no Stream Deck profile is marked default and the main keys show, and a conversation
   (microphone, camera markers). A1 is silent for 6.5 min after a reboot by design.
0a. A1 (above): owner checks A1's charger and cable and its auto-sleep setting (battery fell
   from 100% to off in ~10 h and reads 30% at each return);
   a marker when a Bluetooth speaker drops is still missing.
0b. Camera: photo-reference Conversation and Studio runs with consenting people, one and
   several in view (the several-people cut is deployed but proven only by tests).
1. VIDEO LOOP start sound (11-14, above): the owner's 12-06 description (quiet music, then all
   speakers) is the Edifier fault fixed on 12-06. Whether the Jabra also leads the others by
   ~1 s in the first seconds is still unmeasured (needs a non-Jabra microphone); ask only if
   the owner still hears a short sound first. The dark TV item stays.
1a. Speakers after 12-06: owner listens to a few real key starts; if an Edifier is ever late
   again read `MUSIC_OUTPUT` for `_start_wait_expired` / `_partial` and what ended its session
   (Airfoil relaunch, power, network). Optional: an acoustic sync measurement after the
   sessions have been up for days (loud chirps, owner's go-ahead).
2. Owner, at the Neo: on the Music page press VOL− quickly several times and use the Mac
   (switch apps): the page must stay; MUSIC LOOP or the folder key again must not restart the song.
3. Owner go-ahead for a simulated-fault test (temporary firewall rule dropping incoming group
   traffic on Wi-Fi): proves the Edifier fallback and whether playback survives the fault.
4. Wi-Fi (owner decision): `net-watch.log` shows 17 group-traffic faults since 11-21, each
   after two roams 10 minutes apart (every 4–5 h), healed only while the app is stopped.
   Prevention is a wired LAN port for the Mac (a second adapter; the built-in port is the TV
   board link) or leaving the 6 GHz multi-link network.
5. Owner, in the room at real volume: an online song and a loop on every speaker, the second
   Edifier included (no voice wake while music plays; use STOP); music during a conversation
   comes only from A1 and the Edifiers.
6. Owner, physical (carried from 11-01): press each Neo key once, including the Playback page;
   the USB camera has now passed the HD soak and recovery checks above.
7. Open items in [TODO](../../TODO.md), notably "Online songs" and "Airfoil sync".
