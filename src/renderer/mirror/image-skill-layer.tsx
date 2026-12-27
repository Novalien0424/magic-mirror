import { useEffect, useState } from 'react'
import { IMAGE_SKILL, type ImageSkillView } from '../../shared/image-skill'

function MagicPortrait({ view }: { view: ImageSkillView }): React.JSX.Element | null {
  const [imageState, setImageState] = useState<'loading' | 'loaded' | 'failed'>('loading')
  if (imageState === 'failed' || !['painting', 'revising', 'ready'].includes(view.phase)) return null
  if (view.phase === 'ready' && !view.imageUrl) return null
  const revealed = Boolean(view.imageUrl) && imageState === 'loaded'
  const painting = view.phase !== 'ready' || !revealed
  return <section className="image-skill" data-magic="true" data-phase={view.phase} data-revealed={revealed}
    lang={view.language === 'en' ? 'en' : 'zh-Hant'}>
    {view.imageUrl && <div className="image-skill__art" aria-hidden={!revealed}>
      <img src={view.imageUrl} alt={view.language === 'en' ? 'Your wish as a portrait' : '你的願望化成的肖像'} draggable={false}
        decoding="async" onLoad={() => setImageState('loaded')} onError={() => {
          setImageState('failed')
          const bridge = window.magicMirror
          if (bridge && 'reportRealtimeMetadata' in bridge) {
            bridge.reportRealtimeMetadata({ kind: 'session', status: 'degraded', reason: 'image_portrait_decode_failed' })
          }
        }} />
    </div>}
    {painting && <div className="magic-portrait__shimmer" aria-hidden="true" />}
  </section>
}

function ImageSkillControls({ view, onDismiss }: { view: ImageSkillView; onDismiss(): void }): React.JSX.Element {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!view.countdownEndsAt) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 100)
    return () => window.clearInterval(timer)
  }, [view.countdownEndsAt])
  const words = IMAGE_SKILL.screen[view.language]
  return <section className="image-skill" data-phase={view.phase} data-picture={!!view.imageUrl} data-target={view.target} lang={view.language === 'en' ? 'en' : 'zh-Hant'} aria-label="Image creation">
    {view.imageUrl && <div className="image-skill__art"><img src={view.imageUrl} alt={view.language === 'en' ? 'Your generated picture' : '為你創作的圖片'} draggable={false} /></div>}
    <div className="image-skill__status">
      <p role="status">{view.phase === 'consent' && view.target === 'camera' ? IMAGE_SKILL.cameraScreen[view.language] : words[view.phase]}{view.countdownEndsAt ? ` ${Math.max(0, Math.ceil((view.countdownEndsAt - now) / 1000))}` : ''}</p>
      {view.phase === 'consent' && <p className="image-skill__permission">{view.target === 'camera' ? IMAGE_SKILL.cameraConsent[view.language] : IMAGE_SKILL.speech[view.language].consent}</p>}
      <button type="button" onClick={onDismiss}>{view.imageUrl || view.phase === 'failed' ? words.dismiss : words.cancel}</button>
    </div>
  </section>
}

export function ImageSkillLayer({ view, onDismiss }: { view: ImageSkillView | null; onDismiss(): void }): React.JSX.Element | null {
  if (!view) return null
  if (view.magic) return <MagicPortrait key={view.imageUrl ?? view.id} view={view} />
  return <ImageSkillControls view={view} onDismiss={onDismiss} />
}
