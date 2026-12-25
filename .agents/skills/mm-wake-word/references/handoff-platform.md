# Physical wake RCA and microphone handoff

Inspect the actual input route and loaded implementation; synthetic results do
not establish physical acceptance.

Contents: failed-boundary table and capture/replay method; macOS permission and
QA boundary; mic handoff and sleep; native versions; lessons from dated RCAs.

## Locate the failed boundary

| Boundary | Useful evidence | What it does not establish |
|---|---|---|
| Native capture | Selected input route, mute/gain, increasing blocks, fresh `lastBlockAgeMs`, peak/RMS from the existing owner | An open stream or running process does not prove delivered speech; energy alone does not identify the phrase |
| Permissions | Actual `getMediaAccessStatus('microphone')`, request outcome and launched app/helper identity | A QA helper's assumed `granted` result or silent PCM does not prove OS permission status |
| Acoustic delivery | Output route, stimulus timing, fresh native level change during the stimulus and physical audibility when available | A playback callback does not prove sound reached the microphone; speakerphone echo cancellation remains a hypothesis without comparison evidence |
| Detector | Loaded native module/package, compiled tokens/tuning, match/reset on known RAM-only PCM | One synthetic positive/negative does not establish a physical accuracy rate or explain a missed acoustic attempt |
| Lifecycle/handoff | Worker event, Main acceptance, release acknowledgement, renderer acquisition and session identity | A detector match alone does not prove conversation activation; a failed wake module does not by itself mean Maintenance |

[Capture](../../../../src/main/wake/capture.ts) uses `decibri` at 16 kHz, mono
int16 with DC removal and an 80 Hz high-pass. [Worker](../../../../src/main/wake/worker.ts)
`input_activity` reports blocks and conditioned peak/RMS; [supervisor](../../../../src/main/wake/supervisor.ts)
projects freshness, `waiting`, `silent`, `signal`, `stalled` and recovery. Its
`silent` label is a level threshold, not a TCC verdict. Missing/stale blocks,
fresh low-energy blocks and fresh signal with no match are separate findings.
Use these metadata from the current owner when capture is authorized; a second
diagnostic microphone would change the ownership/device conditions.

For an authorized capture/replay diagnostic, explicitly release that owner before
opening the same capture implementation elsewhere, and close it before restoring
the worker. Keep bounded PCM in RAM, record the capture process, and replay the
identical samples/configuration before changing gain, chunking or keyword bias.
Identical live/replay misses localize the result to the delivered waveform plus
detector configuration; they do not distinguish device DSP, room acoustics,
conversion or model robustness. Clean-source success alone cannot do that either.

Use a second known keyword on the same acoustic route when a phrase keeps
failing: success localizes the failure to phrase-dependent acoustic recognition,
not necessarily a broken keyword compiler. A valid phoneme encoding does not
guarantee robust recognition. Compare stock and instrumented engines with clean
positive controls for each. When testing native-rate capture, wait for delivered
preroll and stream EOF before freezing its PCM; native stop can flush queued
samples. An offline decibri conversion shares the same library as live capture;
an independent converter tests a different boundary. Unhinted cloud ASR is only
an authorized diagnostic, never an implicit wake fallback or proof of correct
capture when the same ASR also misrecognizes the clean source.

For playback interference, distinguish source PCM headroom, OS speaker gain and
captured digital levels. Compare quiet, output-open digital silence, fixed speech
bed and quieter bed; restore any temporary device gain. RMS dBFS is neither SPL
nor simultaneous near/far SNR. A second ASR must pass the quiet acoustic control,
not only clean synthesized PCM, before its misses can localize a detector fault.
Live/reset decoding may retain prior acoustic context unlike fresh-stream replay.
Same-voice TTS over TTS is a stress condition, not human double-talk acceptance.

