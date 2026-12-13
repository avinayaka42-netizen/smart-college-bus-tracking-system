import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

function formatNotificationTime(value) {
  if (!value) return 'Just now'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? 'Just now'
    : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
}

function NotificationCenter({ notifications = [] }) {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    if (!open) return undefined

    function handleKeyDown(event) {
      if (event.key === 'Escape') setOpen(false)
    }

    document.addEventListener('keydown', handleKeyDown)
    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [open])

  return (
    <>
      <button
        className={`notification-trigger ${open ? 'is-open' : ''}`}
        type="button"
        aria-label={`Notifications, ${notifications.length} recent`}
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
          <path d="M10 21h4" />
        </svg>
        {notifications.length > 0 && (
          <span className="notification-count">
            {notifications.length > 9 ? '9+' : notifications.length}
          </span>
        )}
      </button>
      {open && createPortal(
        <div className="drawer-backdrop" onClick={() => setOpen(false)}>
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
                onClick={() => setOpen(false)}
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
