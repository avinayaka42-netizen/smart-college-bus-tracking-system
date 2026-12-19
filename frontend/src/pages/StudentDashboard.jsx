import { useEffect, useRef, useState } from 'react'
import { MapContainer, Marker, Polyline, Popup, TileLayer, useMap } from 'react-leaflet'
import L from 'leaflet'
import { QRCodeSVG } from 'qrcode.react'
import { toast } from 'react-toastify'
import 'leaflet/dist/leaflet.css'
import api, { API_AUTH_FAILURE_EVENT, getErrorMessage } from '../api'
import DashboardLayout from '../components/DashboardLayout'
import InstallAppButton from '../components/InstallAppButton'
import NotificationCenter from '../components/NotificationCenter'
import {
  isFirebasePushConfigured,
  listenForForegroundMessages,
  requestFirebasePushToken,
} from '../firebase'

const defaultCenter = [15.1394, 76.9214]

function formatTime(value) {
  if (!value) return '—'
  const [hours, minutes] = String(value).split(':').map(Number)
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return value
  const date = new Date()
  date.setHours(hours, minutes, 0, 0)
  return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function formatDateTime(value) {
  if (!value) return '—'
  const date = new Date(value)
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
}

function MapFocus({ latitude, longitude }) {
  const map = useMap()

  useEffect(() => {
    if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
      map.setView([latitude, longitude], Math.max(map.getZoom(), 13), { animate: true })
    }
  }, [map, latitude, longitude])

  return null
}

function createBusIcon() {
  return L.divIcon({
    className: 'leaflet-bus-icon-wrap',
    html: '<span class="leaflet-bus-icon">↗</span>',
    iconSize: [42, 42],
    iconAnchor: [21, 21],
  })
}

