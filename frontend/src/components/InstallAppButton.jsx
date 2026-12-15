import { useEffect, useState } from 'react'

function isStandaloneApp() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.navigator.standalone === true
  )
}

function InstallAppButton() {
  const [installPrompt, setInstallPrompt] = useState(null)
  const [installed, setInstalled] = useState(() => isStandaloneApp())

  useEffect(() => {
    function handleBeforeInstallPrompt(event) {
      event.preventDefault()
      if (!isStandaloneApp()) setInstallPrompt(event)
    }

    function handleInstalled() {
      setInstalled(true)
      setInstallPrompt(null)
    }

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
    window.addEventListener('appinstalled', handleInstalled)

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt)
      window.removeEventListener('appinstalled', handleInstalled)
    }
  }, [])

  async function installApp() {
    if (!installPrompt) return
    try {
      await installPrompt.prompt()
      const choice = await installPrompt.userChoice
      if (choice?.outcome === 'accepted') setInstalled(true)
    } catch (error) {
      console.error('Could not show the app install prompt:', error.message)
    } finally {
      setInstallPrompt(null)
    }
  }

  if (installed || !installPrompt) return null

  return (
    <button
      className="button button--outline button--small install-app-button"
      onClick={installApp}
      type="button"
    >
      <span aria-hidden="true">↓</span> Install App
    </button>
  )
}

export default InstallAppButton
