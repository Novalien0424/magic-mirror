#!/bin/zsh
# Install the staged "Magic Mirror Music" driver (from build.sh) and restart Core Audio.
# Needs admin: sudo zsh install.sh. Stop Magic Mirror first (STOP): coreaudiod restarts
# drop every open audio stream. Uninstall: sudo rm -rf /Library/Audio/Plug-Ins/HAL/MagicMirrorMusic.driver
# and sudo killall coreaudiod.
set -euo pipefail
[[ $EUID -eq 0 ]] || { print -u2 "run with sudo"; exit 1; }
OPERATOR="${SUDO_USER:?run through sudo from the operator account}"
HOME_DIR=$(dscl . -read "/Users/$OPERATOR" NFSHomeDirectory | awk '{print $2}')
STAGED="$HOME_DIR/Library/Application Support/MagicMirror/ops/music-device/MagicMirrorMusic.driver"
TARGET=/Library/Audio/Plug-Ins/HAL/MagicMirrorMusic.driver
[[ -d "$STAGED" ]] || { print -u2 "no staged driver: run build.sh first"; exit 1; }
if pgrep -f "magic-mirror/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron /Users/" >/dev/null; then
  print -u2 "Magic Mirror is running: press STOP first"; exit 1
fi
codesign --verify "$STAGED"
# CoreAudio device names, one per line. Never system_profiler: it set off HDMI re-plug bursts here (2026-11-14).
WORK=$(mktemp -d); trap 'rm -rf "$WORK"' EXIT
cat > "$WORK/devices.swift" <<'SWIFT'
import CoreAudio
import Foundation
func address(_ selector: AudioObjectPropertySelector) -> AudioObjectPropertyAddress {
  AudioObjectPropertyAddress(mSelector: selector, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
}
var devices = address(kAudioHardwarePropertyDevices), size: UInt32 = 0
guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &devices, 0, nil, &size) == noErr else { exit(1) }
var ids = [AudioDeviceID](repeating: 0, count: Int(size) / MemoryLayout<AudioDeviceID>.size)
guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &devices, 0, nil, &size, &ids) == noErr else { exit(1) }
for id in ids {
  var name = address(kAudioObjectPropertyName), value: Unmanaged<CFString>?, length = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
  if AudioObjectGetPropertyData(id, &name, 0, nil, &length, &value) == noErr, let text = value?.takeRetainedValue() { print(text as String) }
}
SWIFT
/usr/bin/swiftc -O "$WORK/devices.swift" -o "$WORK/devices"
rm -rf "$TARGET"; cp -R "$STAGED" "$TARGET"; chown -R root:wheel "$TARGET"; chmod -R go-w "$TARGET"
killall coreaudiod 2>/dev/null || true
for i in {1..20}; do
  sleep 1
  AUDIO_DEVICES=$'\n'$("$WORK/devices" 2>/dev/null || true)$'\n'
  if [[ "$AUDIO_DEVICES" == *$'\nMagic Mirror Music\n'* && "$AUDIO_DEVICES" == *$'\nMagic Mirror Capture\n'* ]]; then
    print "INSTALLED: Magic Mirror Music and Magic Mirror Capture are present"
    exit 0
  fi
done
print -u2 "driver copied but the playback/capture pair did not appear"; exit 1
