import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerMessagingServiceWorker } from './firebase'
import './index.css'
import App from './App.jsx'

if ('serviceWorker' in navigator) {
  registerMessagingServiceWorker().catch((error) => {
    console.error('Could not register the app service worker:', error.message)
  })
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
