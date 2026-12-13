import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'

function getReadStorageKey(userId, userRole) {
  return userId === undefined || userId === null
    ? null
    : `smart_bus_read_notifications_${userId}_${userRole || 'user'}`
}

function loadReadNotificationIds(storageKey) {
  if (!storageKey) return new Set()

  try {
    const storedIds = JSON.parse(localStorage.getItem(storageKey) || '[]')
    if (!Array.isArray(storedIds)) {
      throw new TypeError('Stored notification read state must be an array')
    }
    return new Set(storedIds.map(String))
  } catch (error) {
    console.error('Could not load read notification state:', error.message)
    return new Set()
  }
}

function saveReadNotificationIds(storageKey, ids) {
  if (!storageKey) return

  try {
    localStorage.setItem(storageKey, JSON.stringify([...ids]))
  } catch (error) {
    console.error('Could not save read notification state:', error.message)
  }
}

function formatNotificationTime(value) {
  if (!value) return 'Just now'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Just now'
    : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

function NotificationCenter({ notifications = [], userId, userRole }) {
  const [open, setOpen] = useState(false)
  const storageKey = getReadStorageKey(userId, userRole)
  const [readIds, setReadIds] = useState(() => loadReadNotificationIds(storageKey))
  const readIdsRef = useRef(readIds)
  const notificationIdsKey = JSON.stringify(
    notifications
      .filter((notification) => notification.id !== undefined && notification.id !== null)
      .map((notification) => String(notification.id)),
  )

  const markNotificationsRead = useCallback(() => {
    const currentNotificationIds = JSON.parse(notificationIdsKey)
    const nextReadIds = new Set(readIdsRef.current)
    currentNotificationIds.forEach((id) => nextReadIds.add(id))

    if (nextReadIds.size !== readIdsRef.current.size) {
      readIdsRef.current = nextReadIds
      saveReadNotificationIds(storageKey, nextReadIds)
    }
    if (
      nextReadIds.size !== readIds.size ||
      [...nextReadIds].some((id) => !readIds.has(id))
    ) {
      setReadIds(nextReadIds)
    }
  }, [notificationIdsKey, readIds, storageKey])

  useLayoutEffect(() => {
    if (!open) return
    const nextReadIds = new Set(readIdsRef.current)
    JSON.parse(notificationIdsKey).forEach((id) => nextReadIds.add(id))
    if (nextReadIds.size === readIdsRef.current.size) return
    readIdsRef.current = nextReadIds
    saveReadNotificationIds(storageKey, nextReadIds)
  }, [notificationIdsKey, open, storageKey])

  useEffect(() => {
    if (!open) return undefined

    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        markNotificationsRead()
        setOpen(false)
      }
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [markNotificationsRead, open])

  useEffect(() => {
    if (!storageKey) return undefined

    function syncReadIds(event) {
      if (event.key !== storageKey) return
      const nextReadIds = loadReadNotificationIds(storageKey)
      readIdsRef.current = nextReadIds
      setReadIds(nextReadIds)
    }

    window.addEventListener('storage', syncReadIds)
    return () => window.removeEventListener('storage', syncReadIds)
  }, [storageKey])

  const readIdsForDisplay = open
    ? new Set([...readIds, ...JSON.parse(notificationIdsKey)])
    : readIds
  const unreadCount = notifications.filter(
    (notification) =>
      notification.id !== undefined &&
      notification.id !== null &&
      !readIdsForDisplay.has(String(notification.id)),
  ).length

  return (
    <>
      <button
        className={`notification-trigger ${open ? 'is-open' : ''}`}
        type="button"
        aria-label={`Notifications, ${unreadCount} unread`}
        aria-expanded={open}
        onClick={() => {
          if (open) {
            markNotificationsRead()
            setOpen(false)
          } else {
            markNotificationsRead()
            setOpen(true)
          }
        }}
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
          <path d="M10 21h4" />
        </svg>
        {unreadCount > 0 && (
          <span className="notification-count">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>
      {open && createPortal(
        <div
          className="drawer-backdrop"
          onClick={() => {
            markNotificationsRead()
            setOpen(false)
          }}
        >
          <aside
            className="notification-drawer"
            role="dialog"
            aria-modal="true"
            aria-label="Notifications"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="drawer-heading">
              <div>
                <span className="eyebrow">YOUR UPDATES</span>
                <h2>Notifications</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Close notifications"
                onClick={() => {
                  markNotificationsRead()
                  setOpen(false)
                }}
              >
                ×
              </button>
            </div>
            <div className="notification-list">
              {notifications.length === 0 ? (
                <div className="empty-state empty-state--small">
                  <span className="empty-icon">✳</span>
                  <p>You’re all caught up.</p>
                </div>
              ) : (
                notifications.map((notification) => (
                  <article className="notification-item" key={notification.id}>
                    <span className="notification-dot" />
                    <div>
                      <strong>{notification.title}</strong>
                      <p>{notification.message}</p>
                      <time>{formatNotificationTime(notification.created_at)}</time>
                    </div>
                  </article>
                ))
              )}
            </div>
            <p className="drawer-footnote">Showing your latest updates</p>
          </aside>
        </div>,
        document.body,
      )}
    </>
  )
}

export default NotificationCenter
