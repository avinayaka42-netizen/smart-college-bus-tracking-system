import { useState } from 'react'
import { Link } from 'react-router-dom'
import api, { getErrorMessage } from '../api'
import InstallAppButton from '../components/InstallAppButton'

function ForgotPassword() {
  const [email, setEmail] = useState('')
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)
  const [busy, setBusy] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    setBusy(true)
    try {
      await api.post('/api/auth/forgot-password', { email })
      setSent(true)
    } catch (requestError) {
      setError(getErrorMessage(requestError, 'Could not request a password reset.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="auth-page auth-page--single">
      <section className="auth-panel auth-panel--single">
        <div className="auth-panel-inner">
          <div className="auth-panel-toolbar"><InstallAppButton /></div>
          <div className="auth-heading">
            <span className="eyebrow">ACCOUNT RECOVERY</span>
            <h2>Forgot your password?</h2>
            <p>Enter the email address linked to your Smart Bus account.</p>
          </div>

          {sent ? (
            <div className="form-alert form-alert--success" role="status">
              If an account exists for that email, password reset instructions will be sent.
            </div>
          ) : (
            <form className="auth-form" onSubmit={handleSubmit}>
              <label className="field">
                <span>Email address</span>
                <input
                  autoComplete="email"
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="you@college.edu"
                  required
                  type="email"
                  value={email}
                />
              </label>
              {error && <div className="form-alert form-alert--error" role="alert">{error}</div>}
              <button className="button button--primary button--wide auth-submit" disabled={busy} type="submit">
                {busy ? 'Sending…' : 'Send reset link'}
              </button>
            </form>
          )}

          <div className="auth-switch">
            <Link to="/login">Back to sign in</Link>
          </div>
        </div>
      </section>
    </main>
  )
}

export default ForgotPassword
