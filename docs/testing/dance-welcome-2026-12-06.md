# Dance: welcome said twice, Raven still at the start — 2026-12-06

Owner, after pressing DANCE FLOOR at 14:30: Raven "said ready to party 2 times and also it did
not start moving after a few seconds after music". Go-ahead: "both, movement fix and recorded
welcome clip", tests at 1% volume. Metadata only.

## Causes (neither from the 12-06 audit commit; Dance code unchanged since 10-30/10-31)

| Symptom | Cause | Evidence |
| --- | --- | --- |
| Line said twice | The voice model repeated the line inside its one reply. The request already says to say only the exact text. | One client secret, one cue, and a cue is sent once (`pumpSpeech`); only the effects graph reaches a speaker (the WebRTC element is muted). Welcome 8.4 s against 6.7 s on 12-05. Nothing about the spoken words is logged, so this is inferred, not observed. |
| Still for about 4 s | Raven moves only on detected beats, and the saved analysis of the venue track has its first beat at 4.1 s. A track's first seconds have half an analysis window (±4 s), so beats there rarely reach confidence. | `dance-analysis-v1`: 0 beats before 4101 ms, then 469 ms apart; file dated 10-30. |

## Change

- `src/main/dance-beats.ts` `fillOpening`: the first detected beat's grid is continued
  backwards for at most 8 s (one analysis window). Loudness still scales the gesture. Beat
  indexes move by one whole gesture cycle (48), so every detected beat keeps its gesture.
  Applied when a Start loads the analysis; saved analysis files are unchanged.
- Welcome ([ruling](../../DECISIONS.md)): `src/shared/dance-welcome-clip.ts`,
  `src/main/dance-welcome-clip.ts`, `src/renderer/mirror/dance-welcome-recorder.ts`,
  `DanceFloor.tsx`. Main keeps one clip in `dance-welcome-v1/`, named by a hash of the line,
  language, voice model, voice, speed, persona and prompt. With a clip, Dance plays it through
  the usual voice effects: no provider call. Without one, the renderer records up to three
  takes without sound and keeps the first whose transcript equals the line; no exact take
  means no welcome on that start (`dance_welcome_inexact`) and another try on the next.

## Checks (1% volume; levels and the Dance volume setting restored and read back)

- Unit: `dance-welcome-clip.test.ts` 6 and `dance-floor.test.ts` 10 (opening fill on the venue
  track's numbers; clip format, store and the exactness check, including the doubled line).
  Typecheck, build. Full `npm test`: see PROGRESS.
- `--dance-floor` Electron QA, 1 of 1 passed, 16 checks: first welcome recorded
  (`dance_welcome_recording`, `dance_welcome_clip_saved bytes=86626`, 7.0 s), the later one
  replayed in 1.5 s; new step `dance_opening_follows_beat` first synchronized sample at
  196 ms; beat sync p95 8 ms.
- Production app, real persona, two starts (Dance volume set to 1% for the test):

| Start | Markers | Outputs ready → welcome finished |
| --- | --- | --- |
| 1 | `dance_welcome_recording`, `dance_welcome_clip_saved bytes=117152` (1.22 s of audio, 0.23 s of it padding) | 7.6 s |
| 2 | none: the clip was replayed | 2.8 s (12-05: 6.7 s, 14:30 today: 8.4 s) |

Not done:
- Nobody listened: that the clip holds the line once rests on the transcript check and its
  length. The owner's first Dance start is the listening test.
- The inexact-take path (retry, then no welcome) ran in unit tests only; the model was exact
  on the first take 2 of 2 times.
- The opening on the venue track was not watched; the unit test uses its beat numbers, and QA
  measured its own tracks.

## Risk kept

- In an opening with no rhythm at all, Raven nods on the coming beat's tempo for up to 8 s.
- A wrong clip would repeat at every start until the line, voice or persona changes. Deleting
  `dance-welcome-v1/` records a new one at the next Dance start.
