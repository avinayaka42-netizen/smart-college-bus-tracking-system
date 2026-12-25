import { useCallback, useEffect, useRef, useState } from 'react'
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode'
import { toast } from 'react-toastify'
import api, { API_AUTH_FAILURE_EVENT, getErrorMessage } from '../api'
import DashboardLayout from '../components/DashboardLayout'
import InstallAppButton from '../components/InstallAppButton'
import {
  isFirebasePushConfigured,
  listenForForegroundMessages,
  requestFirebasePushToken,
} from '../firebase'

const demoPosition = { latitude: 15.147, longitude: 76.9239 }
const cameraPermissionError =
  'Camera permission was denied. Allow camera access in your browser settings, then try again.'

function isCameraPermissionDenied(error) {
  const message = `${error?.name || ''} ${error?.message || error || ''}`.toLowerCase()
  return message.includes('notallowederror')
    || message.includes('permission denied')
    || message.includes('permission was denied')
}

function DriverDashboard({ user, onLogout }) {
  const [trips, setTrips] = useState([])
  const [selectedTripId, setSelectedTripId] = useState('')
  const [loading, setLoading] = useState(true)
  const [sharing, setSharing] = useState(false)
  const [gpsStatus, setGpsStatus] = useState('GPS sharing is off')
  const [gpsPosition, setGpsPosition] = useState(null)
  const [studentId, setStudentId] = useState('')
  const [stopId, setStopId] = useState('')
  const [boardingBusy, setBoardingBusy] = useState(false)
  const [boardingByTrip, setBoardingByTrip] = useState({})
  const [cameraActive, setCameraActive] = useState(false)
  const [cameraStarting, setCameraStarting] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const [scanFeedback, setScanFeedback] = useState(null)
  const [simulatingStop, setSimulatingStop] = useState(false)
  const [delayMinutes, setDelayMinutes] = useState('')
  const [delayReason, setDelayReason] = useState('')
  const [delayBusy, setDelayBusy] = useState(false)
  const [alertsBusy, setAlertsBusy] = useState(false)
  const [alertsEnabled, setAlertsEnabled] = useState(false)
  const qrScannerRef = useRef(null)
  const scanSubmittingRef = useRef(false)

  const refreshTrips = useCallback(async () => {
    try {
      const { data } = await api.get('/api/driver/trips')
      setTrips(data.trips || [])
      setSelectedTripId((current) => {
        if (current && data.trips?.some((trip) => String(trip.id) === String(current))) {
          return current
        }
        const preferred = data.trips?.find((trip) => trip.status === 'active')
          || data.trips?.find((trip) => trip.status === 'scheduled')
          || data.trips?.[0]
        return preferred ? String(preferred.id) : ''
      })
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not load your assigned trips.'))
    } finally {
      setLoading(false)
    }
  }, [])

  async function enablePushAlerts() {
    if (!isFirebasePushConfigured) {
      toast.info('Push alerts are not configured for this deployment.')
      return
    }

    setAlertsBusy(true)
    try {
      const token = await requestFirebasePushToken()
      await api.post('/api/notifications/token', { token })
      setAlertsEnabled(true)
      toast.success('Push alerts enabled on this device.')
    } catch (error) {
      toast.error(getErrorMessage(error, error.message || 'Could not enable push alerts.'))
    } finally {
      setAlertsBusy(false)
    }
  }

  useEffect(() => {
    let timerId
    let intervalId
    function stopPolling() {
      if (timerId !== undefined) window.clearTimeout(timerId)
      if (intervalId !== undefined) window.clearInterval(intervalId)
    }

    window.addEventListener(API_AUTH_FAILURE_EVENT, stopPolling)
    timerId = window.setTimeout(refreshTrips, 0)
    intervalId = window.setInterval(refreshTrips, 15000)
    return () => {
      window.removeEventListener(API_AUTH_FAILURE_EVENT, stopPolling)
      stopPolling()
    }
  }, [refreshTrips])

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

  useEffect(() => () => {
    const scanner = qrScannerRef.current
    if (!scanner) return
    qrScannerRef.current = null
    void (async () => {
      try {
        if (scanner && scanner.isScanning) await scanner.stop()
      } catch (error) {
        console.error('Could not stop the QR scanner during cleanup:', error?.message || error)
      }
      try {
        await scanner.clear()
      } catch {
        // html5-qrcode can reject with undefined when the reader is already cleared.
      }
    })()
  }, [])

  const selectedTrip = trips.find((trip) => String(trip.id) === String(selectedTripId))
  const activeTripId = selectedTrip?.id
  const activeTripStatus = selectedTrip?.status
  const selectedBoarding = boardingByTrip[String(selectedTripId)] || { students: [], totalBoarded: 0 }

  const refreshBoardingLogs = useCallback(async (tripId = selectedTripId) => {
    if (!tripId) return
    try {
      const { data } = await api.get(`/api/trips/${tripId}/boarding-logs`)
      setBoardingByTrip((current) => ({
        ...current,
        [String(tripId)]: {
          students: data.students || [],
          totalBoarded: data.totalBoarded || 0,
        },
      }))
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not load the boarded student list.'))
    }
  }, [selectedTripId])

  useEffect(() => {
    if (!activeTripId) return undefined

    let intervalId
    let active = true
    const refresh = () => {
      if (active) void refreshBoardingLogs(activeTripId)
    }
    function stopPolling() {
      active = false
      if (intervalId !== undefined) window.clearInterval(intervalId)
    }

    window.addEventListener(API_AUTH_FAILURE_EVENT, stopPolling)
    refresh()
    if (activeTripStatus === 'active') intervalId = window.setInterval(refresh, 5000)
    return () => {
      window.removeEventListener(API_AUTH_FAILURE_EVENT, stopPolling)
      stopPolling()
    }
  }, [activeTripId, activeTripStatus, refreshBoardingLogs])

  useEffect(() => {
    if (!sharing || !activeTripId || activeTripStatus !== 'active' || !navigator.geolocation) {
      return undefined
    }

    let lastSentAt = 0
    const watchId = navigator.geolocation.watchPosition(
      async (position) => {
        if (Date.now() - lastSentAt < 5000) return
        lastSentAt = Date.now()
        const { latitude, longitude, speed } = position.coords
        const speedKmph =
          typeof speed === 'number' && Number.isFinite(speed)
            ? Math.max(0, speed * 3.6)
            : null
        try {
          await api.post(`/api/driver/trips/${activeTripId}/location`, {
            latitude,
            longitude,
            speed_kmph: speedKmph,
          })
          setGpsPosition({ latitude, longitude, isDemo: false })
          setGpsStatus(`Last location sent at ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`)
        } catch (error) {
          setGpsStatus(getErrorMessage(error, 'Location upload failed'))
        }
      },
      (error) => {
        setGpsStatus(error.message || 'Could not access device location')
        setSharing(false)
        toast.error(error.message || 'Could not access device location.')
      },
      { enableHighAccuracy: true, maximumAge: 2000, timeout: 15000 },
    )

    function stopWatching() {
      navigator.geolocation.clearWatch(watchId)
      setSharing(false)
    }

    window.addEventListener(API_AUTH_FAILURE_EVENT, stopWatching)
    return () => {
      window.removeEventListener(API_AUTH_FAILURE_EVENT, stopWatching)
      navigator.geolocation.clearWatch(watchId)
    }
  }, [activeTripId, activeTripStatus, sharing])

  function toggleGpsSharing() {
    if (!sharing) {
      if (!canOperate || !navigator.geolocation) {
        const message = !navigator.geolocation
          ? 'This browser does not support geolocation.'
          : 'Start an active trip before sharing GPS.'
        setGpsStatus(message)
        toast.error(message)
        return
      }
      setGpsStatus('Waiting for a GPS fix…')
      setSharing(true)
      return
    }
    setSharing(false)
  }

  async function changeTripStatus(action) {
    if (!selectedTrip) return
    try {
      await api.post(`/api/driver/trips/${selectedTrip.id}/${action}`)
      toast.success(action === 'start' ? 'Trip started. Safe travels!' : 'Trip marked as complete.')
      if (action === 'complete') await stopCamera()
      setSharing(false)
      await refreshTrips()
    } catch (error) {
      toast.error(getErrorMessage(error, `Could not ${action} this trip.`))
    }
  }

  async function sendDemoPing() {
    if (!selectedTrip) return
    try {
      await api.post(`/api/driver/trips/${selectedTrip.id}/location`, {
        ...demoPosition,
        speed_kmph: 0,
      })
      setGpsPosition({ ...demoPosition, isDemo: true })
      setGpsStatus('Demo location sent · Ballari test point')
      toast.success('Demo GPS ping sent.')
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not send demo GPS ping.'))
    }
  }

  async function simulateNextStop() {
    const nextStop = selectedTrip?.next_stop
    if (!selectedTrip || !nextStop) return

    setSimulatingStop(true)
    try {
      const position = {
        latitude: Number(nextStop.latitude),
        longitude: Number(nextStop.longitude),
      }
      await api.post(`/api/driver/trips/${selectedTrip.id}/location`, {
        ...position,
        speed_kmph: 25,
      })
      setGpsPosition({ ...position, isDemo: true })
      setGpsStatus(`Simulated arrival at ${nextStop.stop_name}`)
      toast.success(`GPS ping sent at ${nextStop.stop_name}.`)
      await refreshTrips()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not simulate the next stop.'))
    } finally {
      setSimulatingStop(false)
    }
  }

  async function stopCamera() {
    const scanner = qrScannerRef.current
    if (!scanner) {
      setCameraActive(false)
      return
    }

    qrScannerRef.current = null
    try {
      if (scanner && scanner.isScanning) await scanner.stop()
    } catch (error) {
      console.error('Could not stop the QR camera:', error?.message || error)
      toast.error('Could not stop the camera cleanly. You may need to close the browser camera prompt.')
    } finally {
      setCameraActive(false)
      try {
        await scanner.clear()
      } catch {
        // html5-qrcode can reject with undefined when the reader is already cleared.
      }
    }
  }

  async function recordQrBoarding(token, fromCamera = false) {
    if (!selectedTrip || !token.trim()) {
      if (fromCamera) scanSubmittingRef.current = false
      return
    }
    setBoardingBusy(true)
    try {
      const { data } = await api.post(
        '/api/driver/verify-boarding',
        {
          qrToken: token.trim(),
          tripId: selectedTrip.id,
          ...(stopId ? { stopId: Number(stopId) } : {}),
        },
      )
      if (fromCamera) {
        const studentName = data.student?.name || 'Student'
        const status = data.alreadyBoarded
          ? 'was already boarded on this trip.'
          : 'was successfully boarded on this trip.'
        setScanFeedback({ type: 'success', message: `${studentName} ${status}` })
      }
      if (data.alreadyBoarded) {
        toast.info(`${data.student?.name || 'This student'} is already boarded on this trip.`)
      } else {
        toast.success(`${data.student?.name || 'Student'} boarded at ${new Date(data.boardedAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`)
      }
      await refreshBoardingLogs(selectedTrip.id)
    } catch (error) {
      const message = error.response?.data?.error
        || error.response?.data?.message
        || getErrorMessage(error, 'Could not record boarding.')
      if (fromCamera) {
        setScanFeedback({ type: 'error', message })
      }
      if (error.response?.status === 409 && !fromCamera) {
        toast.error('This student is already boarded on this trip.')
      } else {
        toast.error(message)
      }
    } finally {
      setBoardingBusy(false)
      if (fromCamera) {
        await stopCamera()
        scanSubmittingRef.current = false
      }
    }
  }

  async function startCamera() {
    if (!canOperate) {
      toast.error('Start an active trip before scanning boarding passes.')
      return
    }

    setCameraStarting(true)
    setCameraError('')
    setScanFeedback(null)
    await stopCamera()
    const scanner = new Html5Qrcode('driver-qr-reader', {
      formatsToSupport: [Html5QrcodeSupportedFormats.QR_CODE],
    })
    qrScannerRef.current = scanner
    const scanConfig = {
      fps: 10,
      qrbox: (width, height) => {
        const size = Math.max(180, Math.floor(Math.min(width, height) * 0.7))
        return { width: size, height: size }
      },
    }
    const onScanSuccess = (decodedText) => {
      if (scanSubmittingRef.current) return
      scanSubmittingRef.current = true
      console.log('Scanned QR:', decodedText)
      void recordQrBoarding(decodedText, true)
    }
    const enableInlineVideoPlayback = () => {
      const video = document.querySelector('#driver-qr-reader video')
      if (!video) return
      video.setAttribute('playsinline', '')
      video.setAttribute('muted', '')
      video.setAttribute('autoplay', '')
      video.style.width = '100%'
      video.style.height = 'auto'
      video.style.objectFit = 'cover'
      video.playsInline = true
      video.muted = true
      video.autoplay = true
    }

    try {
      try {
        await scanner.start(
          { facingMode: 'environment' },
          scanConfig,
          onScanSuccess,
          () => {},
        )
        enableInlineVideoPlayback()
      } catch (preferredError) {
        if (isCameraPermissionDenied(preferredError)) {
          throw new Error(cameraPermissionError, { cause: preferredError })
        }

        const cameras = await Html5Qrcode.getCameras()
        if (cameras.length === 0) {
          throw new Error(
            'No available camera was found. Connect a webcam and try again.',
            { cause: preferredError },
          )
        }

        let fallbackError = preferredError
        let started = false
        for (const camera of cameras) {
          try {
            if (scanner && scanner.isScanning) await scanner.stop()
            try {
              await scanner.clear()
            } catch {
              // html5-qrcode can reject with undefined when the reader is already cleared.
            }
            await scanner.start(camera.id, scanConfig, onScanSuccess, () => {})
            enableInlineVideoPlayback()
            started = true
            break
          } catch (error) {
            fallbackError = error
            if (isCameraPermissionDenied(error)) {
              throw new Error(cameraPermissionError, { cause: error })
            }
          }
        }

        if (!started) throw fallbackError
      }

      setCameraActive(true)
    } catch (error) {
      qrScannerRef.current = null
      try {
        if (scanner && scanner.isScanning) await scanner.stop()
      } catch (stopError) {
        console.error('Could not stop the QR scanner after a start failure:', stopError?.message || stopError)
      }
      try {
        await scanner.clear()
      } catch {
        // html5-qrcode can reject with undefined when the reader is already cleared.
      }
      const message = isCameraPermissionDenied(error)
        ? cameraPermissionError
        : error.message || 'Could not start the camera. Check that a camera is connected and try again.'
      setCameraError(error?.cause?.message || error?.message || String(error))
      toast.error(message)
    } finally {
      setCameraStarting(false)
    }
  }

  async function recordBoarding(event) {
    event.preventDefault()
    if (!selectedTrip) return

    setBoardingBusy(true)
    try {
      const { data } = await api.post(
        `/api/driver/trips/${selectedTrip.id}/board`,
        { studentId: Number(studentId), stopId: Number(stopId) },
      )
      toast.success(`Boarding recorded at ${new Date(data.boarding.boarded_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.`)
      setStudentId('')
      setStopId('')
      await refreshBoardingLogs(selectedTrip.id)
    } catch (error) {
      if (error.response?.status === 409) {
        toast.error('This student is already boarded on this trip.')
      } else {
        toast.error(getErrorMessage(error, 'Could not record boarding.'))
      }
    } finally {
      setBoardingBusy(false)
    }
  }

  async function deboardStudent(studentId) {
    if (!selectedTrip) return

    setBoardingBusy(true)
    try {
      await api.post(`/api/driver/trips/${selectedTrip.id}/deboard`, { studentId })
      toast.success('Student deboarded. Alerts were sent to the student and driver.')
      await refreshBoardingLogs(selectedTrip.id)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not record deboarding.'))
    } finally {
      setBoardingBusy(false)
    }
  }

  async function submitDelay(event) {
    event.preventDefault()
    if (!selectedTrip) return
    setDelayBusy(true)
    try {
      const { data } = await api.post(`/api/driver/trips/${selectedTrip.id}/delay`, {
        delayMinutes: Number(delayMinutes),
        reason: delayReason.trim(),
      })
      toast.success(`Delay alert sent · ${data.delay_minutes} minutes`)
      setDelayMinutes('')
      setDelayReason('')
      await refreshTrips()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not send delay alert.'))
    } finally {
      setDelayBusy(false)
    }
  }

  const canOperate = selectedTrip?.status === 'active'

  return (
    <DashboardLayout
      user={user}
      onLogout={onLogout}
      headerAction={(
        <div className="student-header-actions">
          <InstallAppButton />
          <button
            className="button button--outline button--small"
            disabled={alertsBusy || alertsEnabled}
            onClick={enablePushAlerts}
            type="button"
          >
            {alertsBusy ? 'Enabling…' : alertsEnabled ? 'Alerts Enabled' : 'Enable Alerts'}
          </button>
        </div>
      )}
    >
      <section className="welcome-row">
        <div>
          <span className="eyebrow">DRIVER OPERATIONS</span>
          <h1>Ready for the road, {user.name?.split(' ')[0] || 'driver'}?</h1>
          <p>Manage your assigned trips and keep passengers in the loop.</p>
        </div>
        <span className="driver-live-pill"><span /> Driver console</span>
      </section>

      <section className="driver-trip-layout">
        <article className="panel trip-list-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">YOUR SCHEDULE</span><h2>Assigned trips</h2></div>
            <button className="button button--quiet refresh-button" onClick={refreshTrips} type="button">↻ Refresh</button>
          </div>
          {loading ? (
            <div className="loading-row"><span className="spinner" /> Loading trips…</div>
          ) : trips.length === 0 ? (
            <div className="empty-state">
              <span className="empty-icon">▤</span>
              <p>No trips have been assigned to you yet.</p>
            </div>
          ) : (
            <div className="driver-trip-list">
              {trips.map((trip) => (
                <button
                  className={`driver-trip-card ${String(trip.id) === String(selectedTripId) ? 'is-selected' : ''}`}
                  key={trip.id}
                  onClick={() => {
                    if (trip.status !== 'active') setSharing(false)
                    void stopCamera()
                    setSelectedTripId(String(trip.id))
                  }}
                  type="button"
                >
                  <span className="trip-card-icon">▣</span>
                  <span className="trip-card-copy">
                    <strong>{trip.route_name}</strong>
                    <small>{trip.bus_number} <span>·</span> Trip #{trip.id}</small>
                  </span>
                  <span className={`trip-status trip-status--${trip.status}`}>{trip.status}</span>
                </button>
              ))}
            </div>
          )}
        </article>

        <article className="panel trip-control-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">TRIP CONTROL</span><h2>{selectedTrip?.route_name || 'Select a trip'}</h2></div>
            {selectedTrip && <span className={`trip-status trip-status--${selectedTrip.status}`}>{selectedTrip.status}</span>}
          </div>
          {selectedTrip ? (
            <>
              <div className="trip-detail-strip">
                <div><span className="summary-label">BUS</span><strong>{selectedTrip.bus_number}</strong></div>
                <div><span className="summary-label">TRIP ID</span><strong>#{selectedTrip.id}</strong></div>
                <div><span className="summary-label">DELAY</span><strong>{selectedTrip.delay_minutes || 0} min</strong></div>
              </div>
              <div className="trip-action-row">
                <button
                  className="button button--primary"
                  disabled={selectedTrip.status !== 'scheduled'}
                  onClick={() => changeTripStatus('start')}
                  type="button"
                >
                  <span>▶</span> Start Trip
                </button>
                <button
                  className="button button--outline"
                  disabled={selectedTrip.status !== 'active'}
                  onClick={() => changeTripStatus('complete')}
                  type="button"
                >
                  ✓ Complete Trip
                </button>
              </div>
              {selectedTrip.started_at && <p className="trip-time-note">Started {new Date(selectedTrip.started_at).toLocaleString()}</p>}
            </>
          ) : (
            <div className="empty-state empty-state--small"><p>Select a trip to see its controls.</p></div>
          )}
        </article>
      </section>

      <section className="driver-tools-grid">
        <article className="panel driver-tool-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">LIVE LOCATION</span><h2>GPS sharing</h2></div>
            <span className={`sharing-indicator ${sharing ? 'is-sharing' : ''}`}><i />{sharing ? 'Sharing' : 'Paused'}</span>
          </div>
          <p className="panel-intro">Share your position while the trip is active so students can follow along.</p>
          <div className="gps-status-box">
            <span className="gps-pulse">{sharing ? '⌖' : '◎'}</span>
            <div>
              <strong>{sharing ? 'GPS is on' : 'GPS is off'}</strong>
              <small>{gpsStatus}</small>
              {gpsPosition && <small>{gpsPosition.latitude.toFixed(5)}, {gpsPosition.longitude.toFixed(5)}{gpsPosition.isDemo ? ' · Demo' : ''}</small>}
            </div>
          </div>
          <div className="gps-action-row">
            <button
              className={`button ${sharing ? 'button--danger' : 'button--primary'}`}
              disabled={!canOperate && !sharing}
              onClick={toggleGpsSharing}
              type="button"
            >
              {sharing ? 'Stop sharing' : 'Start live sharing'}
            </button>
            <button
              className="button button--outline"
              disabled={!canOperate}
              onClick={sendDemoPing}
              type="button"
            >
              Send Demo GPS Ping
            </button>
            <button
              className="button button--outline"
              disabled={!canOperate || !selectedTrip?.next_stop || simulatingStop}
              onClick={simulateNextStop}
              type="button"
            >
              {simulatingStop ? 'Simulating…' : 'Simulate Next Stop'}
            </button>
          </div>
          {!canOperate && <p className="field-hint">Start an assigned trip to enable GPS sharing.</p>}
        </article>

        <article className="panel driver-tool-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">PASSENGER CHECK-IN</span><h2>Scan Student QR</h2></div>
            <span className="tool-icon tool-icon--green">✓</span>
          </div>
          <details
            className="camera-scan-section"
            onToggle={(event) => {
              if (!event.currentTarget.open) void stopCamera()
            }}
          >
            <summary>Scan Student QR</summary>
            <p className="panel-intro">Scan a student’s short-lived boarding pass with this device camera.</p>
            <div className="camera-scan-actions">
              <button
                className="button button--primary button--small"
                disabled={!canOperate || cameraStarting || cameraActive || boardingBusy}
                onClick={startCamera}
                type="button"
              >
                {cameraStarting ? 'Starting…' : 'Start Camera'}
              </button>
              <button
                className="button button--outline button--small"
                disabled={cameraStarting || !cameraActive}
                onClick={() => void stopCamera()}
                type="button"
              >
                Stop Camera
              </button>
            </div>
            {cameraError && <p className="field-hint" role="alert">{cameraError}</p>}
            {scanFeedback && (
              <div
                className={`form-alert form-alert--${scanFeedback.type}`}
                role={scanFeedback.type === 'error' ? 'alert' : 'status'}
              >
                {scanFeedback.message}
              </div>
            )}
            <div
              className="camera-scan-view"
              id="driver-qr-reader"
              style={{ display: 'block', visibility: 'visible', width: '100%', minWidth: '280px', minHeight: '300px' }}
            />
            {!canOperate && <p className="field-hint">Start an active trip before opening the camera.</p>}
          </details>
          <form className="tool-form" onSubmit={recordBoarding}>
            <div className="field-row">
              <label className="field">
                <span>Student ID</span>
                <input min="1" onChange={(event) => setStudentId(event.target.value)} placeholder="e.g. 104" required type="number" value={studentId} />
              </label>
              <label className="field">
                <span>Stop ID</span>
                <input min="1" onChange={(event) => setStopId(event.target.value)} placeholder="e.g. 2" required type="number" value={stopId} />
              </label>
            </div>
            <button className="button button--primary button--wide" disabled={!canOperate || boardingBusy} type="submit">
              {boardingBusy ? 'Recording…' : 'Confirm boarding'}
            </button>
          </form>
          {!canOperate && <p className="field-hint">Boarding can be recorded once a trip is active.</p>}
          <div className="boarding-roster">
            <div className="boarding-roster-heading">
              <strong>Boarded students</strong>
              <span className="count-chip">{selectedBoarding.totalBoarded} boarded</span>
            </div>
            {selectedBoarding.students.length === 0 ? (
              <p className="muted-copy">No students have boarded this trip yet.</p>
            ) : (
              <div className="boarding-roster-list">
                {selectedBoarding.students.map((boarding) => (
                  <div className="boarding-roster-row" key={boarding.id}>
                    <span className="avatar avatar--small">{boarding.student_name?.slice(0, 1) || 'S'}</span>
                    <span>
                      <strong>{boarding.student_name}</strong>
                      <small>{boarding.student_identifier}</small>
                    </span>
                    <time>
                      {boarding.deboarded_at
                        ? `Deboarded ${new Date(boarding.deboarded_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
                        : new Date(boarding.boarded_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                    </time>
                    {!boarding.deboarded_at && (
                      <button
                        className="button button--outline button--small"
                        disabled={!canOperate || boardingBusy}
                        onClick={() => void deboardStudent(boarding.student_id)}
                        type="button"
                      >
                        Deboard
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </article>

        <article className="panel driver-tool-panel delay-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">KEEP EVERYONE INFORMED</span><h2>Send a delay alert</h2></div>
            <span className="tool-icon tool-icon--orange">◷</span>
          </div>
          <p className="panel-intro">A clear update helps students adjust their plans.</p>
          <form className="tool-form" onSubmit={submitDelay}>
            <div className="field-row">
              <label className="field">
                <span>Delay (minutes)</span>
                <input min="0" onChange={(event) => setDelayMinutes(event.target.value)} placeholder="10" required type="number" value={delayMinutes} />
              </label>
              <label className="field field--wide">
                <span>Reason</span>
                <input maxLength="1000" onChange={(event) => setDelayReason(event.target.value)} placeholder="Traffic near the main road" required value={delayReason} />
              </label>
            </div>
            <button className="button button--outline button--wide" disabled={!selectedTrip || selectedTrip.status === 'completed' || delayBusy} type="submit">
              {delayBusy ? 'Sending alert…' : 'Send delay alert'}
            </button>
          </form>
        </article>
      </section>
    </DashboardLayout>
  )
}

export default DriverDashboard
