import "dotenv/config";
import bcrypt from "bcryptjs";
import cors from "cors";
import { createHash, randomBytes } from "node:crypto";
import express from "express";
import jwt from "jsonwebtoken";
import nodemailer from "nodemailer";
import pool from "./db.js";
import {
  calculateEta,
  DEFAULT_BUS_SPEED_KMPH,
  haversineDistanceKm,
} from "./geo.js";
import { requireRole, verifyJwt } from "./middleware/auth.js";
import {
  sendRoutePush,
  sendRoleBroadcast,
  sendUserPush,
  subscribeTokenToRoute,
} from "./push.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const allowedRoles = new Set(["student", "driver"]);
const allowedStatuses = new Set(["pending", "approved", "rejected"]);
const allowedBroadcastRoles = new Set(["all", "students", "drivers"]);
const ROAD_ROUTE_CACHE_TTL_MS = 20_000;
const ROAD_ROUTE_CACHE_LIMIT = 1_000;
const ROAD_ROUTE_GRID_METERS = 50;
const roadRouteCache = new Map();
const configuredCorsOrigins = process.env.CORS_ORIGINS
  ?.split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);
const corsOptions =
  process.env.CORS_ORIGINS === undefined
    ? undefined
    : {
        origin(origin, callback) {
          const isAllowed =
            !origin ||
            origin === "http://localhost:5173" ||
            configuredCorsOrigins.includes(origin);
          callback(null, isAllowed);
        },
      };

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

async function attemptPush(label, send) {
  try {
    await send();
  } catch (error) {
    console.error(`Firebase push delivery failed (${label}):`, error.message);
  }
}

function createPassengerEventAlerts({
  event,
  studentName,
  tripId,
  stopName,
  occurredAt,
}) {
  const eventDate = occurredAt instanceof Date ? occurredAt : new Date(occurredAt);
  const eventTime = Number.isNaN(eventDate.getTime())
    ? String(occurredAt)
    : eventDate.toISOString();
  const isBoarding = event === "boarded";
  const verb = isBoarding ? "boarded" : "deboarded";
  const studentTitle = isBoarding ? "Boarding Confirmed" : "Deboarding Confirmed";
  const driverTitle = `Student ${isBoarding ? "Boarded" : "Deboarded"}: ${studentName}`;
  const location = isBoarding ? ` at ${stopName || "an unspecified stop"}` : "";

  return {
    student: {
      title: studentTitle,
      message: `You ${verb} trip #${tripId}${location} at ${eventTime}.`,
      type: isBoarding ? "boarding_confirmed" : "deboarding_confirmed",
    },
    driver: {
      title: driverTitle,
      message: `${studentName} ${verb} trip #${tripId}${location} at ${eventTime}.`,
      type: isBoarding ? "student_boarded" : "student_deboarded",
    },
  };
}

async function savePassengerEventNotifications(connection, studentId, driverId, alerts) {
  for (const [userId, alert] of [
    [studentId, alerts.student],
    [driverId, alerts.driver],
  ]) {
    await connection.execute(
      `INSERT INTO notifications (user_id, title, message, type)
       VALUES (?, ?, ?, ?)`,
      [userId, alert.title, alert.message, alert.type],
    );
  }
}

async function sendPassengerEventPushes(pool, studentId, driverId, tripId, alerts) {
  await Promise.all([
    attemptPush(`passenger event for student ${studentId}`, () =>
      sendUserPush(pool, studentId, alerts.student.title, alerts.student.message, {
        tripId,
        type: alerts.student.type,
      }),
    ),
    attemptPush(`passenger event for driver ${driverId}`, () =>
      sendUserPush(pool, driverId, alerts.driver.title, alerts.driver.message, {
        tripId,
        type: alerts.driver.type,
      }),
    ),
  ]);
}

function snapCoordinateToGrid(latitude, longitude) {
  const latitudeStep = ROAD_ROUTE_GRID_METERS / 111_320;
  const longitudeStep =
    ROAD_ROUTE_GRID_METERS /
    (111_320 * Math.max(Math.cos((latitude * Math.PI) / 180), 0.01));

  return {
    latitude: Math.round(latitude / latitudeStep) * latitudeStep,
    longitude: Math.round(longitude / longitudeStep) * longitudeStep,
  };
}

async function getRoadRouteMetrics(fromLatitude, fromLongitude, toLatitude, toLongitude) {
  const from = snapCoordinateToGrid(fromLatitude, fromLongitude);
  const to = snapCoordinateToGrid(toLatitude, toLongitude);
  const key = [
    from.latitude.toFixed(6),
    from.longitude.toFixed(6),
    to.latitude.toFixed(6),
    to.longitude.toFixed(6),
  ].join(",");
  const now = Date.now();

  for (const [cacheKey, entry] of roadRouteCache) {
    if (entry.expiresAt <= now) roadRouteCache.delete(cacheKey);
  }
  const cached = roadRouteCache.get(key);
  if (cached) return cached.promise ?? cached.metrics;

  const entry = {
    metrics: { distanceKm: null, durationSeconds: null },
    promise: null,
    expiresAt: now + ROAD_ROUTE_CACHE_TTL_MS,
  };
  const url =
    `https://router.project-osrm.org/route/v1/driving/` +
    `${from.longitude.toFixed(6)},${from.latitude.toFixed(6)};` +
    `${to.longitude.toFixed(6)},${to.latitude.toFixed(6)}?overview=false`;
  entry.promise = (async () => {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (response.ok) {
        const result = await response.json();
        const route = result.code === "Ok" ? result.routes?.[0] : null;
        if (route) {
          if (Number.isFinite(route.distance) && route.distance >= 0) {
            entry.metrics.distanceKm = route.distance / 1000;
          }
          if (Number.isFinite(route.duration) && route.duration >= 0) {
            entry.metrics.durationSeconds = route.duration;
          }
        }
      }
    } catch {
      // The tracking response marks the resulting Haversine fallback as estimated.
    }

    entry.promise = null;
    entry.expiresAt = Date.now() + ROAD_ROUTE_CACHE_TTL_MS;
    return entry.metrics;
  })();
  roadRouteCache.set(key, entry);
  while (roadRouteCache.size > ROAD_ROUTE_CACHE_LIMIT) {
    roadRouteCache.delete(roadRouteCache.keys().next().value);
  }
  return entry.promise;
}

function isCoordinatePair(latitude, longitude) {
  return (
    typeof latitude === "number" &&
    Number.isFinite(latitude) &&
    latitude >= -90 &&
    latitude <= 90 &&
    typeof longitude === "number" &&
    Number.isFinite(longitude) &&
    longitude >= -180 &&
    longitude <= 180
  );
}

function plannedTimeAsIso(time) {
  if (!time) return null;
  const [hours, minutes, seconds = 0] = String(time).split(":").map(Number);
  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    !Number.isInteger(seconds)
  ) {
    return null;
  }

  const date = new Date();
  date.setHours(hours, minutes, seconds, 0);
  return date.toISOString();
}

app.use(cors(corsOptions));
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
});

app.get("/api/public/routes", async (_req, res, next) => {
  try {
    const [routes] = await pool.execute(
      `SELECT id, route_name, depot_name, campus_name
       FROM routes ORDER BY id`,
    );
    return res.json({ routes });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/register", async (req, res, next) => {
  const { name, email, password, role, route_id: routeId = null } = req.body ?? {};
  const normalizedName = typeof name === "string" ? name.trim() : "";
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (
    !normalizedName ||
    !normalizedEmail ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) ||
    typeof password !== "string" ||
    password.length < 8 ||
    !allowedRoles.has(role) ||
    (routeId !== null && (!Number.isInteger(routeId) || routeId < 1))
  ) {
    return res.status(400).json({ error: "Invalid registration details" });
  }

  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const [result] = await pool.execute(
      `INSERT INTO users (name, email, password_hash, role, status, route_id)
       VALUES (?, ?, ?, ?, 'pending', ?)`,
      [normalizedName, normalizedEmail, passwordHash, role, routeId],
    );

    return res.status(201).json({
      message: "Registration submitted for approval",
      user: {
        id: result.insertId,
        name: normalizedName,
        email: normalizedEmail,
        role,
        status: "pending",
        route_id: routeId,
      },
    });
  } catch (error) {
    if (error.code === "ER_DUP_ENTRY") {
      return res.status(409).json({ error: "An account with this email already exists" });
    }
    if (error.code === "ER_NO_REFERENCED_ROW_2") {
      return res.status(400).json({ error: "The selected route does not exist" });
    }
    return next(error);
  }
});

