import { Link } from 'react-router-dom'

const dashboardLabels = {
  student: 'Student portal',
  driver: 'Driver console',
  admin: 'Admin workspace',
}

function DashboardLayout({ user, onLogout, children, headerAction }) {
  const home = `/${user.role}`
  const initials = user.name
    ?.split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join('')
    .toUpperCase()

  return (
    <div className={`app-shell app-shell--${user.role}`}>
      <header className="topbar">
        <Link className="brand-lockup" to={home} aria-label="Smart Bus home">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none">
              <rect x="5" y="4" width="22" height="23" rx="6" />
              <path d="M9 10h14v8H9zM10 24v3m12-3v3M9 21h2m10 0h2" />
              <path d="M11 7h10" />
            </svg>
          </span>
          <span className="brand-text">
            <strong>Smart Bus</strong>
            <small>{dashboardLabels[user.role]}</small>
          </span>
        </Link>

        <div className="topbar-right">
          {headerAction}
          <div className="user-chip">
            <span className="avatar">{initials || 'U'}</span>
            <span className="user-chip-copy">
              <strong>{user.name}</strong>
              <small>{user.role}</small>
            </span>
          </div>
          <button className="button button--quiet logout-button" onClick={onLogout}>
            Sign out
          </button>
        </div>
      </header>
      <main className="page-content">{children}</main>
      <footer className="app-footer">
        <span>Smart Bus Tracking</span>
        <span>Routes, arrivals, and your ride — in sync.</span>
      </footer>
    </div>
  )
}

export default DashboardLayout
