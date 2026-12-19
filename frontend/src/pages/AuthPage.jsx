import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import api, { clearSession, getErrorMessage } from '../api'
import InstallAppButton from '../components/InstallAppButton'
import PasswordInput from '../components/PasswordInput'

function AuthPage({ mode, onAuthenticated }) {
  const isRegister = mode === 'register'
  const navigate = useNavigate()
  const [routes, setRoutes] = useState([])
  const [role, setRole] = useState('student')
  const [routeId, setRouteId] = useState('')
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!isRegister) return

    let active = true
    api
      .get('/api/public/routes')
      .then(({ data }) => {
        if (active) setRoutes(data.routes || [])
      })
      .catch(() => {
        if (active) setRoutes([])
      })

    return () => {
      active = false
    }
  }, [isRegister])

  function updateField(event) {
    setForm((current) => ({ ...current, [event.target.name]: event.target.value }))
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setSuccess('')
    setBusy(true)

    try {
      if (isRegister) {
        const payload = {
          ...form,
          role,
          route_id: role === 'student' && routeId ? Number(routeId) : null,
        }
        await api.post('/api/auth/register', payload)
        setSuccess(
          'Your registration is in. An administrator must approve your account before you can sign in.',
        )
        setForm({ name: '', email: '', password: '' })
        setRouteId('')
      } else {
        clearSession()
        const { data } = await api.post('/api/auth/login', {
          email: form.email,
          password: form.password,
        })
        onAuthenticated(data.token, data.user)
        navigate(`/${data.user.role}`, { replace: true })
      }
    } catch (requestError) {
      if (requestError.response?.status === 403 && !isRegister) {
        const accountStatus = requestError.response.data?.error?.toLowerCase() || ''
        if (accountStatus.includes('pending')) {
          setError('Your account is pending admin approval. Please try again after it has been approved.')
        } else if (accountStatus.includes('rejected')) {
          setError('Your registration was rejected. Please contact your college administrator.')
        } else {
          setError(getErrorMessage(requestError))
        }
      } else {
        setError(getErrorMessage(requestError))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page">
      <section className="auth-story">
        <Link className="brand-lockup brand-lockup--light" to="/login">
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 32 32" fill="none">
              <rect x="5" y="4" width="22" height="23" rx="6" />
              <path d="M9 10h14v8H9zM10 24v3m12-3v3M9 21h2m10 0h2" />
              <path d="M11 7h10" />
            </svg>
          </span>
          <span className="brand-text">
            <strong>Smart Bus</strong>
            <small>Campus rides, made simple</small>
          </span>
        </Link>

        <div className="auth-story-content">
          <span className="auth-kicker"><span /> THE CAMPUS, CONNECTED</span>
          <h1>Your ride.<br />Right on time.</h1>
          <p>Know where your bus is, when it will arrive, and get to campus with a little more peace of mind.</p>
          <div className="auth-route-illustration" aria-hidden="true">
            <div className="route-art-line">
              <span className="route-art-stop route-art-stop--one" />
              <span className="route-art-stop route-art-stop--two" />
              <span className="route-art-stop route-art-stop--three" />
              <span className="route-art-bus">↗</span>
            </div>
            <div className="route-art-labels">
              <span>HOME</span>
              <span>ON THE WAY</span>
              <span>CAMPUS</span>
            </div>
          </div>
        </div>
        <div className="auth-story-bottom">
          <span>Built for your daily commute</span>
          <span className="story-dot" />
          <span>Live updates, one place</span>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-panel-inner">
          <div className="auth-panel-toolbar">
            <InstallAppButton />
          </div>
          <div className="auth-mobile-brand">
            <span className="brand-mark" aria-hidden="true">
              <svg viewBox="0 0 32 32" fill="none">
                <rect x="5" y="4" width="22" height="23" rx="6" />
                <path d="M9 10h14v8H9zM10 24v3m12-3v3M9 21h2m10 0h2" />
                <path d="M11 7h10" />
              </svg>
            </span>
            <strong>Smart Bus</strong>
          </div>
          <div className="auth-heading">
            <span className="eyebrow">{isRegister ? 'JOIN YOUR ROUTE' : 'WELCOME BACK'}</span>
            <h2>{isRegister ? 'Create your account' : 'Sign in to your account'}</h2>
            <p>
              {isRegister
                ? 'A smoother campus commute starts here.'
                : 'Your next trip is just around the corner.'}
            </p>
          </div>

          <form className="auth-form" onSubmit={handleSubmit}>
            {isRegister && (
              <>
                <label className="field">
                  <span>Full name</span>
                  <input
                    autoComplete="name"
                    name="name"
                    onChange={updateField}
                    placeholder="e.g. Ananya Rao"
                    required
                    value={form.name}
                  />
                </label>
                <div className="field-row">
                  <label className="field">
                    <span>I am a</span>
                    <select value={role} onChange={(event) => setRole(event.target.value)}>
                      <option value="student">Student</option>
                      <option value="driver">Driver</option>
                    </select>
                  </label>
                  {role === 'student' && (
                    <label className="field">
                      <span>Route <em>optional</em></span>
                      <select
                        disabled={routes.length === 0}
                        value={routeId}
                        onChange={(event) => setRouteId(event.target.value)}
                      >
                        <option value="">
                          {routes.length > 0 ? 'Choose later' : 'No routes available'}
                        </option>
                        {routes.map((route) => (
                          <option key={route.id} value={route.id}>
                            {route.route_name} · {route.depot_name} to {route.campus_name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                {role === 'student' && routes.length === 0 && (
                  <p className="field-hint">
                    No routes are available yet. You can register without one; an administrator can assign it later.
                  </p>
                )}
              </>
            )}

            <label className="field">
              <span>Email address</span>
              <input
                autoComplete="email"
                name="email"
                onChange={updateField}
                placeholder="you@college.edu"
                required
                type="email"
                value={form.email}
              />
            </label>
            <label className="field">
              <span>Password</span>
              <PasswordInput
                autoComplete={isRegister ? 'new-password' : 'current-password'}
                minLength={isRegister ? 8 : undefined}
                name="password"
                onChange={updateField}
                placeholder={isRegister ? 'At least 8 characters' : 'Enter your password'}
                required
                value={form.password}
              />
            </label>
            {!isRegister && (
              <div className="auth-forgot-link">
                <Link to="/forgot-password">Forgot password?</Link>
              </div>
            )}

            {error && <div className="form-alert form-alert--error" role="alert">{error}</div>}
            {success && <div className="form-alert form-alert--success" role="status">{success}</div>}
            {isRegister && !success && (
              <div className="approval-note">
                <span className="approval-note-icon">✓</span>
                <span>New accounts need admin approval before sign-in.</span>
              </div>
            )}
            <button className="button button--primary button--wide auth-submit" disabled={busy} type="submit">
              {busy ? 'Please wait…' : isRegister ? 'Create account' : 'Sign in'}
              {!busy && <span aria-hidden="true">→</span>}
            </button>
          </form>

          <div className="auth-switch">
            {isRegister ? 'Already have an account?' : 'New to Smart Bus?'}
            {' '}
            <Link to={isRegister ? '/login' : '/register'}>
              {isRegister ? 'Sign in' : 'Create an account'}
            </Link>
          </div>
          <p className="auth-privacy">Your commute information is only used to support your campus ride.</p>
        </div>
      </section>
    </main>
  )
}

export default AuthPage
