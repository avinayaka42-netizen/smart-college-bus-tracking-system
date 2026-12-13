import "dotenv/config";
import bcrypt from "bcryptjs";
import cors from "cors";
import express from "express";
import jwt from "jsonwebtoken";
import pool from "./db.js";
import { requireRole, verifyJwt } from "./middleware/auth.js";

const app = express();
const port = Number(process.env.PORT) || 3000;
const allowedRoles = new Set(["student", "driver"]);
const allowedStatuses = new Set(["pending", "approved", "rejected"]);

app.use(cors());
app.use(express.json());

app.get("/api/health", (_req, res) => {
  res.json({ status: "ok" });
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
      { role: user.role },
      process.env.JWT_SECRET,
      { subject: String(user.id), expiresIn: "1d" },
    );
    const { password_hash: _passwordHash, ...safeUser } = user;

    return res.json({ token, user: safeUser });
  } catch (error) {
    return next(error);
  }
});

app.get(
  "/api/admin/users",
  verifyJwt,
  requireRole("admin"),
  async (req, res, next) => {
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

app.use((error, _req, res, _next) => {
  console.error("API request failed:", error.message);
  return res.status(500).json({ error: "Internal server error" });
});

app.listen(port, () => {
  console.log(`Smart Bus API listening on port ${port}`);
});
