import jwt from "jsonwebtoken";

const validRoles = new Set(["student", "driver", "admin"]);

export function verifyJwt(req, res, next) {
  const authorization = req.get("authorization");
  const [scheme, token] = authorization ? authorization.split(" ") : [];

  if (scheme !== "Bearer" || !token) {
    return res.status(401).json({ error: "Authentication required" });
  }

  if (!process.env.JWT_SECRET) {
    return res.status(500).json({ error: "Authentication is not configured" });
  }

  try {
    const payload = jwt.verify(token, process.env.JWT_SECRET);
    const userId =
      typeof payload === "object" && typeof payload.sub === "string"
        ? Number(payload.sub)
        : NaN;
    if (
      typeof payload !== "object" ||
      !Number.isSafeInteger(userId) ||
      userId < 1 ||
      (payload.route_id !== undefined &&
        payload.route_id !== null &&
        (!Number.isSafeInteger(payload.route_id) || payload.route_id < 1)) ||
      !validRoles.has(payload.role)
    ) {
      return res.status(401).json({ error: "Invalid authentication token" });
    }

    req.user = {
      id: userId,
      role: payload.role,
      route_id: payload.route_id ?? null,
    };
    return next();
  } catch {
    return res.status(401).json({ error: "Invalid or expired authentication token" });
  }
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Forbidden" });
    }
    return next();
  };
}
