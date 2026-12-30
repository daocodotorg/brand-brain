// Restore the browser preference before the first paint, including the loader.
try {
  const value = localStorage.getItem('daoco.appearance')
  if (value === 'light' || value === 'dark') document.documentElement.dataset.theme = value
} catch {
  // The system setting still works when local storage is unavailable.
}

// The entry module can't render its own recovery screen if the download fails.
function startupError(event) {
  if (!(event.target instanceof HTMLScriptElement) || event.target.type !== 'module') return
  const root = document.getElementById('root')
  const template = document.getElementById('startup-error')
  if (!root || !template) return
  root.replaceChildren(template.content.cloneNode(true))
  root.querySelector('button').addEventListener('click', () => location.reload())
}
window.addEventListener('error', startupError, true)
window.addEventListener('DOMContentLoaded', () => window.removeEventListener('error', startupError, true))
