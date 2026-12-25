import { useCallback, useEffect, useState } from 'react'
import { toast } from 'react-toastify'
import api, { getErrorMessage } from '../api'
import DashboardLayout from '../components/DashboardLayout'
import InstallAppButton from '../components/InstallAppButton'

const emptyBus = { bus_number: '', capacity: '', status: 'active' }
const emptyRoute = { route_name: '', depot_name: '', campus_name: '' }

function AdminDashboard({ user, onLogout }) {
  const [pendingUsers, setPendingUsers] = useState([])
  const [approvedUsers, setApprovedUsers] = useState([])
  const [registeredUsers, setRegisteredUsers] = useState([])
  const [buses, setBuses] = useState([])
  const [routes, setRoutes] = useState([])
  const [trips, setTrips] = useState([])
  const [boardingTripId, setBoardingTripId] = useState('')
  const [tripBoardings, setTripBoardings] = useState([])
  const [boardingCount, setBoardingCount] = useState(0)
  const [stops, setStops] = useState([])
  const [selectedRouteId, setSelectedRouteId] = useState('')
  const [loading, setLoading] = useState(true)
  const [registeredUsersLoading, setRegisteredUsersLoading] = useState(true)
  const [registeredUsersError, setRegisteredUsersError] = useState('')
  const [currentTime, setCurrentTime] = useState(() => new Date())
  const [busForm, setBusForm] = useState(emptyBus)
  const [routeForm, setRouteForm] = useState(emptyRoute)
  const [stopForm, setStopForm] = useState({
    stop_name: '',
    stop_order: '1',
    latitude: '',
    longitude: '',
    planned_arrival_time: '',
  })
  const [tripForm, setTripForm] = useState({ bus_id: '', route_id: '', driver_id: '' })
  const [announcementForm, setAnnouncementForm] = useState({ title: '', message: '', route_id: '' })
  const [broadcastForm, setBroadcastForm] = useState({ title: '', message: '', targetRole: 'all' })
  const [busyAction, setBusyAction] = useState('')

  const loadRegisteredUsers = useCallback(async () => {
    setRegisteredUsersLoading(true)
    setRegisteredUsersError('')
    try {
      const { data } = await api.get('/api/admin/users?scope=registered')
      const users = Array.isArray(data) ? data : data?.users
      if (!Array.isArray(users)) {
        throw new Error('The registered users response had an unexpected format.')
      }
      setRegisteredUsers(users)
    } catch (error) {
      setRegisteredUsers([])
      setRegisteredUsersError(getErrorMessage(error, 'Could not load registered users.'))
    } finally {
      setRegisteredUsersLoading(false)
    }
  }, [])

  const loadAdminData = useCallback(async () => {
    void loadRegisteredUsers()
    try {
      const [pending, approved, busData, routeData, tripData] = await Promise.all([
        api.get('/api/admin/users?status=pending'),
        api.get('/api/admin/users?status=approved'),
        api.get('/api/admin/buses'),
        api.get('/api/admin/routes'),
        api.get('/api/admin/trips'),
      ])
      setPendingUsers(pending.data.users || [])
      setApprovedUsers(approved.data.users || [])
      setBuses(busData.data.buses || [])
      setRoutes(routeData.data.routes || [])
      setTrips(tripData.data.trips || [])
      setBoardingTripId((current) => {
        if (current && tripData.data.trips?.some((trip) => String(trip.id) === String(current))) {
          return current
        }
        return tripData.data.trips?.[0] ? String(tripData.data.trips[0].id) : ''
      })
      setSelectedRouteId((current) => {
        if (current && routeData.data.routes?.some((route) => String(route.id) === String(current))) {
          return current
        }
        return routeData.data.routes?.[0] ? String(routeData.data.routes[0].id) : ''
      })
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not load the admin workspace.'))
    } finally {
      setLoading(false)
    }
  }, [loadRegisteredUsers])

  const loadTripBoardings = useCallback(async (tripId = boardingTripId) => {
    if (!tripId) {
      setTripBoardings([])
      setBoardingCount(0)
      return
    }
    try {
      const { data } = await api.get(`/api/trips/${tripId}/boarding-logs`)
      setTripBoardings(data.students || [])
      setBoardingCount(data.totalBoarded || 0)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not load boarding records for this trip.'))
    }
  }, [boardingTripId])

  const loadStops = useCallback(async (routeId) => {
    if (!routeId) return
    try {
      const { data } = await api.get(`/api/admin/routes/${routeId}/stops`)
      setStops(data.stops || [])
    } catch (error) {
      setStops([])
      toast.error(getErrorMessage(error, 'Could not load stops for this route.'))
    }
  }, [])

  useEffect(() => {
    const timerId = window.setTimeout(() => loadAdminData(), 0)
    return () => window.clearTimeout(timerId)
  }, [loadAdminData])

  useEffect(() => {
    const intervalId = window.setInterval(() => setCurrentTime(new Date()), 60 * 1000)
    return () => window.clearInterval(intervalId)
  }, [])

  useEffect(() => {
    if (!selectedRouteId) return undefined
    const timerId = window.setTimeout(() => loadStops(selectedRouteId), 0)
    return () => window.clearTimeout(timerId)
  }, [loadStops, selectedRouteId])

  useEffect(() => {
    const timerId = window.setTimeout(() => loadTripBoardings(boardingTripId), 0)
    return () => window.clearTimeout(timerId)
  }, [boardingTripId, loadTripBoardings])

  async function reviewUser(id, status) {
    try {
      await api.patch(`/api/admin/users/${id}/status`, { status })
      toast.success(`Account ${status}.`)
      await loadAdminData()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not update this account.'))
    }
  }

  async function createBus(event) {
    event.preventDefault()
    setBusyAction('bus')
    try {
      await api.post('/api/admin/buses', {
        ...busForm,
        capacity: Number(busForm.capacity),
      })
      toast.success('Bus added to the fleet.')
      setBusForm(emptyBus)
      await loadAdminData()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not add this bus.'))
    } finally {
      setBusyAction('')
    }
  }

  async function createRoute(event) {
    event.preventDefault()
    setBusyAction('route')
    try {
      const { data } = await api.post('/api/admin/routes', routeForm)
      toast.success('Route created.')
      setRouteForm(emptyRoute)
      setSelectedRouteId(String(data.id))
      await loadAdminData()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not create this route.'))
    } finally {
      setBusyAction('')
    }
  }

  async function createStop(event) {
    event.preventDefault()
    if (!selectedRouteId) {
      toast.error('Create or select a route first.')
      return
    }
    setBusyAction('stop')
    try {
      await api.post(`/api/admin/routes/${selectedRouteId}/stops`, {
        ...stopForm,
        stop_order: Number(stopForm.stop_order),
        latitude: Number(stopForm.latitude),
        longitude: Number(stopForm.longitude),
      })
      toast.success('Stop added to the route.')
      setStopForm((current) => ({
        ...current,
        stop_name: '',
        stop_order: String(Number(current.stop_order) + 1),
        latitude: '',
        longitude: '',
        planned_arrival_time: '',
      }))
      await loadStops(selectedRouteId)
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not add this stop.'))
    } finally {
      setBusyAction('')
    }
  }

  async function createTrip(event) {
    event.preventDefault()
    setBusyAction('trip')
    try {
      await api.post('/api/admin/trips', {
        bus_id: Number(tripForm.bus_id),
        route_id: Number(tripForm.route_id),
        driver_id: Number(tripForm.driver_id),
      })
      toast.success('Trip assigned to the driver.')
      setTripForm({ bus_id: '', route_id: '', driver_id: '' })
      await loadAdminData()
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not assign this trip.'))
    } finally {
      setBusyAction('')
    }
  }

  async function createAnnouncement(event) {
    event.preventDefault()
    setBusyAction('announcement')
    try {
      await api.post('/api/admin/notifications', {
        title: announcementForm.title,
        message: announcementForm.message,
        route_id: announcementForm.route_id ? Number(announcementForm.route_id) : null,
      })
      toast.success('Announcement broadcast.')
      setAnnouncementForm({ title: '', message: '', route_id: '' })
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not send this announcement.'))
    } finally {
      setBusyAction('')
    }
  }

  async function sendBroadcast(event) {
    event.preventDefault()
    setBusyAction('broadcast')
    try {
      const { data } = await api.post('/api/admin/notifications/broadcast', broadcastForm)
      setBroadcastForm({ title: '', message: '', targetRole: 'all' })
      const savedMessage = data.notificationSaved
        ? 'Announcement saved'
        : 'Notification request processed'

      if (data.push.status === 'sent') {
        toast.success(`Notification sent to ${data.push.successCount} device(s).`)
      } else if (data.push.status === 'partial') {
        toast.info(`${savedMessage}; push reached ${data.push.successCount} of ${data.push.tokenCount} devices.`)
      } else if (data.push.status === 'failed') {
        toast.error(`${savedMessage}, but Firebase could not deliver the push notification.`)
      } else if (data.push.status === 'disabled') {
        toast.info(`${savedMessage}, but push notifications are not configured on the server.`)
      } else if (data.push.status === 'no_tokens') {
        toast.info(`${savedMessage}, but no recipients have enabled push alerts.`)
      }
    } catch (error) {
      toast.error(getErrorMessage(error, 'Could not send this notification.'))
    } finally {
      setBusyAction('')
    }
  }

  const drivers = approvedUsers.filter((item) => item.role === 'driver')
  const registeredStudents = registeredUsers.filter((item) => item.role?.toLowerCase() === 'student')
  const registeredDrivers = registeredUsers.filter((item) => item.role?.toLowerCase() === 'driver')
  const greeting = currentTime.getHours() < 12
    ? 'Good morning'
    : currentTime.getHours() < 17
      ? 'Good afternoon'
      : 'Good evening'

  return (
    <DashboardLayout
      user={user}
      onLogout={onLogout}
      headerAction={<InstallAppButton />}
    >
      <section className="welcome-row">
        <div>
          <span className="eyebrow">FLEET OVERVIEW</span>
          <h1>{greeting}, Admin.</h1>
          <p>Keep routes, drivers, and campus riders moving together.</p>
        </div>
        <button className="button button--outline" onClick={loadAdminData} type="button">↻ Refresh workspace</button>
      </section>

      <section className="admin-stats-grid">
        <article className="admin-stat-card"><span className="admin-stat-symbol admin-stat-symbol--amber">◉</span><div><span className="summary-label">AWAITING REVIEW</span><strong>{pendingUsers.length}</strong><small>Student & driver accounts</small></div></article>
        <article className="admin-stat-card"><span className="admin-stat-symbol admin-stat-symbol--green">▣</span><div><span className="summary-label">FLEET</span><strong>{buses.length}</strong><small>Registered buses</small></div></article>
        <article className="admin-stat-card"><span className="admin-stat-symbol admin-stat-symbol--blue">⌖</span><div><span className="summary-label">ROUTES</span><strong>{routes.length}</strong><small>Campus journeys</small></div></article>
        <article className="admin-stat-card"><span className="admin-stat-symbol admin-stat-symbol--purple">↗</span><div><span className="summary-label">TRIPS</span><strong>{trips.length}</strong><small>Scheduled & active</small></div></article>
        <article className="admin-stat-card"><span className="admin-stat-symbol admin-stat-symbol--blue">♙</span><div><span className="summary-label">TOTAL REGISTERED STUDENTS</span><strong>{registeredUsersLoading || registeredUsersError ? '—' : registeredStudents.length}</strong><small>Student accounts</small></div></article>
        <article className="admin-stat-card"><span className="admin-stat-symbol admin-stat-symbol--purple">♟</span><div><span className="summary-label">TOTAL REGISTERED DRIVERS</span><strong>{registeredUsersLoading || registeredUsersError ? '—' : registeredDrivers.length}</strong><small>Driver accounts</small></div></article>
      </section>

      <section className="admin-management-grid registered-users-grid">
        {[
          { title: 'Registered Students Details', users: registeredStudents },
          { title: 'Registered Drivers Details', users: registeredDrivers },
        ].map(({ title, users }) => (
          <article className="panel admin-section" key={title}>
            <div className="panel-heading">
              <div><span className="eyebrow">REGISTERED ACCOUNTS</span><h2>{title}</h2></div>
              <span className="management-count">{users.length}</span>
            </div>
            {registeredUsersError ? (
              <div className="field-hint" role="alert">{registeredUsersError}</div>
            ) : registeredUsersLoading ? (
              <div className="loading-row"><span className="spinner" /> Loading registered users…</div>
            ) : users.length === 0 ? (
              <div className="empty-state empty-state--compact"><p>No registered {title.includes('Students') ? 'students' : 'drivers'} yet.</p></div>
            ) : (
              <div className="responsive-table-wrap">
                <table className="data-table">
                  <thead><tr><th>ID</th><th>Name</th><th>Email / Identifier</th><th>Registered Date / Status</th></tr></thead>
                  <tbody>
                    {users.map((registeredUser) => (
                      <tr key={registeredUser.id}>
                        <td>{registeredUser.id}</td>
                        <td>{registeredUser.name}</td>
                        <td>{registeredUser.email}</td>
                        <td>{registeredUser.created_at
                          ? new Date(registeredUser.created_at).toLocaleDateString()
                          : registeredUser.status
                            ? `${registeredUser.status.charAt(0).toUpperCase()}${registeredUser.status.slice(1)}`
                            : '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </article>
        ))}
      </section>

      <section className="panel admin-section approvals-section">
        <div className="panel-heading">
          <div><span className="eyebrow">ACCOUNT ACCESS</span><h2>Pending approvals</h2></div>
          <span className="count-chip">{pendingUsers.length} waiting</span>
        </div>
        {loading ? (
          <div className="loading-row"><span className="spinner" /> Loading approvals…</div>
        ) : pendingUsers.length === 0 ? (
          <div className="empty-state empty-state--compact"><span className="empty-icon">✓</span><p>You’re all caught up. No pending accounts.</p></div>
        ) : (
          <div className="responsive-table-wrap">
            <table className="data-table">
              <thead><tr><th>Applicant</th><th>Role</th><th>Route</th><th>Requested</th><th className="table-actions-heading">Review</th></tr></thead>
              <tbody>
                {pendingUsers.map((pendingUser) => (
                  <tr key={pendingUser.id}>
                    <td><div className="table-person"><span className="avatar avatar--small">{pendingUser.name?.slice(0, 1)}</span><span><strong>{pendingUser.name}</strong><small>{pendingUser.email}</small></span></div></td>
                    <td><span className={`role-tag role-tag--${pendingUser.role}`}>{pendingUser.role}</span></td>
                    <td>{routes.find((route) => route.id === pendingUser.route_id)?.route_name || 'Not assigned'}</td>
                    <td>{pendingUser.created_at ? new Date(pendingUser.created_at).toLocaleDateString() : '—'}</td>
                    <td><div className="table-action-buttons">
                      <button className="button button--approve button--small" onClick={() => reviewUser(pendingUser.id, 'approved')} type="button">Approve</button>
                      <button className="button button--reject button--small" onClick={() => reviewUser(pendingUser.id, 'rejected')} type="button">Reject</button>
                    </div></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="admin-management-grid">
        <article className="panel admin-section">
          <div className="panel-heading"><div><span className="eyebrow">FLEET MANAGEMENT</span><h2>Buses</h2></div><span className="management-count">{buses.length}</span></div>
          <form className="admin-form" onSubmit={createBus}>
            <label className="field"><span>Bus number</span><input maxLength="50" onChange={(event) => setBusForm({ ...busForm, bus_number: event.target.value })} placeholder="e.g. BITM-02" required value={busForm.bus_number} /></label>
            <div className="field-row">
              <label className="field"><span>Capacity</span><input max="65535" min="1" onChange={(event) => setBusForm({ ...busForm, capacity: event.target.value })} placeholder="50" required type="number" value={busForm.capacity} /></label>
              <label className="field"><span>Status</span><select onChange={(event) => setBusForm({ ...busForm, status: event.target.value })} value={busForm.status}><option value="active">Active</option><option value="maintenance">Maintenance</option><option value="inactive">Inactive</option></select></label>
            </div>
            <button className="button button--primary button--wide" disabled={busyAction === 'bus'} type="submit">{busyAction === 'bus' ? 'Saving…' : 'Add bus'}</button>
          </form>
          <div className="compact-list">
            {buses.length === 0 ? <p className="muted-copy">No buses added yet.</p> : buses.map((bus) => (
              <div className="compact-list-row" key={bus.id}><span className="list-row-icon">▣</span><span><strong>{bus.bus_number}</strong><small>Capacity {bus.capacity}</small></span><span className={`trip-status trip-status--${bus.status === 'active' ? 'active' : 'scheduled'}`}>{bus.status}</span></div>
            ))}
          </div>
        </article>

        <article className="panel admin-section">
          <div className="panel-heading"><div><span className="eyebrow">ROUTE MANAGEMENT</span><h2>Routes & stops</h2></div><span className="management-count">{routes.length}</span></div>
          <form className="admin-form" onSubmit={createRoute}>
            <label className="field"><span>Route name</span><input maxLength="150" onChange={(event) => setRouteForm({ ...routeForm, route_name: event.target.value })} placeholder="Ballari City Route" required value={routeForm.route_name} /></label>
            <div className="field-row">
              <label className="field"><span>Depot</span><input maxLength="150" onChange={(event) => setRouteForm({ ...routeForm, depot_name: event.target.value })} placeholder="Ballari Depot" required value={routeForm.depot_name} /></label>
              <label className="field"><span>Campus</span><input maxLength="150" onChange={(event) => setRouteForm({ ...routeForm, campus_name: event.target.value })} placeholder="BITM Campus" required value={routeForm.campus_name} /></label>
            </div>
            <button className="button button--primary button--wide" disabled={busyAction === 'route'} type="submit">{busyAction === 'route' ? 'Saving…' : 'Create route'}</button>
          </form>
          <div className="route-selector-row">
            <label className="field"><span>Manage stops for</span><select disabled={routes.length === 0} onChange={(event) => { setStops([]); setSelectedRouteId(event.target.value) }} value={selectedRouteId}><option value="">Select a route</option>{routes.map((route) => <option key={route.id} value={route.id}>{route.route_name}</option>)}</select></label>
          </div>
          <form className="admin-form admin-form--sub" onSubmit={createStop}>
            <label className="field"><span>Stop name</span><input maxLength="150" onChange={(event) => setStopForm({ ...stopForm, stop_name: event.target.value })} placeholder="Royal Circle" required value={stopForm.stop_name} /></label>
            <div className="field-row">
              <label className="field"><span>Order</span><input max="65535" min="1" onChange={(event) => setStopForm({ ...stopForm, stop_order: event.target.value })} required type="number" value={stopForm.stop_order} /></label>
              <label className="field"><span>Planned arrival</span><input onChange={(event) => setStopForm({ ...stopForm, planned_arrival_time: event.target.value })} required type="time" value={stopForm.planned_arrival_time} /></label>
            </div>
            <div className="field-row">
              <label className="field"><span>Latitude</span><input max="90" min="-90" onChange={(event) => setStopForm({ ...stopForm, latitude: event.target.value })} required step="any" type="number" value={stopForm.latitude} /></label>
              <label className="field"><span>Longitude</span><input max="180" min="-180" onChange={(event) => setStopForm({ ...stopForm, longitude: event.target.value })} required step="any" type="number" value={stopForm.longitude} /></label>
            </div>
            <button className="button button--outline button--wide" disabled={!selectedRouteId || busyAction === 'stop'} type="submit">{busyAction === 'stop' ? 'Saving…' : 'Add stop'}</button>
          </form>
          <div className="compact-list stop-compact-list">
            {stops.length === 0 ? <p className="muted-copy">No stops on this route yet.</p> : stops.map((stop) => (
              <div className="compact-list-row" key={stop.id}><span className="stop-order-number">{String(stop.stop_order).padStart(2, '0')}</span><span><strong>{stop.stop_name}</strong><small>{stop.planned_arrival_time}</small></span><span className="coordinate-copy">{Number(stop.latitude).toFixed(3)}, {Number(stop.longitude).toFixed(3)}</span></div>
            ))}
          </div>
        </article>

        <article className="panel admin-section">
          <div className="panel-heading"><div><span className="eyebrow">DRIVER ASSIGNMENT</span><h2>Schedule a trip</h2></div><span className="tool-icon tool-icon--blue">↗</span></div>
          <form className="admin-form" onSubmit={createTrip}>
            <label className="field"><span>Bus</span><select onChange={(event) => setTripForm({ ...tripForm, bus_id: event.target.value })} required value={tripForm.bus_id}><option value="">Select a bus</option>{buses.map((bus) => <option key={bus.id} value={bus.id}>{bus.bus_number} · {bus.capacity} seats</option>)}</select></label>
            <label className="field"><span>Route</span><select onChange={(event) => setTripForm({ ...tripForm, route_id: event.target.value })} required value={tripForm.route_id}><option value="">Select a route</option>{routes.map((route) => <option key={route.id} value={route.id}>{route.route_name}</option>)}</select></label>
            <label className="field"><span>Approved driver</span><select onChange={(event) => setTripForm({ ...tripForm, driver_id: event.target.value })} required value={tripForm.driver_id}><option value="">Select a driver</option>{drivers.map((driver) => <option key={driver.id} value={driver.id}>{driver.name} · {driver.email}</option>)}</select></label>
            {drivers.length === 0 && <p className="field-hint">Approve a driver account before assigning a trip.</p>}
            <button className="button button--primary button--wide" disabled={busyAction === 'trip' || drivers.length === 0 || buses.length === 0 || routes.length === 0} type="submit">{busyAction === 'trip' ? 'Assigning…' : 'Assign trip'}</button>
          </form>
          <div className="compact-list">
            {trips.length === 0 ? <p className="muted-copy">No trips scheduled yet.</p> : trips.map((trip) => (
              <div className="compact-list-row" key={trip.id}><span className="list-row-icon">↗</span><span><strong>{trip.route_name}</strong><small>{trip.bus_number} · {trip.driver_name}</small></span><span className={`trip-status trip-status--${trip.status}`}>{trip.status}</span></div>
            ))}
          </div>
        </article>

        <article className="panel admin-section announcement-panel">
          <div className="panel-heading"><div><span className="eyebrow">CAMPUS-WIDE UPDATE</span><h2>Broadcast announcement</h2></div><span className="tool-icon tool-icon--orange">✳</span></div>
          <p className="panel-intro">Send a message to everyone or target one route.</p>
          <form className="admin-form" onSubmit={createAnnouncement}>
            <label className="field"><span>Title</span><input maxLength="200" onChange={(event) => setAnnouncementForm({ ...announcementForm, title: event.target.value })} placeholder="Campus transport update" required value={announcementForm.title} /></label>
            <label className="field"><span>Message</span><textarea maxLength="60000" onChange={(event) => setAnnouncementForm({ ...announcementForm, message: event.target.value })} placeholder="Share an important update with your riders…" required rows="4" value={announcementForm.message} /></label>
            <label className="field"><span>Audience</span><select onChange={(event) => setAnnouncementForm({ ...announcementForm, route_id: event.target.value })} value={announcementForm.route_id}><option value="">All routes</option>{routes.map((route) => <option key={route.id} value={route.id}>{route.route_name}</option>)}</select></label>
            <button className="button button--primary button--wide" disabled={busyAction === 'announcement'} type="submit">{busyAction === 'announcement' ? 'Sending…' : 'Send announcement'}</button>
          </form>
        </article>

        <article className="panel admin-section announcement-panel">
          <div className="panel-heading"><div><span className="eyebrow">PUSH NOTIFICATIONS</span><h2>Send Announcement</h2></div><span className="tool-icon tool-icon--orange">✳</span></div>
          <p className="panel-intro">Send a push alert to all users, students, or drivers.</p>
          <form className="admin-form" onSubmit={sendBroadcast}>
            <label className="field"><span>Title</span><input maxLength="200" onChange={(event) => setBroadcastForm({ ...broadcastForm, title: event.target.value })} placeholder="Campus transport update" required value={broadcastForm.title} /></label>
            <label className="field"><span>Message</span><textarea maxLength="4000" onChange={(event) => setBroadcastForm({ ...broadcastForm, message: event.target.value })} placeholder="Share an important update with your audience…" required rows="4" value={broadcastForm.message} /></label>
            <label className="field"><span>Target audience</span><select onChange={(event) => setBroadcastForm({ ...broadcastForm, targetRole: event.target.value })} value={broadcastForm.targetRole}><option value="all">All users</option><option value="students">Students only</option><option value="drivers">Drivers only</option></select></label>
            <button className="button button--primary button--wide" disabled={busyAction === 'broadcast'} type="submit">{busyAction === 'broadcast' ? 'Sending…' : 'Send Notification'}</button>
          </form>
        </article>

        <article className="panel admin-section boarding-admin-panel">
          <div className="panel-heading">
            <div><span className="eyebrow">PASSENGER MANIFEST</span><h2>Trip boarding records</h2></div>
            <span className="count-chip">{boardingCount} boarded</span>
          </div>
          <div className="route-selector-row">
            <label className="field">
              <span>Trip</span>
              <select
                disabled={trips.length === 0}
                onChange={(event) => setBoardingTripId(event.target.value)}
                value={boardingTripId}
              >
                <option value="">Select a trip</option>
                {trips.map((trip) => (
                  <option key={trip.id} value={trip.id}>
                    #{trip.id} · {trip.route_name} · {trip.status}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button button--quiet button--small"
              disabled={!boardingTripId}
              onClick={() => loadTripBoardings()}
              type="button"
            >
              ↻ Refresh
            </button>
          </div>
          {tripBoardings.length === 0 ? (
            <div className="empty-state empty-state--compact">
              <p>{boardingTripId ? 'No students have boarded this trip yet.' : 'Select a trip to view its passengers.'}</p>
            </div>
          ) : (
            <div className="boarding-roster-list">
              {tripBoardings.map((boarding) => (
                <div className="boarding-roster-row" key={boarding.id}>
                  <span className="avatar avatar--small">{boarding.student_name?.slice(0, 1) || 'S'}</span>
                  <span>
                    <strong>{boarding.student_name}</strong>
                    <small>{boarding.student_identifier}</small>
                  </span>
                  <time>{new Date(boarding.boarded_at).toLocaleString()}</time>
                </div>
              ))}
            </div>
          )}
        </article>
      </section>
    </DashboardLayout>
  )
}

export default AdminDashboard
