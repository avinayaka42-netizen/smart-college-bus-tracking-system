import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const serviceAccountJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH;

const messagingPromise = (async () => {
  let serviceAccount;
  try {
    if (serviceAccountJson) {
      serviceAccount = JSON.parse(serviceAccountJson);
    } else if (serviceAccountPath) {
      const resolvedPath = path.resolve(serviceAccountPath);
      if (!existsSync(resolvedPath)) {
        console.warn("Firebase Admin push notifications are disabled: service account file was not found.");
        return null;
      }
      serviceAccount = JSON.parse(readFileSync(resolvedPath, "utf8"));
    } else {
      console.info("Firebase Admin push notifications are disabled: no service account configured.");
      return null;
    }
  } catch (error) {
    console.error("Firebase Admin service account could not be loaded:", error.message);
    return null;
  }

  try {
    const [{ cert, getApps, initializeApp }, { getMessaging }] = await Promise.all([
      import("firebase-admin/app"),
      import("firebase-admin/messaging"),
    ]);
    const app =
      getApps().find((existingApp) => existingApp.name === "[DEFAULT]") ??
      initializeApp({ credential: cert(serviceAccount) });
    return getMessaging(app);
  } catch (error) {
    console.error("Firebase Admin push notifications could not be initialized:", error.message);
    return null;
  }
})();

function normalizeData(data) {
  return Object.fromEntries(
    Object.entries(data ?? {}).map(([key, value]) => [
      key,
      typeof value === "string" ? value : JSON.stringify(value) ?? "",
    ]),
  );
}

async function sendToTokens(messaging, tokens, title, body, data) {
  for (let index = 0; index < tokens.length; index += 500) {
    const messages = tokens.slice(index, index + 500).map((token) => ({
      token,
      notification: { title, body },
      data: normalizeData(data),
    }));
    await messaging.sendEach(messages);
  }
}

export async function subscribeTokenToRoute(token, routeId) {
  const messaging = await messagingPromise;
  if (!messaging || !routeId) return false;
  await messaging.subscribeToTopic(token, `route_${routeId}`);
  return true;
}

export async function sendRoutePush(routeId, title, body, data) {
  const messaging = await messagingPromise;
  if (!messaging || !routeId) return false;
  await messaging.send({
    topic: `route_${routeId}`,
    notification: { title, body },
    data: normalizeData(data),
  });
  return true;
}

export async function sendUserPush(pool, userId, title, body, data) {
  const messaging = await messagingPromise;
  if (!messaging) return false;

  const [rows] = await pool.execute(
    "SELECT token FROM fcm_tokens WHERE user_id = ?",
    [userId],
  );
  const tokens = rows.map((row) => row.token);
  if (tokens.length === 0) return false;

  await sendToTokens(messaging, tokens, title, body, data);
  return true;
}

export async function sendRoleBroadcast(pool, targetRole, title, body, data) {
  const messaging = await messagingPromise;
  if (!messaging) {
    return { status: "disabled", tokenCount: 0, successCount: 0, failureCount: 0 };
  }

  const role = targetRole === "students"
    ? "student"
    : targetRole === "drivers"
      ? "driver"
      : null;
  if (targetRole !== "all" && role === null) {
    throw new Error("Unsupported role for push broadcast");
  }

  const roleFilter = role ? "WHERE LOWER(u.role) = ?" : "";
  const [rows] = await pool.execute(
    `SELECT DISTINCT fcm.token
     FROM fcm_tokens fcm
     JOIN users u ON u.id = fcm.user_id
     ${roleFilter}`,
    role ? [role] : [],
  );
  const tokens = rows.map((row) => row.token);
  if (tokens.length === 0) {
    return { status: "no_tokens", tokenCount: 0, successCount: 0, failureCount: 0 };
  }

  let successCount = 0;
  let failureCount = 0;
  try {
    for (let index = 0; index < tokens.length; index += 500) {
      const response = await messaging.sendEachForMulticast({
        tokens: tokens.slice(index, index + 500),
        notification: { title, body },
        data: normalizeData(data),
      });
      successCount += response.successCount;
      failureCount += response.failureCount;
    }
  } catch (error) {
    console.error("Firebase broadcast delivery failed:", error.message);
    failureCount = tokens.length - successCount;
  }

  return {
    status: failureCount === 0 ? "sent" : successCount > 0 ? "partial" : "failed",
    tokenCount: tokens.length,
    successCount,
    failureCount,
  };
}
