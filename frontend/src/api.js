import axios from 'axios'

export const TOKEN_KEY = 'smart-bus-token'
export const USER_KEY = 'smart-bus-user'
export const API_AUTH_FAILURE_EVENT = 'smart-bus:api-auth-failure'

export function clearSession() {
  sessionStorage.removeItem(TOKEN_KEY)
  sessionStorage.removeItem(USER_KEY)
}

const api = axios.create({
  baseURL: import.meta.env.VITE_API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
})

api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem(TOKEN_KEY)
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }
  return config
})

api.interceptors.response.use(
  (response) => response,
  (error) => {
    if ([401, 403].includes(error.response?.status) && typeof window !== 'undefined') {
      window.dispatchEvent(new Event(API_AUTH_FAILURE_EVENT))
    }
    return Promise.reject(error)
  },
)

export function getErrorMessage(error, fallback = 'Something went wrong. Please try again.') {
  return error.response?.data?.error || error.response?.data?.message || fallback
}

export default api
