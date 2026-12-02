import { memo, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ImageResource } from '../images/imageResourceStore'

const margin = 12

type Props = {
  name: string
  reference?: Extract<ImageResource, { status: 'ready' }>
  compact?: boolean
}

export const SceneReferenceThumbnail = memo(function SceneReferenceThumbnail({ name, reference, compact }: Props) {
  const size = compact ? 32 : 48
  const tile = `order-1 shrink-0 overflow-hidden rounded-md border bg-gray-50 ${compact ? 'size-8' : 'size-12'}`
  const file = reference?.file
  const [src, setSrc] = useState('')
  const [position, setPosition] = useState<{ left: number; top: number; width: number; height: number }>()
  const [failedSrc, setFailedSrc] = useState('')
  const expanded = !!file && !!src && failedSrc !== src && !!position

  useEffect(() => {
    if (!file) return
    const url = URL.createObjectURL(file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [file])

  useEffect(() => {
    if (!expanded) return
    const dismiss = () => setPosition(undefined)
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss() }
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('resize', dismiss)
    window.addEventListener('keydown', escape)
    return () => {
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('resize', dismiss)
      window.removeEventListener('keydown', escape)
    }
  }, [expanded])

  function show(anchor: HTMLButtonElement) {
    const rect = anchor.getBoundingClientRect()
    const { clientWidth, clientHeight } = document.documentElement
    const width = Math.min(420, clientWidth - 2 * margin)
    const height = Math.min(440, clientHeight * 0.55)
    const right = rect.right + margin
    const left = right + width <= clientWidth - margin ? right : rect.left - width - margin
    setPosition({
      left: Math.max(margin, Math.min(left, clientWidth - width - margin)),
      top: Math.max(margin, Math.min(rect.top, clientHeight - height - margin)),
      width, height,
    })
  }

  if (!file || !src || failedSrc === src) return <span aria-hidden="true" className={tile} />

  return (
    <>
      <button type="button" aria-label={`ดูภาพอ้างอิง ${name}`} aria-expanded={expanded}
        className={`${tile} cursor-zoom-in focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600`}
        onPointerEnter={event => { if (event.pointerType !== 'touch') show(event.currentTarget) }}
        onPointerLeave={() => setPosition(undefined)}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(event.currentTarget) }}
        onBlur={() => setPosition(undefined)}
        onClick={event => show(event.currentTarget)}>
        <img src={src} alt="" loading="lazy" decoding="async" width={size} height={size}
          onError={() => { setFailedSrc(src); setPosition(undefined) }}
          className={`h-full w-full ${compact ? 'object-cover object-top' : 'object-contain'}`} />
      </button>
      {expanded && createPortal(
        <div aria-hidden="true" style={position}
          className="pointer-events-none fixed z-50 rounded-lg border border-gray-300 bg-gray-50 p-2 shadow-xl">
          <img src={src} alt="" className="block h-full w-full object-contain" />
        </div>,
        document.body,
      )}
    </>
  )
// Rechecking the workspace returns a fresh File even when the attachment is unchanged.
}, (previous, next) => previous.name === next.name && previous.compact === next.compact &&
  previous.reference?.revision === next.reference?.revision)
