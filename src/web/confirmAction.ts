// Use the browser's modal stack so confirmations also work above an open editor.
// Only the named action can resolve true. Escape, navigation and dismissal cancel.
export function confirmAction(
  title: string,
  detail: string,
  action: string,
  destructive = true,
): Promise<boolean> {
  if (document.querySelector('.action-confirm[open]')) return Promise.resolve(false)
  const dialog = document.createElement('dialog')
  dialog.className = 'action-confirm'
  const heading = document.createElement('h2')
  heading.id = 'action-confirm-title'
  heading.textContent = title
  const message = document.createElement('p')
  message.id = 'action-confirm-detail'
  message.textContent = detail
  dialog.setAttribute('aria-labelledby', heading.id)
  dialog.setAttribute('aria-describedby', message.id)
  const buttons = document.createElement('div')
  buttons.className = 'row'
  const cancel = document.createElement('button')
  cancel.type = 'button'
  cancel.className = 'btn'
  cancel.textContent = 'Cancel'
  cancel.autofocus = true
  const accept = document.createElement('button')
  accept.type = 'button'
  accept.className = destructive ? 'btn destructive' : 'btn primary'
  accept.textContent = action
  buttons.append(cancel, accept)
  dialog.append(heading, message, buttons)
  document.body.append(dialog)
  return new Promise((resolve) => {
    const dismiss = () => dialog.close()
    cancel.onclick = dismiss
    accept.onclick = () => dialog.close('accept')
    dialog.onkeydown = (event) => event.stopPropagation()
    dialog.onclick = (event) => {
      if (event.target !== dialog) return
      const box = dialog.getBoundingClientRect()
      if (
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      )
        dismiss()
    }
    window.addEventListener('popstate', dismiss)
    dialog.onclose = () => {
      window.removeEventListener('popstate', dismiss)
      dialog.remove()
      resolve(dialog.returnValue === 'accept')
    }
    dialog.showModal()
  })
}

export const discardChanges = (detail = 'Your unsaved edits will be lost.') =>
  confirmAction('Discard changes?', detail, 'Discard changes')