app.post("/api/auth/login", async (req, res, next) => {
  const { email, password } = req.body ?? {};
  const normalizedEmail = typeof email === "string" ? email.trim().toLowerCase() : "";

  if (!normalizedEmail || typeof password !== "string") {
    return res.status(400).json({ error: "Email and password are required" });
  }

  try {
    const [rows] = await pool.execute(
      `SELECT id, name, email, password_hash, role, status, route_id
       FROM users WHERE email = ? LIMIT 1`,
      [normalizedEmail],
    );
    const user = rows[0];
    if (!user || !(await bcrypt.compare(password, user.password_hash))) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    if (user.status !== "approved") {
      return res.status(403).json({ error: `Account is ${user.status}` });
    }
    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ error: "Authentication is not configured" });
    }

    const token = jwt.sign(
      { role: user.role, route_id: user.route_id },
      process.env.JWT_SECRET,
      { subject: String(user.id), expiresIn: "1d" },
    );
    const { password_hash: _passwordHash, ...safeUser } = user;

    return res.json({ token, user: safeUser });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/forgot-password", async (req, res, next) => {
  const email =
    typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address" });
  }

  const genericMessage =
    "If an account exists for that email, password reset instructions will be sent.";

  try {
    const [users] = await pool.execute(
      "SELECT id, email FROM users WHERE email = ? LIMIT 1",
      [email],
    );
    const matchedUser = users[0];
    if (!matchedUser) return res.json({ message: genericMessage });

    const rawToken = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(rawToken).digest("hex");
    const connection = await pool.getConnection();
    let user;
    try {
      await connection.beginTransaction();
      const [lockedUsers] = await connection.execute(
        "SELECT id, email FROM users WHERE id = ? FOR UPDATE",
        [matchedUser.id],
      );
      user = lockedUsers[0];
      if (!user) {
        await connection.rollback();
        return res.json({ message: genericMessage });
      }
      await connection.execute(
        "DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL",
        [user.id],
      );
      await connection.execute(
        `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at)
         VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 15 MINUTE))`,
        [user.id, tokenHash],
      );
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }

    const frontendUrl = (process.env.FRONTEND_URL || "http://localhost:5173")
      .trim()
      .replace(/\/+$/, "");
    const resetUrl = `${frontendUrl}/reset-password?token=${rawToken}`;
    if (process.env.EMAIL_USER && process.env.EMAIL_APP_PASSWORD) {
      try {
        const transporter = nodemailer.createTransport({
          service: "gmail",
          auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_APP_PASSWORD,
          },
        });
        await transporter.sendMail({
          from: process.env.EMAIL_USER,
          to: user.email,
          subject: "Reset your Smart Bus password",
          text: `Use this link to reset your password. It expires in 15 minutes:\n\n${resetUrl}`,
          html: `<p>Use this link to reset your Smart Bus password. It expires in 15 minutes:</p><p><a href="${resetUrl}">Reset password</a></p>`,
        });
      } catch (error) {
        console.error("Could not send password reset email:", error.message);
      }
    } else {
      console.info(`Password reset URL for ${user.email}: ${resetUrl}`);
    }

    return res.json({ message: genericMessage });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/auth/reset-password", async (req, res, next) => {
  const { token, newPassword } = req.body ?? {};
  if (
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/i.test(token) ||
    typeof newPassword !== "string" ||
    newPassword.length < 8
  ) {
    return res.status(400).json({
      error: "A valid reset token and a password of at least 8 characters are required",
    });
  }

  const tokenHash = createHash("sha256").update(token).digest("hex");
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [tokens] = await connection.execute(
      `SELECT id, user_id
       FROM password_reset_tokens
       WHERE token_hash = ? AND used_at IS NULL AND expires_at > NOW()
       LIMIT 1
       FOR UPDATE`,
      [tokenHash],
    );
    const resetToken = tokens[0];
    if (!resetToken) {
      await connection.rollback();
      return res.status(400).json({ error: "This password reset link is invalid or expired" });
    }

    const passwordHash = await bcrypt.hash(newPassword, 12);
    await connection.execute(
      "UPDATE users SET password_hash = ? WHERE id = ?",
      [passwordHash, resetToken.user_id],
    );
    await connection.execute(
      "UPDATE password_reset_tokens SET used_at = NOW() WHERE id = ?",
      [resetToken.id],
    );
    await connection.commit();
    return res.json({ message: "Password reset successfully. You can now sign in." });
  } catch (error) {
    await connection.rollback();
    return next(error);
  } finally {
    connection.release();
  }
});

app.get(
  "/api/admin/users",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const scope = req.query.scope;
    if (scope !== undefined && scope !== "registered") {
      return res.status(400).json({ error: "Invalid user scope filter" });
    }

    if (scope === "registered") {
      try {
        const [rows] = await pool.execute(
          `SELECT id, name, email, role, status
           FROM users
           WHERE LOWER(role) IN ('student', 'driver')
           ORDER BY id ASC`,
        );
        return res.json({ users: rows });
      } catch (error) {
        return next(error);
      }
    }

    const status = req.query.status ?? "pending";
    if (typeof status !== "string" || !allowedStatuses.has(status)) {
      return res.status(400).json({ error: "Invalid user status filter" });
    }

    try {
      const [users] = await pool.execute(
        `SELECT id, name, email, role, status, route_id, created_at
         FROM users WHERE status = ? ORDER BY created_at ASC`,
        [status],
      );
      return res.json({ users });
    } catch (error) {
      return next(error);
    }
  },
);

app.patch(
  "/api/admin/users/:id/status",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const userId = Number(req.params.id);
    const { status } = req.body ?? {};

    if (!Number.isInteger(userId) || userId < 1) {
      return res.status(400).json({ error: "Invalid user id" });
    }
    if (status !== "approved" && status !== "rejected") {
      return res.status(400).json({ error: "Status must be approved or rejected" });
    }

    try {
      const [result] = await pool.execute(
        `UPDATE users SET status = ?
         WHERE id = ? AND role IN ('student', 'driver')`,
        [status, userId],
      );
      if (result.affectedRows === 0) {
        const [users] = await pool.execute(
          "SELECT id FROM users WHERE id = ? AND role IN ('student', 'driver')",
          [userId],
        );
        if (users.length === 0) {
          return res.status(404).json({ error: "Student or driver account not found" });
        }
      }

      return res.json({ id: userId, status });
    } catch (error) {
      return next(error);
    }
  },
);

app.patch(
  "/api/admin/users/:id/route",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const userId = Number(req.params.id);
    const body = req.body ?? {};
    const routeId = body.route_id ?? body.routeId;

    if (!isPositiveInteger(userId)) {
      return res.status(400).json({ error: "Invalid user id" });
    }
    if (!isPositiveInteger(routeId)) {
      return res.status(400).json({ error: "A valid route_id is required" });
    }

    try {
      const [routes] = await pool.execute(
        "SELECT id FROM routes WHERE id = ?",
        [routeId],
      );
      if (routes.length === 0) {
        return res.status(404).json({ error: "Route not found" });
      }

      const [students] = await pool.execute(
        "SELECT id FROM users WHERE id = ? AND role = 'student'",
        [userId],
      );
      if (students.length === 0) {
        return res.status(404).json({ error: "Student account not found" });
      }

      await pool.execute(
        "UPDATE users SET route_id = ? WHERE id = ? AND role = 'student'",
        [routeId, userId],
      );
      return res.json({
        id: userId,
        route_id: routeId,
        message: "Route assigned successfully",
      });
    } catch (error) {
      if (error.code === "ER_NO_REFERENCED_ROW_2") {
        return res.status(404).json({ error: "Route not found" });
      }
      return next(error);
    }
  },
);

