import { useEffect, useRef, useState } from 'react'
import { selectPhotoFace, selectPhotoSubject } from '../../main/camera/photo-subject'
import type { CameraSnapshot } from '../../shared/camera-tracking'
import type { RealtimeSessionIdentity } from '../../shared/bridge'

export function drawFraming(context: CanvasRenderingContext2D, snapshot: CameraSnapshot): string {
  const { width, height, faces = [] } = snapshot
  const selected = selectPhotoFace(faces)
  if (!selected) return snapshot.faces ? '尚未偵測到清晰人臉' : '無人臉定位資料'
  const crop = selectPhotoSubject(snapshot)?.crop
  context.save()
  if (crop) {
    context.fillStyle = 'rgba(0,0,0,.55)'
    context.beginPath()
    context.rect(0, 0, width, height)
    context.rect(crop.x, crop.y, crop.width, crop.height)
    context.fill('evenodd')
    context.strokeStyle = '#fff'
    context.lineWidth = 4
    context.strokeRect(crop.x, crop.y, crop.width, crop.height)
  }
  for (const face of faces) {
    context.lineWidth = face === selected ? 6 : 3
    context.strokeStyle = face === selected ? '#45ff9e' : '#ffbf45'
    context.strokeRect(face.x * width, face.y * height, face.width * width, face.height * height)
  }
  context.restore()
  const scale = snapshot.sourceScale ?? 1
  return `綠框主角 ${Math.round(selected.width * width * scale)} × ${Math.round(selected.height * height * scale)} px · ${crop ? '白框為取景範圍' : '全幅取景'}`
}

/** Display only. The native tracker owns the USB device and runs near 5 fps. */
export function DeveloperPreview({ identity }: { identity: RealtimeSessionIdentity }): React.JSX.Element {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [framing, setFraming] = useState('')
  const [status, setStatus] = useState<'starting' | 'ready' | 'unavailable'>('starting')
  useEffect(() => {
    const bridge = window.magicMirror
    const target = canvas.current!
    const context = target.getContext('2d')
    let disposed = false
    let timer: number
    let expiry: number
    const unavailable = () => {
      context?.clearRect(0, 0, target.width, target.height)
      setStatus('unavailable')
    }
    async function refresh() {
      const started = performance.now()
      let delay = 500
      try {
        const snapshot = bridge && 'readDeveloperFrame' in bridge && await bridge.readDeveloperFrame(identity)
        if (disposed) return
        if (!snapshot || !context) { unavailable(); return }
        const frame = new Image()
        frame.src = snapshot.dataUrl
        await frame.decode()
        if (disposed) return
        if (frame.width !== snapshot.width || frame.height !== snapshot.height) { unavailable(); return }
        if (target.width !== frame.width || target.height !== frame.height) {
          target.width = frame.width
          target.height = frame.height
        }
        context.drawImage(frame, 0, 0)
        setFraming(drawFraming(context, snapshot))
        setStatus('ready')
        window.clearTimeout(expiry)
        expiry = window.setTimeout(unavailable, 1500)
        delay = Math.max(0, 200 - (performance.now() - started))
      } catch {
        if (!disposed) unavailable()
      } finally {
        if (!disposed) timer = window.setTimeout(refresh, delay)
      }
    }
    expiry = window.setTimeout(unavailable, 1500)
    void refresh()
    return () => {
      disposed = true
      window.clearTimeout(timer)
      window.clearTimeout(expiry)
      target.width = 0
    }
  }, [identity])
  return <section className="developer-preview" data-ready={status === 'ready'} lang="zh-Hant">
    <canvas ref={canvas} aria-label="USB 攝影機即時畫面" />
    <div role="status">工程模式 · USB · 說「退出工程模式」返回<br />
      {status === 'ready' ? framing : status === 'starting' ? '連接攝影機中' : '攝影機暫時無法使用，正在重試'}
    </div>
  </section>
}
