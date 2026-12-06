import { EventEmitter } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
const native = vi.hoisted(() => ({ open: vi.fn(), devices: vi.fn() }))
const preferred = vi.hoisted(() => ({ inputLabel: '' }))
vi.mock('decibri', () => ({ Microphone: native }))
vi.mock('../../../src/main/audio-preferences', () => ({ getAudioPreferences: () => ({ reason: 'audio_devices_ready',
  preferences: { inputId: preferred.inputLabel ? 'preferred' : '', inputLabel: preferred.inputLabel, outputId: '' } }) }))
import { openWakeCapture, wakeMicrophoneFailureReason } from '../../../src/main/wake/capture'
import { startWakeWorker } from '../../../src/main/wake/worker'
import { createWakeSupervisor, type WakeWorkerChild } from '../../../src/main/wake/supervisor'

describe('wake native capture boundary', () => {
  beforeEach(() => vi.clearAllMocks())
  afterEach(() => { vi.useRealTimers(); preferred.inputLabel = '' })

  it('reports a missing preferred microphone as an unavailable device without opening another input', async () => {
    native.devices.mockReturnValue([{ name: 'MacBook Pro Microphone', id: 'builtin', index: 0 }])
    const error = await openWakeCapture({ inputLabel: 'Jabra Speak2 75', onSamples: vi.fn(), onError: vi.fn() })
      .then(() => null, (reason: unknown) => reason)
    expect(wakeMicrophoneFailureReason(error)).toBe('wake_microphone_selection_unavailable')
    expect(native.open).not.toHaveBeenCalled()
  })

  it('keeps retrying a missing preferred microphone through the real worker and listens when it returns', async () => {
    vi.useFakeTimers()
    preferred.inputLabel = 'Jabra Speak2 75'
    let devices = [{ name: 'MacBook Pro Microphone', id: 'builtin', index: 0 }]
    native.devices.mockImplementation(() => devices)
    const stream = Object.assign(new EventEmitter(), { overrunCount: 0, stop: vi.fn() })
    native.open.mockResolvedValue(stream)
    const spawn = vi.fn((): WakeWorkerChild => {
      const listeners: Record<'message' | 'exit', Array<(value: unknown) => void>> = { message: [], exit: [] }
      let receive!: (event: { readonly data: unknown }) => void
      let alive = true
      startWakeWorker({ postMessage: outcome => { if (alive) queueMicrotask(() => listeners.message.forEach(listener => listener(outcome))) },
        on: (_, listener) => { receive = listener } },
      { createDetector: () => ({ sampleRateHz: 16000, process: () => ({ status: 'listening' }), reset() {}, close() {} }) })
      return {
        postMessage: command => { if (alive) queueMicrotask(() => receive({ data: command })) },
        on: (event, listener) => { listeners[event].push(listener) },
        kill: () => { if (alive) { alive = false; setTimeout(() => listeners.exit.forEach(listener => listener(1)), 10) } },
      }
    })
    const supervisor = createWakeSupervisor({ spawn, onWake() {} })
    expect((await supervisor.start({ package: { packageId: 'magic-mirror-zh-test-v1', engine: 'sherpa', engineVersion: '1.13.6',
      modelVersion: 'test-v1', phrase: '魔鏡阿魔鏡', sampleRateHz: 16_000, artifactPaths: {}, tuning: {} } })).status).toBe('success')
    expect(await supervisor.acquire()).toEqual({ status: 'failed', reason: 'wake_microphone_selection_unavailable' })
    await vi.advanceTimersByTimeAsync(10)
    expect(supervisor.snapshot()).toMatchObject({ status: 'failed', reason: 'wake_microphone_waiting_for_device' })
    expect(supervisor.microphoneUnowned()).toBe(true)
    await vi.advanceTimersByTimeAsync(10_010)
    expect(spawn).toHaveBeenCalledTimes(2)
    expect(supervisor.snapshot()).toMatchObject({ status: 'failed', reason: 'wake_microphone_waiting_for_device' })
    expect(native.open).not.toHaveBeenCalled()
    devices = [...devices, { name: 'Jabra Speak2 75', id: 'jabra', index: 1 }]
    await vi.advanceTimersByTimeAsync(10_010)
    expect(spawn).toHaveBeenCalledTimes(3)
    expect(native.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ device: { id: 'jabra' } }))
    expect(supervisor.snapshot().status).toBe('acquiring')
    stream.emit('data', Buffer.alloc(3200))
    await vi.advanceTimersByTimeAsync(0)
    expect(supervisor.snapshot()).toMatchObject({ status: 'listening', restartCount: 0 })
    const stopped = supervisor.shutdown()
    await vi.advanceTimersByTimeAsync(10)
    expect((await stopped).status).toBe('success')
    expect(stream.stop).toHaveBeenCalledOnce()
  })

  it('reads native drop counters before stream release without retaining audio', async () => {
    const stream = Object.assign(new EventEmitter(), { overrunCount: 0, stop: vi.fn(() => { stream.overrunCount = 0 }) })
    native.open.mockResolvedValue(stream)
    const capture = await openWakeCapture({ onSamples: vi.fn(), onError: vi.fn() })
    stream.overrunCount = 2
    stream.emit('backpressure')
    expect(capture.statistics?.()).toEqual({ overruns: 2, backpressure: 1 })
    capture.stop()
    expect(capture.statistics?.()).toEqual({ overruns: 0, backpressure: 1 })
  })

  it('preserves allowlisted device failures without forwarding arbitrary error content', async () => {
    const stream = Object.assign(new EventEmitter(), { stop: vi.fn() })
    native.open.mockResolvedValue(stream)
    const onError = vi.fn()
    await openWakeCapture({ onSamples: vi.fn(), onError })
    stream.emit('error', Object.assign(new Error('private device details'), { code: 'DEVICE_FAILED' }))
    stream.emit('close')
    expect(onError).toHaveBeenCalledExactlyOnceWith('wake_microphone_device_failed')
  })

  it('reports unexpected stream end and ignores expected close after stop', async () => {
    const stream = Object.assign(new EventEmitter(), { stop: vi.fn(() => stream.emit('close')) })
    native.open.mockResolvedValue(stream)
    const onError = vi.fn()
    const capture = await openWakeCapture({ onSamples: vi.fn(), onError })
    capture.stop()
    expect(onError).not.toHaveBeenCalled()
    const second = await openWakeCapture({ onSamples: vi.fn(), onError })
    stream.emit('end')
    expect(onError).toHaveBeenCalledExactlyOnceWith('wake_microphone_stream_closed')
    second.stop()
  })

  it('reports malformed PCM separately and stops delivering after closure', async () => {
    const stream = Object.assign(new EventEmitter(), { stop: vi.fn() })
    native.open.mockResolvedValue(stream)
    const onError = vi.fn()
    const onSamples = vi.fn()
    const capture = await openWakeCapture({ onSamples, onError })
    stream.emit('data', Buffer.from([1]))
    expect(onError).toHaveBeenCalledExactlyOnceWith('wake_microphone_invalid_pcm')
    capture.stop()
    stream.emit('data', Buffer.from([1, 0]))
    expect(onSamples).not.toHaveBeenCalled()
  })
})
