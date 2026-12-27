# Runtime regression checks

Run `npm run test:review` for the [focused suites](../../../../scripts/run-review-regressions.mjs).
They use synthetic data and require no Electron session. Native Swift checks run on macOS.
Keep these cases in the normal full suite as well.

| Area | What to verify |
| --- | --- |
| Wake acquisition and release | A missing acknowledgement retires the worker. Wait for exit before reacquisition. Discard late messages. A throwing stop cannot acknowledge release. |
| Realtime microphone | Disable and stop sender clones before opening another input. Release a late acquisition during shutdown. |
| Music | STOP wins during startup and restart. Bound parallel metadata work and allow the first local track to start before later probes finish. |
| Memory | Match both person and avatar on import status, picker cancellation and cancel. Reject stale UI results. An explicit save reactivates superseded facts. Shared dependencies require one lookup per node per operation, retaining depth and cycle checks. |
| Commands | Quoted Mandarin and English titles cannot trigger playback. Preserve unknown Unicode. Reuse normalized keys within the turn and avoid copying each remaining suffix. |
| Studio | Validate inherited and custom wake phrases on package change at test and publish. Expire missing and unfinished replies. Suppress stale correlations. Time out status reads independently of image work. |
| Camera | Require an exact developer command, current sender and active Magic session. Exit invalidates pending reads. Use reduced preview pixels with original face dimensions. A guest request starts the still directly. Keep full-resolution stills separate, serialize reads, reject stale IDs and verify one capture without a confirmation turn or countdown. Studio retakes keep the question open. |
| Operator start | Read complete marker lines incrementally. Reset on a different process, truncation or replacement. Archive large logs only before a fresh bootstrap. |

For integrated checks, run `npm run typecheck` and `npm test`, then rebuild and verify the stamp.
Run the [isolated modes](modes.md) sequentially under [audio QA](audio-qa.md).
Include profiles, Studio journey, memory, Console, scene playback and operator loop when affected.
The optional native wake replay needs the existing local synthetic fixture and
`MIRROR_WAKE_NATIVE_REPLAY=1`. It cannot establish microphone pickup in the room.
