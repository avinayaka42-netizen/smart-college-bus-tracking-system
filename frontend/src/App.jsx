import { lazy, Suspense, useState } from 'react'
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom'
import { ToastContainer } from 'react-toastify'
import 'react-toastify/dist/ReactToastify.css'
import { clearSession, TOKEN_KEY, USER_KEY } from './api'
import AuthPage from './pages/AuthPage'
import './App.css'

const AdminDashboard = lazy(() => import('./pages/AdminDashboard'))
const DriverDashboard = lazy(() => import('./pages/DriverDashboard'))
const StudentDashboard = lazy(() => import('./pages/StudentDashboard'))
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'))
const ResetPassword = lazy(() => import('./pages/ResetPassword'))

function readStoredUser() {
  try {
    const user = JSON.parse(sessionStorage.getItem(USER_KEY) || 'null')
    if (
      !sessionStorage.getItem(TOKEN_KEY) ||
      !['student', 'driver', 'admin'].includes(user?.role)
    ) {
      clearSession()
      return null
    }
    return user
  } catch {
    clearSession()
    return null
  }
}

function roleHome(user) {
  return user?.role ? `/${user.role}` : '/login'
}

function ProtectedRoute({ user, roles, onLogout, children }) {
  if (!user) return <Navigate to="/login" replace />
  if (!roles.includes(user.role)) return <Navigate to={roleHome(user)} replace />
  return children(user, onLogout)
}

function AppRoutes() {
  const [user, setUser] = useState(readStoredUser)

  function handleAuthenticated(token, nextUser) {
    clearSession()
    sessionStorage.setItem(TOKEN_KEY, token)
    sessionStorage.setItem(USER_KEY, JSON.stringify(nextUser))
    setUser(nextUser)
  }

  function handleLogout() {
    clearSession()
    setUser(null)
  }

  return (
    <Suspense fallback={<main className="page-loading"><span className="spinner" /> Loading your workspace…</main>}>
      <Routes>
        <Route
          path="/"
          element={<Navigate to={roleHome(user)} replace />}
        />
        <Route
          path="/login"
          element={
            user ? (
              <Navigate to={roleHome(user)} replace />
            ) : (
              <AuthPage mode="login" onAuthenticated={handleAuthenticated} />
            )
          }
        />
        <Route
          path="/register"
          element={
            user ? (
              <Navigate to={roleHome(user)} replace />
            ) : (
              <AuthPage mode="register" onAuthenticated={handleAuthenticated} />
            )
          }
        />
        <Route path="/forgot-password" element={<ForgotPassword />} />
        <Route path="/reset-password" element={<ResetPassword />} />
        <Route
          path="/student"
          element={
            <ProtectedRoute user={user} roles={['student']} onLogout={handleLogout}>
              {(currentUser, logout) => (
                <StudentDashboard user={currentUser} onLogout={logout} />
              )}
            </ProtectedRoute>
          }
        />
        <Route
          path="/driver"
          element={
            <ProtectedRoute user={user} roles={['driver']} onLogout={handleLogout}>
              {(currentUser, logout) => (
                <DriverDashboard user={currentUser} onLogout={logout} />
              )}
            </ProtectedRoute>
          }
        />
        <Route
          path="/admin"
          element={
            <ProtectedRoute user={user} roles={['admin']} onLogout={handleLogout}>
              {(currentUser, logout) => (
                <AdminDashboard user={currentUser} onLogout={logout} />
              )}
            </ProtectedRoute>
          }
        />
        <Route path="*" element={<Navigate to={roleHome(user)} replace />} />
      </Routes>
    </Suspense>
  )
}

function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
      <ToastContainer
        position="top-right"
        autoClose={3600}
        hideProgressBar
        newestOnTop
        closeOnClick
        pauseOnHover
        theme="light"
      />
    </BrowserRouter>
  )
}

export default App
