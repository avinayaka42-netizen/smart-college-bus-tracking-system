import { useState } from 'react'

function PasswordInput({ className = '', ...inputProps }) {
  const [showPassword, setShowPassword] = useState(false)

  return (
    <span className="password-input-wrap">
      <input
        {...inputProps}
        className={`password-input ${className}`.trim()}
        type={showPassword ? 'text' : 'password'}
      />
      <button
        aria-label={showPassword ? 'Hide password' : 'Show password'}
        aria-pressed={showPassword}
        className="password-input-toggle"
        onClick={() => setShowPassword((current) => !current)}
        type="button"
      >
        {showPassword ? (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8" />
            <path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c5.2 0 8.5 4.5 9.5 6-.4.6-1.3 1.8-2.7 2.9M6.2 6.2C3.9 7.6 2.7 9.6 2.5 11c1 1.5 4.3 6 9.5 6 1 0 1.9-.2 2.7-.5" />
          </svg>
        ) : (
          <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path d="M2.5 12s3.3-6 9.5-6 9.5 6 9.5 6-3.3 6-9.5 6-9.5-6-9.5-6Z" />
            <circle cx="12" cy="12" r="2.5" />
          </svg>
        )}
      </button>
    </span>
  )
}

export default PasswordInput
