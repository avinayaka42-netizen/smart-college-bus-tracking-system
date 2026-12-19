import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import api, { getErrorMessage } from '../api'
import InstallAppButton from '../components/InstallAppButton'
import PasswordInput from '../components/PasswordInput'

function ResetPassword() {
  const [searchParams] = useSearchParams()
  const token = searchParams.get('token') || ''
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [error, setError] = useState('')
  const [complete, setComplete] = useState(false)
  const [busy, setBusy] = useState(false)

  async function handleSubmit(event) {
    event.preventDefault()
    setError('')
    if (newPassword !== confirmPassword) {
      setError('The passwords do not match.')
      return
    }

    setBusy(true)
    try {
      await api.post('/api/auth/reset-password', { token, newPassword })
      setComplete(true)
    } catch (requestError) {
      setError(getErrorMessage(requestError, 'Could not reset your password.'))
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
            <h2>Reset your password</h2>
            <p>Choose a new password with at least 8 characters.</p>
          </div>

          {complete ? (
            <>
              <div className="form-alert form-alert--success" role="status">
                Your password has been reset. You can now sign in.
              </div>
              <div className="auth-switch"><Link to="/login">Go to sign in</Link></div>
            </>
          ) : !token ? (
            <>
              <div className="form-alert form-alert--error" role="alert">
                This reset link is missing its token. Request a new link to continue.
              </div>
              <div className="auth-switch"><Link to="/forgot-password">Request a reset link</Link></div>
            </>
          ) : (
            <form className="auth-form" onSubmit={handleSubmit}>
              <label className="field">
                <span>New password</span>
                <PasswordInput
                  autoComplete="new-password"
                  minLength={8}
                  onChange={(event) => setNewPassword(event.target.value)}
                  required
                  value={newPassword}
                />
              </label>
              <label className="field">
                <span>Confirm new password</span>
                <PasswordInput
                  autoComplete="new-password"
                  minLength={8}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  required
                  value={confirmPassword}
                />
              </label>
              {error && <div className="form-alert form-alert--error" role="alert">{error}</div>}
              <button className="button button--primary button--wide auth-submit" disabled={busy} type="submit">
                {busy ? 'Updating…' : 'Reset password'}
              </button>
            </form>
          )}
        </div>
      </section>
    </main>
  )
}

export default ResetPassword