function createStopIcon(order) {
  return L.divIcon({
    className: 'leaflet-stop-icon-wrap',
    html: `<span class="leaflet-stop-icon">${order}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  })
}

function StudentDashboard({ user, onLogout }) {
  const [tracking, setTracking] = useState(null)
  const [notifications, setNotifications] = useState([])
  const [qrToken, setQrToken] = useState('')
  const [qrBusy, setQrBusy] = useState(false)
  const [qrExpiresAt, setQrExpiresAt] = useState(null)
  const [qrSecondsRemaining, setQrSecondsRemaining] = useState(0)
  const [pushBusy, setPushBusy] = useState(false)
  const [pushEnabled, setPushEnabled] = useState(false)
  const [pageError, setPageError] = useState('')
  const [lastUpdated, setLastUpdated] = useState(null)
  const notificationIds = useRef(new Set())
  const notificationsLoaded = useRef(false)

  useEffect(() => {
    let active = true
    let intervalId

    async function refreshTracking() {
      try {
        const { data } = await api.get('/api/student/tracking')
        if (active) {
          setTracking(data)
          setLastUpdated(new Date())
          setPageError('')
        }
      } catch (error) {
        if (active) setPageError(getErrorMessage(error, 'Could not refresh your route right now.'))
      }
    }

    async function refreshNotifications() {
      try {
        const { data } = await api.get('/api/notifications')
        if (!active) return

        const nextNotifications = data.notifications || []
        if (notificationsLoaded.current) {
          nextNotifications
            .filter((notification) => !notificationIds.current.has(notification.id))
            .forEach((notification) => {
              toast.info(`${notification.title}: ${notification.message}`)
            })
        }
        notificationIds.current = new Set(nextNotifications.map((item) => item.id))
        notificationsLoaded.current = true
        setNotifications(nextNotifications)
      } catch {
        if (active && !notificationsLoaded.current) setNotifications([])
      }
    }

    const refresh = () => {
      if (!active) return
      refreshTracking()
      refreshNotifications()
    }

    function stopPolling() {
      active = false
      if (intervalId !== undefined) window.clearInterval(intervalId)
    }

    window.addEventListener(API_AUTH_FAILURE_EVENT, stopPolling)
    refresh()
    intervalId = window.setInterval(refresh, 5000)
    return () => {
      window.removeEventListener(API_AUTH_FAILURE_EVENT, stopPolling)
      stopPolling()
    }
  }, [])

  useEffect(() => {
    let active = true
    let unsubscribe = () => {}

    listenForForegroundMessages((payload) => {
      const title = payload.notification?.title || 'Smart Bus update'
      const body = payload.notification?.body
      toast.info(body ? `${title}: ${body}` : title)
    })
      .then((stopListening) => {
        if (active) unsubscribe = stopListening
        else stopListening()
      })
      .catch((error) => {
        if (active) console.error('Could not listen for Firebase messages:', error.message)
      })

    return () => {
      active = false
      unsubscribe()
    }
  }, [])

  async function enablePushAlerts() {
    if (!isFirebasePushConfigured) {
      toast.info('Push alerts are not configured for this deployment.')
      return
    }

    setPushBusy(true)
    try {
      const token = await requestFirebasePushToken()
      await api.post('/api/notifications/token', { token })
      setPushEnabled(true)
      toast.success('Push alerts enabled on this device.')
    } catch (error) {
      toast.error(getErrorMessage(error, error.message || 'Could not enable push alerts.'))
    } finally {
      setPushBusy(false)
    }
  }

  async function refreshQr() {
    setQrBusy(true)
    try {
      const { data } = await api.get('/api/student/qr-token')
      setQrToken(data.token || data.qrToken)
      setQrExpiresAt(Date.now() + (data.expiresInSeconds || 300) * 1000)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not refresh your boarding pass.'))
    } finally {
      setQrBusy(false)
    }
  }

  useEffect(() => {
    let active = true
    api
      .get('/api/student/qr-token')
      .then(({ data }) => {
        if (active) {
          setQrToken(data.token || data.qrToken)
          setQrExpiresAt(Date.now() + (data.expiresInSeconds || 300) * 1000)
        }
      })
      .catch((error) => {
        if (active) toast.error(getErrorMessage(error, 'Could not load your boarding pass.'))
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    if (!qrExpiresAt) return undefined

    const updateRemaining = () => {
      setQrSecondsRemaining(Math.max(0, Math.ceil((qrExpiresAt - Date.now()) / 1000)))
    }
    updateRemaining()
    const intervalId = window.setInterval(updateRemaining, 1000)
    return () => window.clearInterval(intervalId)
  }, [qrExpiresAt])

  async function copyQrToken() {
    if (!qrToken) return
    try {
      await navigator.clipboard.writeText(qrToken)
      toast.success('Boarding token copied.')
    } catch (error) {
      console.error('Could not copy the boarding token:', error.message)
      toast.error('Could not copy the token. Select and copy the text instead.')
    }
  }

  const stops = tracking?.stops || []
  const location = tracking?.live_location
  const busPosition = location
    ? [Number(location.latitude), Number(location.longitude)]
    : null
  const stopPositions = stops.map((stop) => [Number(stop.latitude), Number(stop.longitude)])
  const mapCenter = busPosition || stopPositions[0] || defaultCenter
  const routeLine = busPosition ? [busPosition, ...stopPositions] : stopPositions
  const campusReachedAt =
    tracking?.campus_reached_at ?? tracking?.trip?.reached_campus_at ?? null
  const campusReached = Boolean(tracking?.campus_reached || campusReachedAt)
  const campusTime = formatDateTime(
    campusReached ? campusReachedAt : tracking?.estimated_campus_reaching_at,
  )
  const boardingTime = tracking?.boarding?.boarded_at
    ? new Date(tracking.boarding.boarded_at).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
      })
    : null

  return (
    <DashboardLayout
      user={user}
      onLogout={onLogout}
      headerAction={
        <div className="student-header-actions">
          <InstallAppButton />
          <button
            className="button button--outline button--small"
            disabled={pushBusy || pushEnabled}
            onClick={enablePushAlerts}
            aria-label={pushEnabled ? 'Push alerts enabled' : 'Enable Push Alerts'}
            type="button"
          >
            <span className="push-label-full">
              {pushBusy ? 'Enabling…' : pushEnabled ? 'Push alerts on' : 'Enable Push Alerts'}
            </span>
            <span className="push-label-short">{pushBusy ? '…' : pushEnabled ? 'On' : 'Push'}</span>
          </button>
          <NotificationCenter
            key={`${user.role}:${user.id}`}
            notifications={notifications}
            userId={user.id}
            userRole={user.role}
          />
        </div>
      }
    >
      <section className="welcome-row">
        <div>
          <span className="eyebrow">YOUR DAILY ROUTE</span>
          <h1>Good day, {user.name?.split(' ')[0] || 'there'} <span className="wave">✦</span></h1>
          <p>Here’s what’s happening with your campus ride.</p>
        </div>
        <div className="sync-status">
          <span className="sync-pulse" />
          <span>Auto-updates every 5 sec</span>
          {lastUpdated && <small>Updated {lastUpdated.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}</small>}
        </div>
      </section>

      {pageError && <div className="inline-alert" role="status">{pageError}</div>}

      <section className="student-summary-grid">
        <article className="summary-card summary-card--route">
          <span className="summary-icon summary-icon--green">⌖</span>
          <div>
            <span className="summary-label">TODAY’S ROUTE</span>
            <strong>{tracking?.trip?.route_name || 'Your route'}</strong>
            <small>{tracking?.trip?.bus_number || 'Waiting for an assigned trip'}</small>
          </div>
        </article>
        <article className="summary-card">
          <span className="summary-icon summary-icon--orange">◷</span>
          <div>
            <span className="summary-label">{campusReached ? 'CAMPUS STATUS' : 'CAMPUS ARRIVAL'}</span>
            <strong>{campusReached ? 'Reached campus' : campusTime}</strong>
            <small>
              {campusReached
                ? `Reached at ${formatDateTime(campusReachedAt)}`
                : 'Estimated reaching time'}
            </small>
          </div>
        </article>
        <article className="summary-card summary-card--status">
          <span className={`summary-icon ${tracking?.stale_gps ? 'summary-icon--warning' : 'summary-icon--blue'}`}>
            {tracking?.stale_gps ? '!' : '↗'}
          </span>
          <div>
            <span className="summary-label">BUS STATUS</span>
            {tracking?.stale_gps ? (
              <>
                <strong className="status-text--warning">GPS signal is stale</strong>
                <small>Waiting for the next location update</small>
              </>
            ) : (
              <>
                <strong>{tracking?.trip?.status === 'active' ? 'On the way' : 'Trip not active'}</strong>
                <small>{location?.recorded_at ? `Last ping ${formatDateTime(location.recorded_at)}` : 'No GPS update yet'}</small>
              </>
            )}
          </div>
        </article>
      </section>

      <section className="student-main-grid">
        <article className="panel map-panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">LIVE ROUTE</span>
              <h2>Bus location</h2>
            </div>
            <span className={`live-tag ${tracking?.trip?.status === 'active' && !tracking?.stale_gps ? 'live-tag--active' : ''}`}>
              <span /> {tracking?.trip?.status === 'active' ? (tracking?.stale_gps ? 'Signal stale' : 'Live') : 'Waiting'}
            </span>
          </div>
          <div className="map-frame">
            <MapContainer center={mapCenter} zoom={13} scrollWheelZoom className="route-map">
              <MapFocus
                latitude={busPosition?.[0] ?? stopPositions[0]?.[0]}
                longitude={busPosition?.[1] ?? stopPositions[0]?.[1]}
              />
              <TileLayer
                attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
              />
              {routeLine.length > 1 && <Polyline positions={routeLine} pathOptions={{ color: '#237b67', weight: 4, opacity: 0.72, dashArray: busPosition ? '8 8' : undefined }} />}
              {stops.map((stop) => (
                <Marker
                  icon={createStopIcon(stop.stop_order)}
                  key={stop.id}
                  position={[Number(stop.latitude), Number(stop.longitude)]}
                >
                  <Popup>
                    <strong>{stop.stop_name}</strong><br />
                    Planned {formatTime(stop.planned_arrival_time)}
                  </Popup>
                </Marker>
              ))}
              {busPosition && (
                <Marker icon={createBusIcon()} position={busPosition}>
                  <Popup>
                    <strong>{tracking?.trip?.bus_number || 'Campus bus'}</strong><br />
                    {tracking?.stale_gps ? 'Last known location' : 'Current location'}
                  </Popup>
                </Marker>
              )}
            </MapContainer>
            <div className="map-legend">
              <span><i className="legend-bus" /> Bus</span>
              <span><i className="legend-stop" /> Route stops</span>
            </div>
          </div>
          {!tracking?.trip && (
            <p className="panel-caption">Your route map will appear when a trip is assigned.</p>
          )}
        </article>

        <article className="panel boarding-pass-panel">
          <div className="panel-heading">
            <div>
              <span className="eyebrow">QUICK BOARDING</span>
              <h2>My Boarding QR</h2>
            </div>
            <span className={`pass-status ${qrSecondsRemaining === 0 ? 'pass-status--expired' : ''}`}>
              <span /> {qrSecondsRemaining > 0 ? 'VALID' : 'EXPIRED'}
            </span>
          </div>
          <p className="panel-intro">Show this code to your driver when you board.</p>
          <div className="qr-card">
            {qrToken ? (
              <QRCodeSVG
                title="Student boarding pass QR code"
                value={qrToken}
                size={188}
                level="M"
                includeMargin
              />
            ) : (
              <div className="qr-placeholder"><span>▦</span><small>{qrBusy ? 'Preparing your pass…' : 'QR pass unavailable'}</small></div>
            )}
          </div>
          <div className="qr-owner">
            <span className="avatar avatar--small">{user.name?.slice(0, 1).toUpperCase() || 'S'}</span>
            <div>
              <strong>{user.name}</strong>
              <small>
                {qrSecondsRemaining > 0
                  ? `Refreshes in ${Math.floor(qrSecondsRemaining / 60)}:${String(qrSecondsRemaining % 60).padStart(2, '0')}`
                  : 'This QR has expired. Refresh to board.'}
              </small>
            </div>
          </div>
          <div className="qr-action-row">
            <button className="button button--outline" disabled={qrBusy} onClick={refreshQr} type="button">
              <span aria-hidden="true">↻</span> {qrBusy ? 'Refreshing…' : 'Refresh QR'}
            </button>
            <button className="button button--quiet" disabled={!qrToken} onClick={copyQrToken} type="button">
              Copy token
            </button>
          </div>
          <label className="field qr-token-field">
            <span>Copyable token</span>
            <textarea aria-label="Copyable boarding token" readOnly rows="2" value={qrToken} />
          </label>
          {boardingTime && (
            <div className="boarding-confirmation">
              <span className="check-mark">✓</span>
              Boarded at <strong>{boardingTime}</strong>
              {tracking.boarding.method && <span className="method-chip">{tracking.boarding.method}</span>}
            </div>
          )}
        </article>
      </section>

      <section className="panel timeline-panel">
        <div className="panel-heading timeline-heading">
          <div>
            <span className="eyebrow">THE WAY TO CAMPUS</span>
            <h2>Stop-by-stop timeline</h2>
          </div>
          {tracking?.trip && (
            <span className="route-trip-chip">
              {tracking.trip.bus_number} <span>·</span> {tracking.trip.status}
            </span>
          )}
          {boardingTime && (
            <span className="route-trip-chip">Boarded · {boardingTime}</span>
          )}
        </div>
        {stops.length === 0 ? (
          <div className="empty-state">
            <span className="empty-icon">⌖</span>
            <p>No stops are assigned to your route yet.</p>
          </div>
        ) : (
          <div className="timeline-list">
            {stops.map((stop, index) => (
              <article className="timeline-stop" key={stop.id}>
                <div className="timeline-rail">
                  <span className={`timeline-marker ${index === 0 ? 'timeline-marker--first' : ''}`}>
                    {String(stop.stop_order).padStart(2, '0')}
                  </span>
                  {index < stops.length - 1 && <span className="timeline-connector" />}
                </div>
                <div className="timeline-stop-main">
                  <div className="timeline-stop-title">
                    <strong>{stop.stop_name}</strong>
                    {index === stops.length - 1 && <span className="campus-chip">CAMPUS</span>}
                  </div>
                  <span className="timeline-planned">Planned · {formatTime(stop.planned_arrival_time)}</span>
                </div>
                <div className="timeline-eta">
                  <span className="summary-label">
                    {stop.status === 'reached' || stop.status === 'arriving' ? 'STOP STATUS' : 'LIVE ETA'}
                  </span>
                  {stop.status === 'reached' ? (
                    <>
                      <strong>Reached</strong>
                      <small>{formatDateTime(stop.reached_at)}</small>
                    </>
                  ) : stop.status === 'arriving' ? (
                    <strong>Arriving</strong>
                  ) : stop.live_eta_minutes === null || stop.live_eta_minutes === undefined ? (
                    <strong className="eta-muted">—</strong>
                  ) : (
                    <>
                      <strong>{stop.live_eta_minutes === 0 ? 'Arriving' : `${stop.live_eta_minutes} min`}</strong>
                      {stop.distance_km !== null &&
                        stop.distance_km !== undefined &&
                        Number.isFinite(Number(stop.distance_km)) && (
                        <small className="eta-meta">
                          {Number(stop.distance_km).toFixed(1)} km · {stop.distanceSource === 'road' ? 'Road' : 'Estimated'}
                        </small>
                      )}
                      <small>{formatDateTime(stop.estimated_arrival_at)}</small>
                      <small className="eta-meta">
                        {stop.etaSource === 'live_speed'
                          ? 'Live speed'
                          : stop.etaSource === 'road_duration'
                            ? 'Road ETA'
                            : stop.etaSource === 'default_speed'
                            ? 'Default-speed ETA'
                              : ''}
                      </small>
                    </>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
        <div className="campus-arrival-strip">
          <span className="arrival-icon">⌂</span>
          <div>
            <span className="summary-label">ESTIMATED CAMPUS REACHING TIME</span>
            <strong>{campusReached ? 'Reached campus' : campusTime}</strong>
            {campusReached && <small>Reached at {formatDateTime(campusReachedAt)}</small>}
          </div>
        </div>
      </section>
    </DashboardLayout>
  )
}

export default StudentDashboard