Installed decibri 5.7.0 captures the device default format and resamples to the
requested format. At Jabra's 32 kHz, `framesPerBuffer: 1600` requests 50 ms native
buffers while reblocking delivered 16 kHz PCM into 100 ms chunks. Read native
`overrunCount` before stop; stop clears it. `backpressure` counts Readable pressure,
not lost samples. Zero counters do not exclude native-to-JS queue latency; compare
sample totals, delivery timing and processing duration as well. These are
[version-specific source findings](https://github.com/decibri/decibri/blob/npm-v5.7.0/crates/decibri/src/microphone.rs),
not permission or human-accuracy evidence.

Check [mic ownership](#mic-handoff-and-sleep) before diagnosing echo. Native wake
does not inherit Realtime's browser AEC. The current capture options enable no
software AEC. Installed decibri 5.7.0 supports `aec: 'tau'` plus `pushAecReference()`, but
without the actual played reference PCM it passes input through unchanged.
Reference delivery must match playback timing, declared rate/channels and capture
dtype, stay in RAM, and stop with the owner. Verify the real playback sink and
compare audible/muted media before attributing a miss to playback interference.
See the [installed contract](../../../../node_modules/decibri/src/decibri.d.ts)
and the follow-up RCA; a keyword threshold change is not echo cancellation.

## macOS permission and QA boundary

[Main](../../../../src/main/index.ts) requests microphone access before native
wake capture. [Permission policy/helper](../../../../src/main/wake/microphone-permission.ts)
uses `needsWakeMicrophonePermission`, covering normal Mac operation and Raven's
`nativeWakeQa`; inspect eligibility for the chosen QA mode.
The helper returns `granted` when `required` is false, without querying TCC.
Real microphone QA must use the production permission/status path, or explicitly
report bypassed coverage as unproven. Synthetic renderer input does not exempt
native wake capture in the same run. See [QA evidence modes](../../mm-ui-qa/references/modes.md).

Check the launched bundle's `NSMicrophoneUsageDescription`, signing/helper
identity and applicable audio-input entitlement when diagnosing packaging or
TCC. Do not assume every launch is attributed to Terminal or to the nearest
signed ancestor. A grant for one launch identity does not establish another's
access. Confirm denial from permission evidence rather than silence, and keep
permission, device, resampling, stalled-delivery and detector failures distinct.
[Electron permission API](https://www.electronjs.org/docs/latest/api/system-preferences#systempreferencesgetmediaaccessstatusmediatype),
[Apple usage description](https://developer.apple.com/documentation/bundleresources/information-property-list/nsmicrophoneusagedescription),
[Apple audio-input entitlement](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.device.audio-input).

## Mic handoff and sleep

Native wake can acquire only in Dormant/OfflineLoop when [Main](../../../../src/main/index.ts)
reports `wakeInputSuspended() === false`. On detection, the worker closes its stream
and confirms release before Main lets Realtime acquire. On the way back, the
renderer must call `track.stop()` on each app-owned mic track before handoff.
SDK `close()` leaves those tracks open even if the device appears available.

**Dormant music keeps the mic released.** For online and local songs or loops,
the [handoff to Dormant](../../../../src/main/ipc.ts) suspends native wake.
An open mic puts the Jabra ~150 ms ahead (owner 2026-11-07).
After the music ends or is stopped, check for fresh worker blocks once eligible.
Physical STOP quits the app, so check on the next eligible start. The
`media_wake_microphone_restored` marker precedes acquisition and cannot prove it.

During Active the worker must not reopen the mic. While media plays, the
Realtime session's final ASR matching the active avatar's wake phrase stops the
media ([session adapter](../../../../src/renderer/realtime/realtime-session-adapter.ts));
it does not start a second wake listener or request sleep.

Sleep is Active-only model intent (`return_to_dormant`), never a wake keyword or
transcript regex. Quoted, negated, hypothetical or incidental mentions should not
sleep; the prompt shapes that rate and real-provider QA measures it. The
application supplies the configured farewell wording. After its playback completes,
Main owns the payload-free transition back to Dormant and checks wake eligibility
before reacquiring.

Unexpected worker exit has one restart in the supervisor; recoverable device
failures have a separate wait/retry path. `setWakeRuntimeStatus` records module
health without changing lifecycle; [boot handoff failures](../../../../src/main/boot.ts)
raise `LOCAL_AUDIO_FAILED`. Do not equate every worker failure with a whole-app
restart or Maintenance. Calibration detection deliberately retains its capture
for measurement, unlike normal wake activation.

## Native versions

[Detector module resolution](../../../../src/main/wake/sherpa-detector.ts)
can select a separate packaged/development score extension before the npm
binding. Check the resolved module and platform binary, not just a package label.
[Upstream issue #3791](https://github.com/k2-fsa/sherpa-onnx/issues/3791) (fixed in
[1.13.5](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v1.13.5)) is a bounded
historical Apple Silicon regression, not the cause of every miss or authority to
change pins.

## Lessons from dated RCAs

- Snapshot polling can miss intermediate scores; observed partial-token maxima
  are not a hard decoder limit.
- Decoder search width is its own control. Wider search recovered misses on
  identical captured PCM without changing tokens, bias or threshold; `WAKE_MAX_ACTIVE_PATHS`
  is 32 on Mac. Inspect the loaded configuration before recommending threshold changes.
- A speakerphone's documented echo cancellation and clean-PCM success do not
  establish human far-field accuracy.
- Jabra's Easy Call Control can set a device call state without owning an audio
  input. During a diagnostic, disable SDK tracking, record the call-state
  transition and restore idle afterward. Measure speech and music beds
  separately: a call-mode music pass does not establish speech-bed performance.
  See the [2026-10-11 comparison](../../../../docs/testing/realtime-field-followup-2026-10-11.md).
- While the Jabra plays a speech bed it cancels that bed but also captures the
  near-end phrase about 6 dB lower; misses follow bed level (0/15 vs 8/9 at
  −20 dB). Software AEC cannot restore suppressed near-end speech. Reproduce
  playback interference in an isolated diagnostic with wake enabled. See the
  [2026-10-14 review](../../../../docs/testing/review-fixes-2026-10-14.md).

Evidence: [2026-10-10 RCA](../../../../docs/testing/wake-spell-rca-2026-10-10.md),
[follow-up](../../../../docs/testing/wake-phrase-rca-2026-10-10.md). These are
dated, route-specific results, not accuracy or false-wake rates.
