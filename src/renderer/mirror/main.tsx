import '../shared/csp-validation'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from '../shared/ErrorBoundary'
import { App } from './App'
import './styles.css'

const container = document.getElementById('root')
if (container === null) throw new Error('mirror renderer: #root missing from index.html')

// The preload heartbeat cannot see a latched render error, so Main is told to recreate the renderer.
const reportBoundaryFailure = (): void => {
  const bridge = window.magicMirror
  if (bridge && 'reportBoundaryFailure' in bridge) bridge.reportBoundaryFailure?.()
}

createRoot(container).render(
  <StrictMode>
    <ErrorBoundary label="mirror" onFailure={reportBoundaryFailure}>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
