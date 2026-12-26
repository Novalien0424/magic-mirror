// Transient gaze boxes and requested JPEG frames. No recognition or disk storage.
// stdout is a private pipe to Electron Main, never a log file.
import AVFoundation
import Foundation
import Vision
import CoreImage
import CoreAudio
import Darwin

setvbuf(stdout, nil, _IOLBF, 0)
let parentPID = getppid()

// Highest advertised pixel count within the snapshot limit first (owner 11-15:
// the best the camera offers, no fixed size required); then the supported rate
// endpoint nearest 5 FPS. Prefer native NV12 only after resolution and rate agree.
// Keep the limit aligned with shared/camera-tracking.ts; snapshots are never resized.
func preferredCameraMode(_ modes: [(Int32, Int32, UInt32, Double)]) -> (Int32, Int32, UInt32, Double)? {
    modes.filter { $0.0 > 0 && $0.1 > 0 && $0.0 <= 1920 && $0.1 <= 1920
        && Int64($0.0) * Int64($0.1) <= 1920 * 1080 && $0.3.isFinite && $0.3 > 0 }.sorted { a, b in
        let aPixels = Int64(a.0) * Int64(a.1), bPixels = Int64(b.0) * Int64(b.1)
        if aPixels != bPixels { return aPixels > bPixels }
        if abs(a.3 - 5) != abs(b.3 - 5) { return abs(a.3 - 5) < abs(b.3 - 5) }
        if a.3 != b.3 { return a.3 < b.3 }
        let aNative = a.2 == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        let bNative = b.2 == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        if aNative != bNative { return aNative }
        return a.0 > b.0
    }.first
}

// The one resolution check: the camera must deliver the mode that was selected
// (11-14: one format reported 1080p and delivered 96x96).
func cameraFrameDimensionsMatch(_ width: Int, _ height: Int, _ inputWidth: Int, _ inputHeight: Int,
                                _ expectedWidth: Int, _ expectedHeight: Int) -> Bool {
    width == expectedWidth && height == expectedHeight && inputWidth == expectedWidth && inputHeight == expectedHeight
}

final class CameraTracker: NSObject, AVCaptureVideoDataOutputSampleBufferDelegate {
    let queue = DispatchQueue(label: "com.magicmirror.camera", qos: .utility)
    let visionQueue = DispatchQueue(label: "com.magicmirror.camera.vision", qos: .utility)
    var session: AVCaptureSession?
    var deviceID: String?
    var lastFrame = ProcessInfo.processInfo.systemUptime
    var lastDetection = 0.0
    var lastFrameReceipt = 0.0
    var detectionPending = false
    var captureGeneration = 0
    var lastFace = ProcessInfo.processInfo.systemUptime
    var lastReason = ""
    var stopping = false
    var timer: DispatchSourceTimer?
    var captureRequest: (id: Int, preview: Bool)?
    var waitingForRecovery = false
    var reopenAfter = 0.0
    // Isolated native QA can withhold frames once to exercise the real reset.
    var qaStallOnce = CommandLine.arguments.contains("--qa-stall-once")
    var qaStallAfter: Double?
    var qaStallReported = false
    let qaDeliveryOnly = CommandLine.arguments.contains("--qa-delivery-only")
    let qaObserve = CommandLine.arguments.contains("--qa-observe")
    let qaMode = CommandLine.arguments.first(where: { $0.hasPrefix("--qa-mode=") })?.split(separator: "=").last.map(String.init)
    var qaInputWidth = 0, qaInputHeight = 0
    var qaInputPixelFormat: UInt32 = 0
    var qaFrameDuration = 0.0
    var qaSequence = 0
    var lastSourceTime = CMTime.invalid
    var captureWidth = 0, captureHeight = 0, captureInputWidth = 0, captureInputHeight = 0
    var reportedDrops = Set<String>()
    let imageContext = CIContext(options: [.cacheIntermediates: false])
    // Empty selector means the sole external USB video device, never an arbitrary first camera.
    let needle = CommandLine.arguments.dropFirst().first(where: { !$0.hasPrefix("--") }) ?? ""

