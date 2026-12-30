import { useLayoutEffect, useRef, type DragEvent, type ReactNode } from 'react'

// Only the brief composer accepts files. A miss mustn't open a file over the workspace.
function rejectFiles(e: DragEvent) {
  if (e.defaultPrevented || !e.dataTransfer.types.includes('Files')) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'none'
}

export function QuickDialog({
  className,
  label,
  brand,
  closeLabel,
  close,
  busy,
  children,
}: {
  className: string
  label: string
  brand: string
  closeLabel: string
  close: () => void
  busy?: boolean
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const fromBackdrop = useRef(false)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={'quick-dialog ' + className}
      aria-label={label}
      aria-description={brand}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return
        if (busy) e.preventDefault()
        else close()
      }}
      onPointerDown={(e) => {
        fromBackdrop.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        if (!busy && fromBackdrop.current && e.target === e.currentTarget) close()
      }}
      onDragOver={rejectFiles}
      onDrop={rejectFiles}
    >
      {children}
      {/* Screen reader users can dismiss without finding the backdrop or a keyboard. */}
      <button type="button" className="sr" tabIndex={-1} disabled={busy} onClick={close}>
        {closeLabel}
      </button>
    </dialog>
  )
}