app.get(
  "/api/admin/buses",
  verifyJwt,
  requireRole("admin"),
  async (_req, res, next) => {
    try {
      const [buses] = await pool.execute(
        "SELECT id, bus_number, capacity, status FROM buses ORDER BY id",
      );
      return res.json({ buses });
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/admin/buses",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const { bus_number: busNumber, capacity, status = "active" } = req.body ?? {};
    const normalizedBusNumber =
      typeof busNumber === "string" ? busNumber.trim() : "";

    if (
      !normalizedBusNumber ||
      normalizedBusNumber.length > 50 ||
      !Number.isInteger(capacity) ||
      capacity < 1 ||
      capacity > 65535 ||
      typeof status !== "string" ||
      !status.trim() ||
      status.trim().length > 32
    ) {
      return res.status(400).json({ error: "Invalid bus details" });
    }

    try {
      const [result] = await pool.execute(
        "INSERT INTO buses (bus_number, capacity, status) VALUES (?, ?, ?)",
        [normalizedBusNumber, capacity, status.trim()],
      );
      return res.status(201).json({
        id: result.insertId,
        bus_number: normalizedBusNumber,
        capacity,
        status: status.trim(),
      });
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "Bus number already exists" });
      }
      return next(error);
    }
  },
);

app.get(
  "/api/admin/routes",
  verifyJwt,
  requireRole("admin"),
  async (_req, res, next) => {
    try {
      const [routes] = await pool.execute(
        "SELECT id, route_name, depot_name, campus_name FROM routes ORDER BY id",
      );
      return res.json({ routes });
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/admin/routes",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const { route_name: routeName, depot_name: depotName, campus_name: campusName } =
      req.body ?? {};
    const routeDetails = [routeName, depotName, campusName].map((value) =>
      typeof value === "string" ? value.trim() : "",
    );

    if (
      routeDetails.some((value) => !value || value.length > 150)
    ) {
      return res.status(400).json({ error: "Invalid route details" });
    }

    try {
      const [result] = await pool.execute(
        `INSERT INTO routes (route_name, depot_name, campus_name)
         VALUES (?, ?, ?)`,
        routeDetails,
      );
      return res.status(201).json({
        id: result.insertId,
        route_name: routeDetails[0],
        depot_name: routeDetails[1],
        campus_name: routeDetails[2],
      });
    } catch (error) {
      return next(error);
    }
  },
);

app.get(
  "/api/admin/routes/:routeId/stops",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const routeId = Number(req.params.routeId);
    if (!isPositiveInteger(routeId)) {
      return res.status(400).json({ error: "Invalid route id" });
    }

    try {
      const [routes] = await pool.execute(
        "SELECT id FROM routes WHERE id = ?",
        [routeId],
      );
      if (routes.length === 0) {
        return res.status(404).json({ error: "Route not found" });
      }

      const [stops] = await pool.execute(
        `SELECT id, route_id, stop_name, stop_order, latitude, longitude,
                planned_arrival_time
         FROM route_stops WHERE route_id = ? ORDER BY stop_order`,
        [routeId],
      );
      return res.json({ stops });
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/admin/routes/:routeId/stops",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const routeId = Number(req.params.routeId);
    const {
      stop_name: stopName,
      stop_order: stopOrder,
      latitude,
      longitude,
      planned_arrival_time: plannedArrivalTime,
    } = req.body ?? {};
    const normalizedStopName = typeof stopName === "string" ? stopName.trim() : "";
    const normalizedArrivalTime =
      typeof plannedArrivalTime === "string" ? plannedArrivalTime.trim() : "";

    if (
      !isPositiveInteger(routeId) ||
      !normalizedStopName ||
      normalizedStopName.length > 150 ||
      !Number.isInteger(stopOrder) ||
      stopOrder < 1 ||
      stopOrder > 65535 ||
      !isCoordinatePair(latitude, longitude) ||
      !/^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(normalizedArrivalTime)
    ) {
      return res.status(400).json({ error: "Invalid stop details" });
    }

    try {
      const [result] = await pool.execute(
        `INSERT INTO route_stops
           (route_id, stop_name, stop_order, latitude, longitude, planned_arrival_time)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          routeId,
          normalizedStopName,
          stopOrder,
          latitude,
          longitude,
          normalizedArrivalTime.length === 5
            ? `${normalizedArrivalTime}:00`
            : normalizedArrivalTime,
        ],
      );
      return res.status(201).json({
        id: result.insertId,
        route_id: routeId,
        stop_name: normalizedStopName,
        stop_order: stopOrder,
        latitude,
        longitude,
        planned_arrival_time:
          normalizedArrivalTime.length === 5
            ? `${normalizedArrivalTime}:00`
            : normalizedArrivalTime,
      });
    } catch (error) {
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "That stop order is already in use" });
      }
      if (error.code === "ER_NO_REFERENCED_ROW_2") {
        return res.status(404).json({ error: "Route not found" });
      }
      return next(error);
    }
  },
);

app.get(
  "/api/admin/trips",
  verifyJwt,
  requireRole("admin"),
  async (_req, res, next) => {
    try {
      const [trips] = await pool.execute(
        `SELECT t.id, t.bus_id, b.bus_number, t.route_id, r.route_name,
                t.driver_id, u.name AS driver_name, t.status, t.started_at,
                t.reached_campus_at, t.delay_minutes
         FROM trips t
         JOIN buses b ON b.id = t.bus_id
         JOIN routes r ON r.id = t.route_id
         JOIN users u ON u.id = t.driver_id
         ORDER BY t.id DESC`,
      );
      return res.json({ trips });
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/admin/trips",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const {
      bus_id: busId,
      route_id: routeId,
      driver_id: driverId,
    } = req.body ?? {};

    if (
      !isPositiveInteger(busId) ||
      !isPositiveInteger(routeId) ||
      !isPositiveInteger(driverId)
    ) {
      return res.status(400).json({ error: "Valid bus_id, route_id, and driver_id are required" });
    }

    try {
      const [drivers] = await pool.execute(
        `SELECT id FROM users
         WHERE id = ? AND role = 'driver' AND status = 'approved'`,
        [driverId],
      );
      if (drivers.length === 0) {
        return res.status(400).json({ error: "An approved driver account is required" });
      }

      const [result] = await pool.execute(
        `INSERT INTO trips (bus_id, route_id, driver_id)
         VALUES (?, ?, ?)`,
        [busId, routeId, driverId],
      );
      return res.status(201).json({
        id: result.insertId,
        bus_id: busId,
        route_id: routeId,
        driver_id: driverId,
        status: "scheduled",
      });
    } catch (error) {
      if (error.code === "ER_NO_REFERENCED_ROW_2") {
        return res.status(400).json({ error: "The selected bus or route does not exist" });
      }
      return next(error);
    }
  },
);

async function getTripStopProgress(trip) {
  const [routeStops] = await pool.execute(
    `SELECT id, route_id, stop_name, stop_order, latitude, longitude,
            planned_arrival_time
     FROM route_stops WHERE route_id = ? ORDER BY stop_order`,
    [trip.route_id],
  );
  let locationHistory = [];
  if (trip.id && trip.started_at) {
    const [locations] = await pool.execute(
      `SELECT latitude, longitude, recorded_at
       FROM live_locations
       WHERE trip_id = ? AND recorded_at >= ?
       ORDER BY recorded_at ASC, id ASC`,
      [trip.id, trip.started_at],
    );
    locationHistory = locations;
  }

  const reachedAtByStop = new Map();
  for (const location of locationHistory) {
    for (const stop of routeStops) {
      if (reachedAtByStop.has(stop.id)) continue;
      const distanceKm = haversineDistanceKm(
        Number(location.latitude),
        Number(location.longitude),
        Number(stop.latitude),
        Number(stop.longitude),
      );
      if (distanceKm <= 0.2) {
        reachedAtByStop.set(stop.id, location.recorded_at);
      }
    }
  }

  const finalStop = routeStops[routeStops.length - 1] ?? null;
  if (
    finalStop &&
    trip.reached_campus_at &&
    !reachedAtByStop.has(finalStop.id)
  ) {
    reachedAtByStop.set(finalStop.id, trip.reached_campus_at);
  }

  const latestLocation = locationHistory[locationHistory.length - 1] ?? null;
  const nextUnreachedStopId =
    routeStops.find((stop) => !reachedAtByStop.has(stop.id))?.id ?? null;
  const stops = routeStops.map((stop) => {
    const reachedAt = reachedAtByStop.get(stop.id) ?? null;
    const distanceKm = latestLocation
      ? haversineDistanceKm(
          Number(latestLocation.latitude),
          Number(latestLocation.longitude),
          Number(stop.latitude),
          Number(stop.longitude),
        )
      : null;
    const arriving =
      !reachedAt &&
      stop.id === nextUnreachedStopId &&
      distanceKm !== null &&
      distanceKm <= 0.3;

    return {
      ...stop,
      latitude: Number(stop.latitude),
      longitude: Number(stop.longitude),
      status: reachedAt ? "reached" : arriving ? "arriving" : "upcoming",
      reached_at: reachedAt,
      distance_km: distanceKm,
    };
  });
  const campusReachedAt = finalStop
    ? reachedAtByStop.get(finalStop.id) ?? trip.reached_campus_at ?? null
    : trip.reached_campus_at ?? null;
  const nextStop = stops.find((stop) => stop.status !== "reached") ?? null;

  return {
    stops,
    next_stop: nextStop,
    campus_reached: campusReachedAt !== null,
    campus_reached_at: campusReachedAt,
  };
}

app.get(
  "/api/driver/trips",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    try {
      const requestedTripId = req.query.tripId ?? req.query.trip_id;
      if (requestedTripId !== undefined) {
        if (
          typeof requestedTripId !== "string" ||
          !/^\d+$/.test(requestedTripId) ||
          !isPositiveInteger(Number(requestedTripId))
        ) {
          return res.status(400).json({ error: "Invalid trip id" });
        }

        const tripId = Number(requestedTripId);
        const [matchingTrips] = await pool.execute(
          `SELECT t.id, t.bus_id, b.bus_number, t.route_id, r.route_name,
                  t.driver_id, t.status, t.started_at, t.reached_campus_at,
                  t.delay_minutes
           FROM trips t
           JOIN buses b ON b.id = t.bus_id
           JOIN routes r ON r.id = t.route_id
           WHERE t.id = ? LIMIT 1`,
          [tripId],
        );
        const trip = matchingTrips[0];
        if (!trip) {
          return res.status(404).json({ error: "Trip not found", trips: [] });
        }
        if (Number(trip.driver_id) !== req.user.id) {
          return res.status(403).json({
            error: "This trip is assigned to a different driver.",
            trip_id: trip.id,
            trips: [],
          });
        }
        const progress = await getTripStopProgress(trip);
        return res.json({
          message: "Trip is assigned to this driver.",
          trips: [{ ...trip, ...progress }],
        });
      }

      const [trips] = await pool.execute(
        `SELECT t.id, t.bus_id, b.bus_number, t.route_id, r.route_name,
                t.status, t.started_at, t.reached_campus_at, t.delay_minutes
         FROM trips t
         JOIN buses b ON b.id = t.bus_id
         JOIN routes r ON r.id = t.route_id
         WHERE t.driver_id = ?
         ORDER BY t.id DESC`,
        [req.user.id],
      );
      if (trips.length === 0) {
        return res.json({ trips: [], message: "No trips are assigned to this driver." });
      }
      const tripsWithProgress = await Promise.all(
        trips.map(async (trip) => ({
          ...trip,
          ...(await getTripStopProgress(trip)),
        })),
      );
      return res.json({ trips: tripsWithProgress });
    } catch (error) {
      return next(error);
    }
  },
);

async function transitionDriverTrip({
  tripId,
  driverId,
  expectedStatus,
  newStatus,
  timestampColumn,
  notificationTitle,
  notificationType,
}) {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [trips] = await connection.execute(
      "SELECT id, route_id, status FROM trips WHERE id = ? AND driver_id = ? FOR UPDATE",
      [tripId, driverId],
    );
    const trip = trips[0];
    if (!trip) {
      await connection.rollback();
      return { error: "Trip not found", statusCode: 404 };
    }
    if (trip.status !== expectedStatus) {
      await connection.rollback();
      return {
        error: `Trip must be ${expectedStatus} before it can be ${newStatus}`,
        statusCode: 409,
      };
    }

    await connection.execute(
      `UPDATE trips SET status = ?, ${timestampColumn} = NOW() WHERE id = ?`,
      [newStatus, tripId],
    );
    await connection.execute(
      `INSERT INTO notifications (route_id, title, message, type)
       VALUES (?, ?, ?, ?)`,
      [
        trip.route_id,
        notificationTitle,
        `Trip ${tripId} has ${newStatus}.`,
        notificationType,
      ],
    );
    await connection.commit();
    await attemptPush(`trip ${newStatus}`, () =>
      sendRoutePush(
        trip.route_id,
        notificationTitle,
        `Trip ${tripId} has ${newStatus}.`,
        { tripId, type: notificationType },
      ),
    );
    return { trip_id: tripId, status: newStatus };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

app.post(
  "/api/driver/trips/:tripId/start",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    if (!isPositiveInteger(tripId)) {
      return res.status(400).json({ error: "Invalid trip id" });
    }

    try {
      const result = await transitionDriverTrip({
        tripId,
        driverId: req.user.id,
        expectedStatus: "scheduled",
        newStatus: "active",
        timestampColumn: "started_at",
        notificationTitle: "Trip started",
        notificationType: "trip_started",
      });
      if (result.error) {
        return res.status(result.statusCode).json({ error: result.error });
      }
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/driver/trips/:tripId/location",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    const { latitude, longitude, speed_kmph: speedKmph = null } = req.body ?? {};

    if (
      !isPositiveInteger(tripId) ||
      !isCoordinatePair(latitude, longitude) ||
      (speedKmph !== null &&
        (typeof speedKmph !== "number" ||
          !Number.isFinite(speedKmph) ||
          speedKmph < 0 ||
          speedKmph > 9999.99))
    ) {
      return res.status(400).json({ error: "Invalid trip location details" });
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [trips] = await connection.execute(
        "SELECT id, route_id, status FROM trips WHERE id = ? AND driver_id = ? FOR UPDATE",
        [tripId, req.user.id],
      );
      const trip = trips[0];
      if (!trip) {
        await connection.rollback();
        return res.status(404).json({ error: "Trip not found" });
      }
      if (trip.status !== "active") {
        await connection.rollback();
        return res.status(409).json({ error: "Trip must be active to upload location" });
      }

      const [result] = await connection.execute(
        `INSERT INTO live_locations
           (trip_id, latitude, longitude, speed_kmph, recorded_at)
         VALUES (?, ?, ?, ?, NOW())`,
        [tripId, latitude, longitude, speedKmph],
      );
      const [stops] = await connection.execute(
        `SELECT id, stop_name, latitude, longitude
         FROM route_stops WHERE route_id = ? ORDER BY stop_order`,
        [trip.route_id],
      );
      const nearbyStop = stops
        .map((stop) => ({
          ...stop,
          distance_km: haversineDistanceKm(
            latitude,
            longitude,
            Number(stop.latitude),
            Number(stop.longitude),
          ),
        }))
        .filter((stop) => stop.distance_km <= 0.5)
        .sort((first, second) => first.distance_km - second.distance_km)[0];

      let nearbyNotification = null;
      if (nearbyStop) {
        nearbyNotification = {
          title: `Bus approaching ${nearbyStop.stop_name}`,
          message: `Trip ${tripId} is within 500 m of ${nearbyStop.stop_name}.`,
        };
        await connection.execute(
          `INSERT INTO notifications (route_id, title, message, type)
           VALUES (?, ?, ?, 'stop_approach')`,
          [
            trip.route_id,
            nearbyNotification.title,
            nearbyNotification.message,
          ],
        );
      }

      const [locations] = await connection.execute(
        `SELECT id, trip_id, latitude, longitude, speed_kmph, recorded_at
         FROM live_locations WHERE id = ?`,
        [result.insertId],
      );
      await connection.commit();
      if (nearbyNotification) {
        await attemptPush("stop approach", () =>
          sendRoutePush(trip.route_id, nearbyNotification.title, nearbyNotification.message, {
            tripId,
            stopId: nearbyStop.id,
            type: "stop_approach",
          }),
        );
      }
      return res.status(201).json({
        location: locations[0],
        nearby_stop: nearbyStop
          ? {
              id: nearbyStop.id,
              stop_name: nearbyStop.stop_name,
              distance_km: nearbyStop.distance_km,
            }
          : null,
      });
    } catch (error) {
      await connection.rollback();
      return next(error);
    } finally {
      connection.release();
    }
  },
);

app.post(
  "/api/driver/trips/:tripId/complete",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    if (!isPositiveInteger(tripId)) {
      return res.status(400).json({ error: "Invalid trip id" });
    }

    try {
      const result = await transitionDriverTrip({
        tripId,
        driverId: req.user.id,
        expectedStatus: "active",
        newStatus: "completed",
        timestampColumn: "reached_campus_at",
        notificationTitle: "Bus reached campus",
        notificationType: "campus_reached",
      });
      if (result.error) {
        return res.status(result.statusCode).json({ error: result.error });
      }
      return res.json(result);
    } catch (error) {
      return next(error);
    }
  },
);

app.get(
  "/api/student/tracking",
  verifyJwt,
  requireRole("student", "admin"),
  async (req, res, next) => {
    const requestedRouteId = req.query.routeId ?? req.query.route_id;
    let routeId = null;
    if (requestedRouteId !== undefined) {
      if (
        typeof requestedRouteId !== "string" ||
        !/^\d+$/.test(requestedRouteId) ||
        !isPositiveInteger(Number(requestedRouteId))
      ) {
        return res.status(400).json({ error: "Invalid routeId" });
      }
      routeId = Number(requestedRouteId);
    }

    try {
      if (routeId !== null) {
        const [requestedRoutes] = await pool.execute(
          "SELECT id FROM routes WHERE id = ?",
          [routeId],
        );
        if (requestedRoutes.length === 0) routeId = null;
      }

      if (routeId === null) {
        const [users] = await pool.execute(
          `SELECT route_id FROM users
           WHERE id = ?
           ORDER BY created_at DESC, id DESC
           LIMIT 1`,
          [req.user.id],
        );
        routeId = users[0]?.route_id ?? req.user.route_id ?? null;
      }

      if (isPositiveInteger(routeId)) {
        const [routesForUser] = await pool.execute(
          "SELECT id FROM routes WHERE id = ?",
          [routeId],
        );
        if (routesForUser.length === 0) routeId = null;
      }

      if (!isPositiveInteger(routeId)) {
        const [routes] = await pool.execute(
          "SELECT id FROM routes ORDER BY id ASC LIMIT 1",
        );
        routeId = routes[0]?.id ?? null;
      }
      if (!isPositiveInteger(routeId)) {
        return res.status(200).json({
          route_id: null,
          trip: null,
          live_location: null,
          stale_gps: true,
          stops: [],
          boarding: null,
          estimated_campus_reaching_at: null,
          campus_reached: false,
          campus_reached_at: null,
          message: "No route assigned yet",
        });
      }

      const [trips] = await pool.execute(
        `SELECT t.id, t.bus_id, b.bus_number, t.route_id, r.route_name,
                r.campus_name, t.driver_id, t.status, t.started_at,
                t.reached_campus_at, t.delay_minutes,
                l.id AS location_id, l.latitude AS location_latitude,
                l.longitude AS location_longitude, l.speed_kmph,
                l.recorded_at AS location_recorded_at
         FROM trips t
         JOIN buses b ON b.id = t.bus_id
         JOIN routes r ON r.id = t.route_id
         LEFT JOIN live_locations l
           ON l.id = (
             SELECT latest.id FROM live_locations latest
             WHERE latest.trip_id = t.id
             ORDER BY latest.recorded_at DESC, latest.id DESC
             LIMIT 1
           )
         WHERE t.route_id = ?
         ORDER BY (t.status = 'active') DESC, t.id DESC
         LIMIT 1`,
        [routeId],
      );
      const trip = trips[0] ?? null;
      const stopProgress = await getTripStopProgress(
        trip ?? { route_id: routeId },
      );

      const liveLocation =
        trip?.location_id === null || trip?.location_id === undefined
          ? null
          : {
              latitude: Number(trip.location_latitude),
              longitude: Number(trip.location_longitude),
              speed_kmph:
                trip.speed_kmph === null ? null : Number(trip.speed_kmph),
              recorded_at: trip.location_recorded_at,
            };
      const recordedAt = liveLocation
        ? new Date(liveLocation.recorded_at).getTime()
        : NaN;
      const staleGps =
        !Number.isFinite(recordedAt) || Date.now() - recordedAt > 60_000;
      const routeMetricsByStop = new Map();
      if (liveLocation) {
        await Promise.all(
          stopProgress.stops.map(async (stop) => {
            const stopLatitude = Number(stop.latitude);
            const stopLongitude = Number(stop.longitude);
            if (
              !isCoordinatePair(liveLocation.latitude, liveLocation.longitude) ||
              !isCoordinatePair(stopLatitude, stopLongitude)
            ) {
              return;
            }

            const straightLineDistanceKm = haversineDistanceKm(
              liveLocation.latitude,
              liveLocation.longitude,
              stopLatitude,
              stopLongitude,
            );
            const roadMetrics = await getRoadRouteMetrics(
              liveLocation.latitude,
              liveLocation.longitude,
              stopLatitude,
              stopLongitude,
            );
            routeMetricsByStop.set(stop.id, {
              distanceKm:
                roadMetrics.distanceKm ??
                straightLineDistanceKm * 1.25,
              distanceSource:
                roadMetrics.distanceKm === null ? "estimated" : "road",
              durationSeconds: roadMetrics.durationSeconds,
            });
          }),
        );
      }

      const trackedStops = stopProgress.stops.map((stop) => {
        const routeMetrics = routeMetricsByStop.get(stop.id);
        const distanceFields = routeMetrics
          ? {
              distance_km: routeMetrics.distanceKm,
              distanceSource: routeMetrics.distanceSource,
            }
          : { distance_km: null, distanceSource: null };
        if (stop.status === "reached" || stop.status === "arriving") {
          return {
            ...stop,
            ...distanceFields,
            live_eta_minutes: null,
            estimated_arrival_at: null,
            etaSource: null,
          };
        }
        if (!liveLocation) {
          return {
            ...stop,
            ...distanceFields,
            live_eta_minutes: null,
            estimated_arrival_at: plannedTimeAsIso(stop.planned_arrival_time),
            etaSource: null,
          };
        }

        if (!routeMetrics) {
          return {
            ...stop,
            ...distanceFields,
            live_eta_minutes: null,
            estimated_arrival_at: plannedTimeAsIso(stop.planned_arrival_time),
            etaSource: null,
          };
        }

        const eta = calculateEta(
          routeMetrics.distanceKm,
          liveLocation.speed_kmph,
          routeMetrics.durationSeconds,
          DEFAULT_BUS_SPEED_KMPH,
        );
        return {
          ...stop,
          ...distanceFields,
          live_eta_minutes: eta.etaMinutes,
          estimated_arrival_at: new Date(
            Date.now() + eta.etaMinutes * 60_000,
          ).toISOString(),
          etaSource: eta.etaSource,
        };
      });
      const campusStop = trackedStops[trackedStops.length - 1] ?? null;
      const campusReachedAt =
        stopProgress.campus_reached_at ?? trip?.reached_campus_at ?? null;
      let estimatedCampusReachingAt = campusReachedAt;
      if (!estimatedCampusReachingAt && campusStop) {
        if (liveLocation) {
          const campusMetrics = routeMetricsByStop.get(campusStop.id);
          if (campusMetrics) {
            const campusEta = calculateEta(
              campusMetrics.distanceKm,
              liveLocation.speed_kmph,
              campusMetrics.durationSeconds,
              DEFAULT_BUS_SPEED_KMPH,
            );
            if (campusEta.etaMinutes !== null) {
              estimatedCampusReachingAt = new Date(
                Date.now() + campusEta.etaMinutes * 60_000,
              ).toISOString();
            }
          } else {
            estimatedCampusReachingAt = plannedTimeAsIso(
              campusStop.planned_arrival_time,
            );
          }
        } else {
          estimatedCampusReachingAt = campusStop.estimated_arrival_at;
        }
      }

      let boarding = null;
      if (trip && req.user.role === "student") {
        const [boardingLogs] = await pool.execute(
          `SELECT stop_id, boarded_at, method
           FROM boarding_logs
           WHERE trip_id = ? AND student_id = ?
           ORDER BY boarded_at DESC, id DESC
           LIMIT 1`,
          [trip.id, req.user.id],
        );
        boarding = boardingLogs[0] ?? null;
      }

      return res.json({
        route_id: routeId,
        trip: trip
          ? {
              id: trip.id,
              bus_id: trip.bus_id,
              bus_number: trip.bus_number,
              route_id: trip.route_id,
              route_name: trip.route_name,
              driver_id: trip.driver_id,
              status: trip.status,
              started_at: trip.started_at,
              reached_campus_at: trip.reached_campus_at,
              delay_minutes: trip.delay_minutes,
            }
          : null,
        live_location: liveLocation,
        stale_gps: staleGps,
        stops: trackedStops,
        boarding,
        estimated_campus_reaching_at: estimatedCampusReachingAt,
        campus_reached: stopProgress.campus_reached,
        campus_reached_at: campusReachedAt,
      });
    } catch (error) {
      return next(error);
    }
  },
);

app.get(
  "/api/student/qr-token",
  verifyJwt,
  requireRole("student"),
  (req, res) => {
    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ error: "Authentication is not configured" });
    }

    const token = jwt.sign(
      { sub: String(req.user.id), purpose: "bus_boarding" },
      process.env.JWT_SECRET,
      { expiresIn: 300 },
    );
    return res.json({ token, qrToken: token, expiresInSeconds: 300 });
  },
);

app.post(
  "/api/driver/verify-boarding",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const { qrToken, tripId, stopId: requestedStopId } = req.body ?? {};
    const stopId = requestedStopId === undefined || requestedStopId === null || requestedStopId === ""
      ? null
      : Number(requestedStopId);
    if (
      typeof qrToken !== "string" ||
      qrToken.length > 4096 ||
      !isPositiveInteger(Number(tripId)) ||
      (stopId !== null && !isPositiveInteger(stopId))
    ) {
      return res.status(400).json({ error: "A valid qrToken and tripId are required" });
    }

    let payload;
    try {
      payload = jwt.verify(qrToken, process.env.JWT_SECRET);
    } catch {
      return res.status(400).json({ error: "Invalid or expired boarding QR token" });
    }
    if (
      typeof payload !== "object" ||
      payload.purpose !== "bus_boarding" ||
      !/^\d+$/.test(String(payload.sub ?? "")) ||
      !isPositiveInteger(Number(payload.sub))
    ) {
      return res.status(400).json({ error: "Invalid or expired boarding QR token" });
    }

    const studentId = Number(payload.sub);
    const numericTripId = Number(tripId);
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [trips] = await connection.execute(
        `SELECT id, driver_id, route_id, status
         FROM trips WHERE id = ? FOR UPDATE`,
        [numericTripId],
      );
      const trip = trips[0];
      if (!trip) {
        await connection.rollback();
        return res.status(404).json({ error: "Trip not found" });
      }
      if (Number(trip.driver_id) !== req.user.id) {
        await connection.rollback();
        return res.status(403).json({ error: "This trip is assigned to a different driver." });
      }
      if (trip.status !== "active") {
        await connection.rollback();
        return res.status(409).json({ error: "Trip must be active to verify boarding" });
      }

      let stopName = null;
      if (stopId !== null) {
        const [stops] = await connection.execute(
          "SELECT stop_name FROM route_stops WHERE id = ? AND route_id = ?",
          [stopId, trip.route_id],
        );
        if (stops.length === 0) {
          await connection.rollback();
          return res.status(400).json({ error: "Stop does not belong to this trip route" });
        }
        stopName = stops[0].stop_name;
      }

      const [students] = await connection.execute(
        `SELECT id, name, email
         FROM users WHERE id = ? AND role = 'student' AND status = 'approved'
         LIMIT 1`,
        [studentId],
      );
      const student = students[0];
      if (!student) {
        await connection.rollback();
        return res.status(400).json({ error: "Approved student account not found" });
      }

      const [existing] = await connection.execute(
        `SELECT id, boarded_at
         FROM boarding_logs WHERE trip_id = ? AND student_id = ? LIMIT 1`,
        [numericTripId, studentId],
      );
      if (existing.length > 0) {
        await connection.rollback();
        return res.json({
          alreadyBoarded: true,
          student: { id: student.id, identifier: student.email, name: student.name },
          boardedAt: existing[0].boarded_at,
          boarding: { id: existing[0].id, boarded_at: existing[0].boarded_at },
        });
      }

      const [inserted] = await connection.execute(
        `INSERT INTO boarding_logs
           (trip_id, student_id, verified_by, stop_id, boarded_at, method)
         VALUES (?, ?, ?, ?, NOW(), 'QR')`,
        [numericTripId, studentId, req.user.id, stopId],
      );
      const [boardingRows] = await connection.execute(
        `SELECT id, trip_id, student_id, stop_id, boarded_at, method
         FROM boarding_logs WHERE id = ?`,
        [inserted.insertId],
      );
      const alerts = createPassengerEventAlerts({
        event: "boarded",
        studentName: student.name,
        tripId: numericTripId,
        stopName,
        occurredAt: boardingRows[0].boarded_at,
      });
      await savePassengerEventNotifications(connection, studentId, req.user.id, alerts);
      await connection.commit();
      await sendPassengerEventPushes(pool, studentId, req.user.id, numericTripId, alerts);
      return res.status(201).json({
        alreadyBoarded: false,
        student: { id: student.id, identifier: student.email, name: student.name },
        boardedAt: boardingRows[0].boarded_at,
        boarding: boardingRows[0],
      });
    } catch (error) {
      await connection.rollback();
      if (error.code === "ER_DUP_ENTRY") {
        const [existing] = await pool.execute(
          `SELECT bl.boarded_at, u.id, u.name, u.email
           FROM boarding_logs bl
           JOIN users u ON u.id = bl.student_id
           WHERE bl.trip_id = ? AND bl.student_id = ? LIMIT 1`,
          [numericTripId, studentId],
        );
        if (existing.length > 0) {
          return res.json({
            alreadyBoarded: true,
            student: {
              id: existing[0].id,
              identifier: existing[0].email,
              name: existing[0].name,
            },
            boardedAt: existing[0].boarded_at,
            boarding: { boarded_at: existing[0].boarded_at },
          });
        }
      }
      return next(error);
    } finally {
      connection.release();
    }
  },
);

app.get(
  "/api/trips/:tripId/boarding-logs",
  verifyJwt,
  requireRole("driver", "admin"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    if (!isPositiveInteger(tripId)) {
      return res.status(400).json({ error: "Invalid trip id" });
    }

    try {
      const [trips] = await pool.execute(
        "SELECT id, driver_id FROM trips WHERE id = ? LIMIT 1",
        [tripId],
      );
      const trip = trips[0];
      if (!trip) return res.status(404).json({ error: "Trip not found" });
      if (req.user.role === "driver" && Number(trip.driver_id) !== req.user.id) {
        return res.status(403).json({ error: "This trip is assigned to a different driver." });
      }

      const [students] = await pool.execute(
        `SELECT bl.id, bl.trip_id, bl.student_id, u.name AS student_name,
                u.email AS student_identifier, bl.verified_by,
                bl.boarded_at, bl.method, bl.stop_id, bl.deboarded_at
         FROM boarding_logs bl
         JOIN users u ON u.id = bl.student_id
         WHERE bl.trip_id = ?
         ORDER BY bl.boarded_at ASC, bl.id ASC`,
        [tripId],
      );
      return res.json({
        tripId,
        totalBoarded: students.filter((student) => !student.deboarded_at).length,
        students,
      });
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/driver/trips/:tripId/board",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    const body = req.body ?? {};
    const hasQrToken = Object.hasOwn(body, "qrToken");
    const hasManualStudentId = Object.hasOwn(body, "studentId");

    if (!isPositiveInteger(tripId)) {
      return res.status(400).json({ error: "Invalid trip id" });
    }
    if (hasQrToken === hasManualStudentId) {
      return res.status(400).json({ error: "Provide either qrToken or studentId and stopId" });
    }

    let studentId;
    let stopId = null;
    let method;
    let qrRouteId = null;
    if (hasQrToken) {
      stopId = body.stopId === undefined || body.stopId === null || body.stopId === ""
        ? null
        : Number(body.stopId);
      if (stopId !== null && !isPositiveInteger(stopId)) {
        return res.status(400).json({ error: "Invalid stop id" });
      }
      if (typeof body.qrToken !== "string" || !body.qrToken.trim()) {
        return res.status(400).json({ error: "A valid qrToken is required" });
      }

      try {
        const payload = jwt.verify(body.qrToken, process.env.JWT_SECRET);
        if (typeof payload !== "object") {
          return res.status(401).json({ error: "Invalid boarding QR token" });
        }
        if (
          payload.purpose === "bus_boarding" &&
          /^\d+$/.test(String(payload.sub ?? "")) &&
          isPositiveInteger(Number(payload.sub))
        ) {
          studentId = Number(payload.sub);
        } else if (
          payload.type === "boarding_qr" &&
          isPositiveInteger(payload.studentId) &&
          isPositiveInteger(payload.routeId)
        ) {
          studentId = payload.studentId;
          qrRouteId = payload.routeId;
        } else {
          return res.status(401).json({ error: "Invalid boarding QR token" });
        }
        method = "QR";
      } catch {
        return res.status(401).json({ error: "Invalid or expired boarding QR token" });
      }
    } else {
      studentId = body.studentId;
      stopId = body.stopId;
      method = "manual";
      if (!isPositiveInteger(studentId) || !isPositiveInteger(stopId)) {
        return res.status(400).json({ error: "Valid studentId and stopId are required" });
      }
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [trips] = await connection.execute(
        `SELECT t.id, t.route_id, t.status, b.bus_number
         FROM trips t
         JOIN buses b ON b.id = t.bus_id
         WHERE t.id = ? AND t.driver_id = ?
         FOR UPDATE`,
        [tripId, req.user.id],
      );
      const trip = trips[0];
      if (!trip) {
        await connection.rollback();
        return res.status(404).json({ error: "Trip not found" });
      }
      if (trip.status !== "active") {
        await connection.rollback();
        return res.status(409).json({ error: "Trip must be active to record boarding" });
      }
      if (qrRouteId !== null && qrRouteId !== trip.route_id) {
        await connection.rollback();
        return res.status(403).json({ error: "QR token is not valid for this route" });
      }

      const [students] = await connection.execute(
        `SELECT id, name, route_id FROM users
         WHERE id = ? AND role = 'student' AND status = 'approved'`,
        [studentId],
      );
      const student = students[0];
      if (!student || student.route_id !== trip.route_id) {
        await connection.rollback();
        return res.status(400).json({ error: "Approved student on this route not found" });
      }

      let stopName = null;
      if (stopId !== null) {
        const [stops] = await connection.execute(
          "SELECT id, stop_name FROM route_stops WHERE id = ? AND route_id = ?",
          [stopId, trip.route_id],
        );
        if (stops.length === 0) {
          await connection.rollback();
          return res.status(400).json({ error: "Stop does not belong to this trip route" });
        }
        stopName = stops[0].stop_name;
      }

      const [existingBoardings] = await connection.execute(
        "SELECT id FROM boarding_logs WHERE trip_id = ? AND student_id = ? LIMIT 1",
        [tripId, studentId],
      );
      if (existingBoardings.length > 0) {
        await connection.rollback();
        return res.status(409).json({ error: "Student is already boarded on this trip" });
      }

      const [result] = await connection.execute(
        `INSERT INTO boarding_logs
           (trip_id, student_id, verified_by, stop_id, boarded_at, method)
         VALUES (?, ?, ?, ?, NOW(), ?)`,
        [tripId, studentId, req.user.id, stopId, method],
      );
      const [boardingLogs] = await connection.execute(
        `SELECT id, trip_id, student_id, stop_id, boarded_at, method, deboarded_at
         FROM boarding_logs WHERE id = ?`,
        [result.insertId],
      );
      const alerts = createPassengerEventAlerts({
        event: "boarded",
        studentName: student.name,
        tripId,
        stopName,
        occurredAt: boardingLogs[0].boarded_at,
      });
      await savePassengerEventNotifications(connection, studentId, req.user.id, alerts);
      await connection.commit();
      await sendPassengerEventPushes(pool, studentId, req.user.id, tripId, alerts);
      return res.status(201).json({ boarding: boardingLogs[0] });
    } catch (error) {
      await connection.rollback();
      if (error.code === "ER_DUP_ENTRY") {
        return res.status(409).json({ error: "Student is already boarded on this trip" });
      }
      return next(error);
    } finally {
      connection.release();
    }
  },
);

app.post(
  "/api/driver/trips/:tripId/deboard",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    const studentId = Number(req.body?.studentId);
    if (!isPositiveInteger(tripId) || !isPositiveInteger(studentId)) {
      return res.status(400).json({ error: "Valid tripId and studentId are required" });
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [trips] = await connection.execute(
        `SELECT id, driver_id, status
         FROM trips
         WHERE id = ? AND driver_id = ?
         FOR UPDATE`,
        [tripId, req.user.id],
      );
      const trip = trips[0];
      if (!trip) {
        await connection.rollback();
        return res.status(404).json({ error: "Trip not found" });
      }
      if (trip.status !== "active") {
        await connection.rollback();
        return res.status(409).json({ error: "Trip must be active to record deboarding" });
      }

      const [boardings] = await connection.execute(
        `SELECT bl.id, bl.deboarded_at, u.name AS student_name
         FROM boarding_logs bl
         JOIN users u ON u.id = bl.student_id
         WHERE bl.trip_id = ? AND bl.student_id = ?
         FOR UPDATE`,
        [tripId, studentId],
      );
      const boarding = boardings[0];
      if (!boarding) {
        await connection.rollback();
        return res.status(404).json({ error: "Student is not boarded on this trip" });
      }
      if (boarding.deboarded_at) {
        await connection.rollback();
        return res.status(409).json({ error: "Student is already deboarded from this trip" });
      }

      await connection.execute(
        "UPDATE boarding_logs SET deboarded_at = NOW() WHERE id = ?",
        [boarding.id],
      );
      const [updatedBoardings] = await connection.execute(
        `SELECT id, trip_id, student_id, boarded_at, deboarded_at
         FROM boarding_logs
         WHERE id = ?`,
        [boarding.id],
      );
      const alerts = createPassengerEventAlerts({
        event: "deboarded",
        studentName: boarding.student_name,
        tripId,
        occurredAt: updatedBoardings[0].deboarded_at,
      });
      await savePassengerEventNotifications(connection, studentId, req.user.id, alerts);
      await connection.commit();
      await sendPassengerEventPushes(pool, studentId, req.user.id, tripId, alerts);
      return res.status(201).json({ boarding: updatedBoardings[0] });
    } catch (error) {
      await connection.rollback();
      return next(error);
    } finally {
      connection.release();
    }
  },
);

app.post(
  "/api/driver/trips/:tripId/delay",
  verifyJwt,
  requireRole("driver"),
  async (req, res, next) => {
    const tripId = Number(req.params.tripId);
    const { delayMinutes, reason } = req.body ?? {};
    const normalizedReason = typeof reason === "string" ? reason.trim() : "";

    if (
      !isPositiveInteger(tripId) ||
      !Number.isSafeInteger(delayMinutes) ||
      delayMinutes < 0 ||
      delayMinutes > 2147483647 ||
      !normalizedReason ||
      normalizedReason.length > 1000
    ) {
      return res.status(400).json({ error: "Invalid delay alert details" });
    }

    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const [trips] = await connection.execute(
        "SELECT id, route_id, status FROM trips WHERE id = ? AND driver_id = ? FOR UPDATE",
        [tripId, req.user.id],
      );
      const trip = trips[0];
      if (!trip) {
        await connection.rollback();
        return res.status(404).json({ error: "Trip not found" });
      }
      if (trip.status === "completed") {
        await connection.rollback();
        return res.status(409).json({ error: "Cannot report a delay for a completed trip" });
      }

      await connection.execute(
        "UPDATE trips SET delay_minutes = ? WHERE id = ?",
        [delayMinutes, tripId],
      );
      await connection.execute(
        `INSERT INTO notifications (route_id, title, message, type)
         VALUES (?, 'Bus delay alert', ?, 'delay_alert')`,
        [trip.route_id, `Trip ${tripId} is delayed by ${delayMinutes} minutes: ${normalizedReason}`],
      );
      await connection.commit();
      await attemptPush("delay alert", () =>
        sendRoutePush(
          trip.route_id,
          "Bus delay alert",
          `Trip ${tripId} is delayed by ${delayMinutes} minutes: ${normalizedReason}`,
          { tripId, delayMinutes, type: "delay_alert" },
        ),
      );
      return res.status(201).json({ trip_id: tripId, delay_minutes: delayMinutes });
    } catch (error) {
      await connection.rollback();
      return next(error);
    } finally {
      connection.release();
    }
  },
);

app.get("/api/notifications", verifyJwt, async (req, res, next) => {
  try {
    const [notifications] =
      req.user.role === "admin"
        ? await pool.execute(
            `SELECT id, route_id, user_id, title, message, type, created_at
             FROM notifications
             ORDER BY created_at DESC, id DESC
             LIMIT 30`,
          )
        : await pool.execute(
            `SELECT id, route_id, user_id, title, message, type, created_at
             FROM notifications
             WHERE user_id = ?
                OR route_id = ?
                OR (route_id IS NULL AND user_id IS NULL)
             ORDER BY created_at DESC, id DESC
             LIMIT 30`,
            [req.user.id, req.user.route_id],
          );
    return res.json({ notifications });
  } catch (error) {
    return next(error);
  }
});

app.post("/api/notifications/token", verifyJwt, async (req, res, next) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  if (!token || token.length > 512) {
    return res.status(400).json({ error: "A valid FCM token is required" });
  }

  try {
    const [users] = await pool.execute(
      "SELECT route_id FROM users WHERE id = ? LIMIT 1",
      [req.user.id],
    );
    if (users.length === 0) {
      return res.status(404).json({ error: "User not found" });
    }

    const routeId = users[0].route_id ?? null;
    await pool.execute(
      `INSERT INTO fcm_tokens (user_id, token, route_id)
       VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE route_id = VALUES(route_id), updated_at = CURRENT_TIMESTAMP`,
      [req.user.id, token, routeId],
    );

    let subscribed = false;
    if (routeId !== null) {
      try {
        subscribed = await subscribeTokenToRoute(token, routeId);
      } catch (error) {
        console.error("Firebase route subscription failed:", error.message);
      }
    }
    return res.status(201).json({
      message: "Push token saved",
      route_id: routeId,
      subscribed,
    });
  } catch (error) {
    return next(error);
  }
});

app.post(
  "/api/admin/notifications/broadcast",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const { title, message, targetRole } = req.body ?? {};
    const normalizedTitle = typeof title === "string" ? title.trim() : "";
    const normalizedMessage = typeof message === "string" ? message.trim() : "";
    if (
      !normalizedTitle ||
      normalizedTitle.length > 200 ||
      !normalizedMessage ||
      normalizedMessage.length > 4000 ||
      !allowedBroadcastRoles.has(targetRole)
    ) {
      return res.status(400).json({ error: "Invalid notification broadcast details" });
    }

    try {
      const recipientRole = targetRole === "students"
        ? "student"
        : targetRole === "drivers"
          ? "driver"
          : null;
      const recipientFilter = recipientRole ? "WHERE LOWER(role) = ?" : "";
      const notificationParams = recipientRole
        ? [normalizedTitle, normalizedMessage, recipientRole]
        : [normalizedTitle, normalizedMessage];
      let notificationCount = 0;
      let notificationSaved = false;

      try {
        const [result] = await pool.execute(
          `INSERT INTO notifications (user_id, title, message, type)
           SELECT id, ?, ?, 'announcement'
           FROM users
           ${recipientFilter}`,
          notificationParams,
        );
        notificationCount = result.affectedRows;
        notificationSaved = true;
      } catch (error) {
        if (error.code !== "ER_NO_SUCH_TABLE") throw error;
        console.warn("Announcement history was not saved because notifications table is missing.");
      }

      const push = await sendRoleBroadcast(
        pool,
        targetRole,
        normalizedTitle,
        normalizedMessage,
        { type: "announcement", targetRole },
      );
      return res.status(201).json({
        title: normalizedTitle,
        message: normalizedMessage,
        targetRole,
        notificationSaved,
        notificationCount,
        push,
      });
    } catch (error) {
      return next(error);
    }
  },
);

app.post(
  "/api/admin/notifications",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
    const { title, message, route_id: routeId = null } = req.body ?? {};
    const normalizedTitle = typeof title === "string" ? title.trim() : "";
    const normalizedMessage = typeof message === "string" ? message.trim() : "";

    if (
      !normalizedTitle ||
      normalizedTitle.length > 200 ||
      !normalizedMessage ||
      (routeId !== null && !isPositiveInteger(routeId))
    ) {
      return res.status(400).json({ error: "Invalid announcement details" });
    }

    try {
      if (routeId !== null) {
        const [routes] = await pool.execute(
          "SELECT id FROM routes WHERE id = ?",
          [routeId],
        );
        if (routes.length === 0) {
          return res.status(404).json({ error: "Route not found" });
        }
      }
      const [result] = await pool.execute(
        `INSERT INTO notifications (route_id, title, message, type)
         VALUES (?, ?, ?, 'announcement')`,
        [routeId, normalizedTitle, normalizedMessage],
      );
      if (routeId !== null) {
        await attemptPush("admin announcement", () =>
          sendRoutePush(routeId, normalizedTitle, normalizedMessage, {
            type: "announcement",
          }),
        );
      } else {
        const [subscribers] = await pool.execute(
          "SELECT DISTINCT user_id FROM fcm_tokens",
        );
        await Promise.all(
          subscribers.map(({ user_id: userId }) =>
            attemptPush(`admin announcement for user ${userId}`, () =>
              sendUserPush(pool, userId, normalizedTitle, normalizedMessage, {
                type: "announcement",
              }),
            ),
          ),
        );
      }
      return res.status(201).json({
        id: result.insertId,
        route_id: routeId,
        title: normalizedTitle,
        message: normalizedMessage,
        type: "announcement",
      });
    } catch (error) {
      return next(error);
    }
  },
);

app.use((error, _req, res, _next) => {
  console.error("API request failed:", error.message);
  return res.status(500).json({ error: "Internal server error" });
});

async function startServer() {
  try {
    const [databaseRows] = await pool.execute(
      "SELECT DATABASE() AS database_name",
    );
    console.log(`Connected to MySQL database: ${databaseRows[0]?.database_name}`);

    await pool.execute(
      `CREATE TABLE IF NOT EXISTS fcm_tokens (
         id INT NOT NULL AUTO_INCREMENT,
         user_id INT UNSIGNED NOT NULL,
         token VARCHAR(512) NOT NULL,
         route_id INT UNSIGNED NULL,
         updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
         PRIMARY KEY (id),
         UNIQUE KEY uq_user_token (user_id, token),
         KEY idx_fcm_tokens_route (route_id),
         CONSTRAINT fk_fcm_tokens_user
           FOREIGN KEY (user_id) REFERENCES users (id)
           ON DELETE CASCADE
       ) ENGINE=InnoDB`,
    );
    const [deboardedAtColumns] = await pool.query(
      "SHOW COLUMNS FROM boarding_logs LIKE 'deboarded_at'",
    );
    if (deboardedAtColumns.length === 0) {
      await pool.execute(
        "ALTER TABLE boarding_logs ADD COLUMN deboarded_at DATETIME NULL AFTER boarded_at",
      );
    }
    app.listen(port, () => {
      console.log(`Smart Bus API listening on port ${port}`);
    });
  } catch (error) {
    console.error("Could not initialize the database:", error.message);
    process.exitCode = 1;
  }
}

void startServer();