    func candidates() -> [AVCaptureDevice] {
        AVCaptureDevice.DiscoverySession(deviceTypes: [.external],
            mediaType: .video, position: .unspecified).devices.filter {
            $0.transportType == Int32(kAudioDeviceTransportTypeUSB)
                && (needle.isEmpty || $0.localizedName.localizedCaseInsensitiveContains(needle))
        }
    }

    func selected(_ devices: [AVCaptureDevice]) -> AVCaptureDevice? {
        guard devices.count == 1 else { return nil }
        return devices[0]
    }

    func emit(_ value: [String: Any]) {
        guard let bytes = try? JSONSerialization.data(withJSONObject: value),
              let line = String(data: bytes, encoding: .utf8) else { return }
        print(line)
    }

    func status(_ reason: String, ready: Bool = false) {
        guard lastReason != reason else { return }
        lastReason = reason
        emit(["type": "status", "status": ready ? "ready" : "degraded", "reason": reason])
    }

    func start() {
        // Commands and JPEG replies stay in private pipes, never files or logs.
        // Main holds stdin open for this helper's lifetime; EOF means Main is
        // gone. The reader thread bounds exit even if the capture queue is wedged.
        Thread {
            while let line = readLine() {
                guard line.utf8.count < 256, let bytes = line.data(using: .utf8),
                      let command = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any] else { continue }
                if let type = command["type"] as? String, type == "capture" || type == "preview", let id = command["id"] as? Int, command.count == 2 {
                    self.queue.async { if !self.stopping { self.captureRequest = (id, type == "preview") } }
                } else if command["type"] as? String == "reset_usb", command.count == 1 {
                    self.queue.async { self.resetUSB() }
                }
            }
            self.queue.async { self.shutdown(); exit(0) }
            Thread.sleep(forTimeInterval: 2)
            _exit(0)
        }.start()
        NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasConnectedNotification,
            object: nil, queue: nil) { [weak self] _ in self?.queue.async {
                self?.waitingForRecovery = false; self?.reconcile()
            } }
        NotificationCenter.default.addObserver(forName: AVCaptureDevice.wasDisconnectedNotification,
            object: nil, queue: nil) { [weak self] _ in self?.queue.async { self?.reconcile() } }
        NotificationCenter.default.addObserver(forName: AVCaptureSession.runtimeErrorNotification,
            object: nil, queue: nil) { [weak self] _ in self?.queue.async {
                self?.status("camera_capture_failed")
            } }
        queue.async {
            if CommandLine.arguments.contains("--reset-usb-first") { self.resetUSB() }
            else { self.reconcile() }
        }
        let ticker = DispatchSource.makeTimerSource(queue: queue)
        ticker.schedule(deadline: .now() + 2, repeating: 2)
        ticker.setEventHandler { [weak self] in
            guard let self else { return }
            if getppid() != parentPID { self.shutdown(); exit(0) }
            self.emit(["type": "heartbeat"])
            self.reconcile()
        }
        timer = ticker
        ticker.resume()
    }

    func shutdown() {
        stopping = true
        timer?.cancel()
        releaseCapture()
    }

    func releaseCapture() {
        captureGeneration += 1
        lastSourceTime = .invalid
        captureWidth = 0; captureHeight = 0; captureInputWidth = 0; captureInputHeight = 0
        captureRequest = nil
        autoreleasepool {
            session?.outputs.forEach { ($0 as? AVCaptureVideoDataOutput)?.setSampleBufferDelegate(nil, queue: nil) }
            session?.stopRunning()
            session = nil
        }
    }

    func resetUSB() {
        guard !stopping else { return }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
            status("camera_permission_denied"); return
        }
        // AVFoundation's USB ID encodes location/vendor/product. Cross-check all
        // three against exactly one IOKit device; never reset by a name substring.
        var id = deviceID
        if id == nil {
            let devices = candidates()
            // A replacement has no selected capture device yet. Refuse to
            // guess between identically named cameras before touching USB.
            guard devices.count == 1 else {
                status(devices.isEmpty ? "camera_device_absent" : "camera_usb_reset_ambiguous"); return
            }
            id = devices[0].uniqueID
        }
        guard let id, id.hasPrefix("0x"), let packed = UInt64(id.dropFirst(2), radix: 16) else {
            status("camera_usb_reset_unsupported"); return
        }
        status("camera_usb_reset_releasing")
        releaseCapture()
        deviceID = nil
        waitingForRecovery = true
        status("camera_usb_resetting")
        let result = mirror_camera_usb_reset(UInt32(truncatingIfNeeded: packed >> 32),
            UInt16(truncatingIfNeeded: packed >> 16), UInt16(truncatingIfNeeded: packed))
        let reasons = ["camera_usb_reset_complete", "camera_usb_reset_device_absent",
            "camera_usb_reset_ambiguous", "camera_usb_reset_access_failed",
            "camera_usb_reset_open_failed", "camera_usb_reset_failed"]
        status(reasons.indices.contains(Int(result)) ? reasons[Int(result)] : "camera_usb_reset_failed")
        if result == 0 {
            qaStallOnce = false
            waitingForRecovery = false
            reopenAfter = ProcessInfo.processInfo.systemUptime + 2
            // Reopen as soon as the re-enumeration grace ends, rather than
            // waiting up to another two seconds for the periodic watchdog.
            queue.asyncAfter(deadline: .now() + 2) { [weak self] in self?.reconcile() }
        }
    }

    func reconcile() {
        guard !stopping else { return }
        guard ProcessInfo.processInfo.systemUptime >= reopenAfter else { return }
        guard AVCaptureDevice.authorizationStatus(for: .video) == .authorized else {
            session?.stopRunning(); session = nil; deviceID = nil
            status("camera_permission_denied")
            return
        }
        let devices = candidates()
        guard let device = selected(devices) else {
            releaseCapture(); deviceID = nil
            status(devices.isEmpty ? "camera_device_absent" : "camera_device_ambiguous")
            return
        }
        if waitingForRecovery { return }
        if session?.isRunning == true && deviceID == device.uniqueID
            && ProcessInfo.processInfo.systemUptime - lastFrame < 6 { return }
        if session != nil {
            releaseCapture()
            waitingForRecovery = true
            status("camera_frames_missing")
            return
        }
        deviceID = device.uniqueID
        // Private Main pipe only: selected name protects its composite microphone from reset.
        emit(["type": "device", "name": device.localizedName])
        do {
            let next = AVCaptureSession()
            next.beginConfiguration()
            let defaultPreset = qaObserve && CommandLine.arguments.contains("--qa-default-preset")
            let hdPreset = qaObserve && CommandLine.arguments.contains("--qa-hd-preset")
            if hdPreset && next.canSetSessionPreset(.hd1280x720) { next.sessionPreset = .hd1280x720 }
            else if !defaultPreset && next.canSetSessionPreset(.vga640x480) { next.sessionPreset = .vga640x480 }
            let input = try AVCaptureDeviceInput(device: device)
            let output = AVCaptureVideoDataOutput()
            output.alwaysDiscardsLateVideoFrames = true
            output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String:
                qaObserve && CommandLine.arguments.contains("--qa-native-output")
                    ? kCVPixelFormatType_422YpCbCr8_yuvs : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange]
            output.setSampleBufferDelegate(self, queue: queue)
            guard next.canAddInput(input), next.canAddOutput(output) else {
                next.commitConfiguration(); status("camera_configuration_failed"); return
            }
            next.addInput(input); next.addOutput(output)
            // On macOS the session can overwrite activeFormat at commit/start.
            // Keep the device configuration lock through both operations, then
            // release it immediately once the stream has started.
            try device.lockForConfiguration()
            var deviceLocked = true
            defer { if deviceLocked { device.unlockForConfiguration() } }
            // Choose a format actually advertised by this UVC camera. Some
            // drivers reject the preset's inferred format during StartStream.
            let modes: [String: (Int32, Int32, UInt32, Double)] = [
                "low5": (320, 240, kCVPixelFormatType_422YpCbCr8_yuvs, 5),
                "low15": (320, 240, kCVPixelFormatType_422YpCbCr8_yuvs, 15),
                "vga5": (640, 480, kCVPixelFormatType_422YpCbCr8_yuvs, 5),
                "vga15": (640, 480, kCVPixelFormatType_422YpCbCr8_yuvs, 15),
                "mjpeg720": (1280, 720, kCVPixelFormatType_422YpCbCr8, 15),
                "mjpeg7205": (1280, 720, kCVPixelFormatType_422YpCbCr8, 5),
                "nv12720": (1280, 720, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, 15),
                "mjpeg1080": (1920, 1080, kCVPixelFormatType_422YpCbCr8, 15),
                "mjpeg10805": (1920, 1080, kCVPixelFormatType_422YpCbCr8, 5),
                "nv1210805": (1920, 1080, kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange, 5),
                "yuy210805": (1920, 1080, kCVPixelFormatType_422YpCbCr8_yuvs, 5),
                "yuy2720": (1280, 720, kCVPixelFormatType_422YpCbCr8_yuvs, 5)
            ]
            // Owner's temporary low-bandwidth mode: the smallest advertised
            // frame, then its slowest advertised rate. Never invent a rate.
            let smallest = device.formats.min {
                let a = CMVideoFormatDescriptionGetDimensions($0.formatDescription)
                let b = CMVideoFormatDescriptionGetDimensions($1.formatDescription)
                if a.width * a.height != b.width * b.height { return a.width * a.height < b.width * b.height }
                return ($0.videoSupportedFrameRateRanges.map(\.minFrameRate).min() ?? .infinity)
                    < ($1.videoSupportedFrameRateRanges.map(\.minFrameRate).min() ?? .infinity)
            }
            let minimum: (Int32, Int32, UInt32, Double)? = smallest.flatMap { format in
                guard let rate = format.videoSupportedFrameRateRanges.map(\.minFrameRate).min() else { return nil }
                let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
                return (size.width, size.height, CMFormatDescriptionGetMediaSubType(format.formatDescription), rate)
            }
            if qaObserve {
                // Complete descriptor inventory lets Main derive its expectation independently
                // from this helper's choice and from active/delivered sample metadata.
                for format in device.formats {
                    guard let rate = format.videoSupportedFrameRateRanges.map(\.minFrameRate).min() else { continue }
                    let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
                    emit(["type": "qa_format", "width": Int(size.width), "height": Int(size.height),
                        "pixelFormat": Int(CMFormatDescriptionGetMediaSubType(format.formatDescription)), "fps": rate])
                }
            }
            let maximum = preferredCameraMode(device.formats.flatMap { format in
                let size = CMVideoFormatDescriptionGetDimensions(format.formatDescription)
                let pixelFormat = CMFormatDescriptionGetMediaSubType(format.formatDescription)
                return format.videoSupportedFrameRateRanges.flatMap { range in
                    [(size.width, size.height, pixelFormat, range.minFrameRate),
                     (size.width, size.height, pixelFormat, range.maxFrameRate)]
                }
            })
            let desired = qaObserve ? qaMode == "minimum" ? minimum : modes[qaMode ?? "vga15"] : maximum
            guard let desired else {
                next.commitConfiguration(); status(qaObserve ? "camera_qa_mode_invalid" : "camera_mode_unsupported"); return
            }
            let configureAfterStart = qaObserve && CommandLine.arguments.contains("--qa-configure-after-start")
            let directRate = qaObserve ? CommandLine.arguments.first(where: { $0.hasPrefix("--qa-rate=") })?
                .split(separator: "=").last.flatMap { Int32($0) } : nil
            var selectedFormat: AVCaptureDevice.Format?
            var selectedDuration: CMTime?
            if !qaObserve || CommandLine.arguments.contains("--qa-output-size") {
                output.videoSettings = [kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                    kCVPixelBufferWidthKey as String: Int(desired.0), kCVPixelBufferHeightKey as String: Int(desired.1)]
            }
            if let format = device.formats.first(where: {
                let size = CMVideoFormatDescriptionGetDimensions($0.formatDescription)
                return size.width == desired.0 && size.height == desired.1
                    && CMFormatDescriptionGetMediaSubType($0.formatDescription)
                        == desired.2
                    && $0.videoSupportedFrameRateRanges.contains {
                        abs($0.minFrameRate - desired.3) < 0.1 || abs($0.maxFrameRate - desired.3) < 0.1
                    }
            }) {
                selectedFormat = format
                if !configureAfterStart { device.activeFormat = format }
                // UVC advertises 15.000015 fps, not exactly 15. Reuse the
                // device's exact duration instead of silently staying at 30 fps
                // or passing an unsupported rounded duration to AVFoundation.
                if let fps = directRate {
                    let attempt = mirror_camera_qa_try_rate(Unmanaged.passUnretained(device).toOpaque(), fps)
                    let minimum = CMTimeGetSeconds(device.activeVideoMinFrameDuration)
                    let maximum = CMTimeGetSeconds(device.activeVideoMaxFrameDuration)
                    let advertised = format.videoSupportedFrameRateRanges.contains {
                        Double(fps) >= $0.minFrameRate - 0.001 && Double(fps) <= $0.maxFrameRate + 0.001
                    }
                    emit(["type": "qa_rate_probe", "fps": Int(fps), "advertised": advertised ? 1 : 0,
                        "minimumResult": Int(attempt.minimumResult), "maximumResult": Int(attempt.maximumResult),
                        "restoreResult": Int(attempt.restoreResult),
                        "minimumSeconds": minimum.isFinite ? minimum : 0,
                        "maximumSeconds": maximum.isFinite ? maximum : 0])
                    if attempt.minimumResult != 0 || attempt.maximumResult != 0 || attempt.restoreResult != 0 {
                        next.commitConfiguration(); status("camera_qa_rate_api_rejected"); return
                    }
                } else if let range = format.videoSupportedFrameRateRanges.first(where: {
                    abs($0.minFrameRate - desired.3) < 0.1 || abs($0.maxFrameRate - desired.3) < 0.1
                }) {
                    let duration = abs(range.minFrameRate - desired.3) < 0.1 ? range.maxFrameDuration : range.minFrameDuration
                    selectedDuration = duration
                    if !configureAfterStart {
                        device.activeVideoMinFrameDuration = duration
                        device.activeVideoMaxFrameDuration = duration
                    }
                } else { next.commitConfiguration(); status("camera_qa_rate_unsupported"); return }
            } else { next.commitConfiguration(); status("camera_qa_format_unsupported"); return }
            if configureAfterStart { device.unlockForConfiguration(); deviceLocked = false }
            next.commitConfiguration()
            session = next; deviceID = device.uniqueID
            captureWidth = Int(desired.0); captureHeight = Int(desired.1)
            lastFrame = ProcessInfo.processInfo.systemUptime
            status("camera_starting")
            next.startRunning()
            if configureAfterStart, let format = selectedFormat, let duration = selectedDuration {
                try device.lockForConfiguration(); deviceLocked = true
                device.activeFormat = format
                device.activeVideoMinFrameDuration = duration
                device.activeVideoMaxFrameDuration = duration
            }
            let activeSize = CMVideoFormatDescriptionGetDimensions(device.activeFormat.formatDescription)
            captureInputWidth = Int(activeSize.width); captureInputHeight = Int(activeSize.height)
            if qaObserve {
                qaInputWidth = captureInputWidth; qaInputHeight = captureInputHeight
                qaInputPixelFormat = CMFormatDescriptionGetMediaSubType(device.activeFormat.formatDescription)
                qaFrameDuration = CMTimeGetSeconds(device.activeVideoMinFrameDuration)
            }
            // Starting a UVC stream may block during warmup. Count the frame
            // deadline from its return, before the queued delivery callbacks.
            lastFrame = ProcessInfo.processInfo.systemUptime
            if !next.isRunning { waitingForRecovery = true; status("camera_stream_not_running") }
        } catch { waitingForRecovery = true; status("camera_open_failed") }
    }

    func captureOutput(_ output: AVCaptureOutput, didDrop sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        guard !stopping else { return }
        let value = CMGetAttachment(sampleBuffer, key: kCMSampleBufferAttachmentKey_DroppedFrameReason,
                                    attachmentModeOut: nil) as? String
        let reason: String
        if value == kCMSampleBufferDroppedFrameReason_FrameWasLate as String { reason = "camera_frame_dropped_late" }
        else if value == kCMSampleBufferDroppedFrameReason_OutOfBuffers as String { reason = "camera_frame_dropped_buffers" }
        else if value == kCMSampleBufferDroppedFrameReason_Discontinuity as String { reason = "camera_frame_dropped_discontinuity" }
        else { reason = "camera_frame_dropped_unknown" }
        // At most one event per reason/worker; no pixels or device identifiers.
        if reportedDrops.insert(reason).inserted {
            emit(["type": "status", "status": "degraded", "reason": reason])
        }
    }

    func captureOutput(_ output: AVCaptureOutput, didOutput sampleBuffer: CMSampleBuffer,
                       from connection: AVCaptureConnection) {
        guard !stopping else { return }
        let now = ProcessInfo.processInfo.systemUptime
        if qaStallOnce {
            // Prove the running-stream deadline, not the separate startup grace.
            if qaStallAfter == nil { qaStallAfter = now + 1 }
            if now >= qaStallAfter! {
                if !qaStallReported { qaStallReported = true; status("camera_qa_frames_halted") }
                return
            }
        }
        // Source freshness applies to production too: repeated callbacks must
        // not keep a frozen stream alive or satisfy a requested snapshot.
        let sourceTime = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        guard sourceTime.isNumeric, !lastSourceTime.isValid || CMTimeCompare(sourceTime, lastSourceTime) > 0 else {
            status(qaDeliveryOnly || qaObserve ? "camera_qa_frame_timestamp_stale" : "camera_frame_timestamp_stale"); return
        }
        lastSourceTime = sourceTime
        if qaObserve, let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) {
            qaSequence += 1
            emit(["type": "qa_sample", "sequence": qaSequence,
                "sourceSeconds": CMTimeGetSeconds(sourceTime),
                "width": CVPixelBufferGetWidth(pixels), "height": CVPixelBufferGetHeight(pixels),
                "pixelFormat": CVPixelBufferGetPixelFormatType(pixels),
                "inputWidth": qaInputWidth, "inputHeight": qaInputHeight,
                "inputPixelFormat": qaInputPixelFormat, "frameDurationSeconds": qaFrameDuration])
        }
        guard let deliveredPixels = CMSampleBufferGetImageBuffer(sampleBuffer),
              cameraFrameDimensionsMatch(CVPixelBufferGetWidth(deliveredPixels), CVPixelBufferGetHeight(deliveredPixels),
                captureInputWidth, captureInputHeight, captureWidth, captureHeight) else {
            status("camera_frame_dimensions_mismatch"); return
        }
        lastFrame = now
        if now - lastFrameReceipt >= 0.5 {
            lastFrameReceipt = now
            emit(["type": "frame"])
        }
        if qaDeliveryOnly { status("camera_qa_delivery_ready", ready: true); return }
        if !stopping, let (id, preview) = captureRequest, let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) {
            captureRequest = nil
            autoreleasepool {
                // Keep these bounds aligned with shared/camera-tracking.ts.
                // Preserve full HD (landscape or portrait), never upscale.
                let maximumDimension = 1920
                let maximumPixels = 1920 * 1080
                let maximumJPEGBytes = 4 * 1024 * 1024
                let maximumMessageBytes = 6 * 1024 * 1024
                let source = CIImage(cvPixelBuffer: pixels)
                let width = Int(source.extent.width), height = Int(source.extent.height)
                guard width > 0, height > 0, width <= maximumDimension, height <= maximumDimension,
                      width * height <= maximumPixels else {
                    status("camera_snapshot_dimensions_invalid"); emit(["type": "snapshot", "id": id]); return
                }
                // Only the display stream may be reduced. Vision and JPEG share the same pixels.
                let reduced = preview && max(width, height) > 960 && width.isMultiple(of: 2) && height.isMultiple(of: 2)
                let image = reduced ? source.transformed(by: CGAffineTransform(scaleX: 0.5, y: 0.5)) : source
                guard let jpeg = imageContext.jpegRepresentation(of: image, colorSpace: CGColorSpaceCreateDeviceRGB(),
                    options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: preview ? 0.78 : 0.95]) else {
                    status("camera_snapshot_encode_failed"); emit(["type": "snapshot", "id": id]); return
                }
                guard jpeg.count <= maximumJPEGBytes else {
                    status("camera_snapshot_jpeg_oversized"); emit(["type": "snapshot", "id": id]); return
                }
                // Avoid escaping base64 slashes, so a bounded JPEG fits the framed pipe limit.
                // Find faces in this exact still, never a previous gaze frame. No recognition or identifiers.
                var snapshot: [String: Any] = ["type": "snapshot", "id": id,
                    "jpeg": jpeg.base64EncodedString(), "width": Int(image.extent.width), "height": Int(image.extent.height)]
                if reduced { snapshot["sourceScale"] = 2 }
                let faces = VNDetectFaceRectanglesRequest()
                if (try? VNImageRequestHandler(ciImage: image, options: [:]).perform([faces])) != nil {
                    snapshot["faceCount"] = min(100, faces.results?.count ?? 0)
                    // Where each clear face is in this still (same confidence as gaze), so Main can
                    // use the nearest person when several are in view. A box cut by the picture's
                    // edge is clipped to it; Main reads an edge-touching box as a partial face.
                    snapshot["faces"] = (faces.results ?? []).filter { $0.confidence >= 0.65 }
                        .sorted { $0.boundingBox.width * $0.boundingBox.height > $1.boundingBox.width * $1.boundingBox.height }
                        .prefix(16).compactMap { face -> [String: Double]? in
                            let box = face.boundingBox.intersection(CGRect(x: 0, y: 0, width: 1, height: 1))
                            guard !box.isNull, box.width > 0, box.height > 0 else { return nil }
                            return ["x": Double(box.minX), "y": Double(1 - box.maxY),
                                    "width": Double(box.width), "height": Double(box.height)]
                        }
                }
                guard let message = try? JSONSerialization.data(withJSONObject: snapshot, options: [.withoutEscapingSlashes]),
                    let line = String(data: message, encoding: .utf8) else {
                    status("camera_snapshot_encode_failed"); emit(["type": "snapshot", "id": id]); return
                }
                guard message.count + 1 <= maximumMessageBytes else {
                    status("camera_snapshot_message_oversized"); emit(["type": "snapshot", "id": id]); return
                }
                print(line)
            }
        }
        // An empty room needs fewer Vision passes. A newly detected face
        // restores normal gaze updates within at most half a second.
        let detectionInterval = now - lastFace >= 60 ? 0.5 : 0.2
        guard !stopping, !detectionPending, now - lastDetection >= detectionInterval,
              let pixels = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
        guard let analysisPixels = copyForAnalysis(pixels) else {
            status("camera_analysis_copy_failed"); return
        }
        lastDetection = now
        detectionPending = true
        let generation = captureGeneration
        // Keep one Vision pass in flight, using owned RAM rather than retaining
        // the driver's reusable capture pool while inference is running.
        visionQueue.async { autoreleasepool {
            let request = VNDetectFaceRectanglesRequest()
            do {
                try VNImageRequestHandler(cvPixelBuffer: analysisPixels, orientation: .up).perform([request])
                let boxes: [[String: Double]] = (request.results ?? [])
                    .filter { $0.confidence >= 0.65 }.prefix(16).map { face in
                        let box = face.boundingBox
                        // Vision uses bottom-left origin. Main receives normalized top-left boxes.
                        return ["x": Double(box.minX), "y": Double(1 - box.maxY),
                                "width": Double(box.width), "height": Double(box.height)]
                    }
                self.queue.async {
                    self.detectionPending = false
                    guard !self.stopping, generation == self.captureGeneration else { return }
                    if !boxes.isEmpty { self.lastFace = now }
                    self.status("camera_tracking_ready", ready: true)
                    self.emit(["type": "faces", "faces": boxes])
                }
            } catch { self.queue.async {
                self.detectionPending = false
                if !self.stopping, generation == self.captureGeneration { self.status("camera_detection_failed") }
            } }
        } }
    }

    func copyForAnalysis(_ source: CVPixelBuffer) -> CVPixelBuffer? {
        var destination: CVPixelBuffer?
        guard CVPixelBufferCreate(kCFAllocatorDefault, CVPixelBufferGetWidth(source), CVPixelBufferGetHeight(source),
            CVPixelBufferGetPixelFormatType(source), nil, &destination) == kCVReturnSuccess,
            let destination else { return nil }
        guard CVPixelBufferLockBaseAddress(source, .readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(source, .readOnly) }
        guard CVPixelBufferLockBaseAddress(destination, []) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(destination, []) }
        let planes = CVPixelBufferGetPlaneCount(source)
        guard planes == CVPixelBufferGetPlaneCount(destination) else { return nil }
        for plane in 0..<max(1, planes) {
            let from = planes == 0 ? CVPixelBufferGetBaseAddress(source) : CVPixelBufferGetBaseAddressOfPlane(source, plane)
            let to = planes == 0 ? CVPixelBufferGetBaseAddress(destination) : CVPixelBufferGetBaseAddressOfPlane(destination, plane)
            let sourceStride = planes == 0 ? CVPixelBufferGetBytesPerRow(source) : CVPixelBufferGetBytesPerRowOfPlane(source, plane)
            let targetStride = planes == 0 ? CVPixelBufferGetBytesPerRow(destination) : CVPixelBufferGetBytesPerRowOfPlane(destination, plane)
            let rows = planes == 0 ? CVPixelBufferGetHeight(source) : CVPixelBufferGetHeightOfPlane(source, plane)
            guard let from, let to else { return nil }
            for row in 0..<rows {
                to.advanced(by: row * targetStride).copyMemory(from: from.advanced(by: row * sourceStride), byteCount: min(sourceStride, targetStride))
            }
        }
        return destination
    }
}

let tracker = CameraTracker()
signal(SIGTERM, SIG_IGN)
signal(SIGINT, SIG_IGN)
let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: tracker.queue)
let interrupt = DispatchSource.makeSignalSource(signal: SIGINT, queue: tracker.queue)
for source in [terminate, interrupt] {
    source.setEventHandler { tracker.shutdown(); exit(0) }
    source.resume()
}
tracker.start()
dispatchMain()
