import Loading from './Loading'
import { lazyView } from './LoadFailure'
import '@fontsource/instrument-serif'
import '@fontsource-variable/instrument-sans'
import '@fontsource-variable/inter'
import { Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import './style.css'
import App from './App'
import './select.css'
const ConnectAgent = lazyView('agent setup', () => import('./cloud/ConnectAgent'))
const connection = new URLSearchParams(location.search).get('connect')
createRoot(document.getElementById('root')!).render(
  connection ? (
    <Suspense fallback={<Loading />}>
      <ConnectAgent id={connection} />
    </Suspense>
  ) : (
    <App />
  ),
)
