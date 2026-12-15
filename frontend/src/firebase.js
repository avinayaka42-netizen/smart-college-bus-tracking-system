import { initializeApp } from 'firebase/app'
import { getMessaging, getToken, isSupported, onMessage } from 'firebase/messaging'

const apiKey = import.meta.env.VITE_FIREBASE_API_KEY
const vapidKey = import.meta.env.VITE_FIREBASE_VAPID_KEY
const firebaseConfig = {
  apiKey,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
}

export const isFirebasePushConfigured = Boolean(apiKey && vapidKey)
const firebaseApp = isFirebasePushConfigured ? initializeApp(firebaseConfig) : null

export function serviceWorkerUrl() {
  const url = new URL('/firebase-messaging-sw.js', window.location.origin)
  Object.entries(firebaseConfig).forEach(([key, value]) => {
    if (value) url.searchParams.set(key, value)
  })
  return url
}

export async function registerMessagingServiceWorker() {
  if (!('serviceWorker' in navigator)) return null
  return navigator.serviceWorker.register(serviceWorkerUrl().toString())
}

export async function requestFirebasePushToken() {
  if (!firebaseApp) {
    throw new Error('Push alerts are not configured for this deployment.')
  }
  if (!('Notification' in window) || !('serviceWorker' in navigator)) {
    throw new Error('This browser does not support push notifications.')
  }
  if (!(await isSupported())) {
    throw new Error('Push notifications are not supported in this browser.')
  }

  const permission = await Notification.requestPermission()
  if (permission !== 'granted') {
    throw new Error('Allow notifications in your browser to enable push alerts.')
  }

  const messaging = getMessaging(firebaseApp)
  const registration = await registerMessagingServiceWorker()
  const token = await getToken(messaging, {
    vapidKey,
    serviceWorkerRegistration: registration,
  })
  if (!token) throw new Error('Firebase did not return a push token. Please try again.')
  return token
}

export async function listenForForegroundMessages(callback) {
  if (!firebaseApp || !(await isSupported())) return () => {}
  return onMessage(getMessaging(firebaseApp), callback)
}
