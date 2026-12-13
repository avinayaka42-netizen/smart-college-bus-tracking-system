# Smart Bus Tracking frontend

The Vite + React app provides student, driver, and admin workspaces for campus bus tracking.

## Run locally

Set `VITE_API_URL` in the frontend environment to the backend server origin, then run:

```sh
npm install
npm run dev
```

The API client uses this value as its Axios base URL and sends the saved bearer token with authenticated requests.

## Checks

```sh
npm run lint
npm run build
```

## Deployment

For Vercel, set the project root to `frontend`, use `npm run build`, and set the output directory to `dist`. Set `VITE_API_URL` to the deployed backend origin. `vercel.json` rewrites client-side routes to `index.html`.

For Railway, deploy `backend` as the service root; `npm start` runs the API. Provision a MySQL service, import `backend/schema.sql`, and set `DB_HOST`, `DB_USER`, `DB_PASSWORD`, and `DB_NAME` from the Railway MySQL connection values. Set `CORS_ORIGINS` to a comma-separated list of deployed frontend origins. When it is unset, the API keeps the permissive CORS default; `http://localhost:5173` is also allowed whenever an allowlist is configured.

Students can view route tracking and a boarding QR pass. Drivers can manage assigned trips, location sharing, boarding, and delay alerts. Administrators can approve accounts and manage buses, routes, stops, trips, and announcements.

Student registration loads the public route list; choosing a route is optional, and an administrator can assign one later.

## Optional push alerts

To enable Firebase Cloud Messaging, configure the frontend with `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_VAPID_KEY`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, and `VITE_FIREBASE_APP_ID`. `VITE_FIREBASE_AUTH_DOMAIN` is optional. The student portal then lets each device opt in to push alerts.

On the backend, set `FIREBASE_SERVICE_ACCOUNT_JSON` to the raw service-account JSON string, or use `FIREBASE_SERVICE_ACCOUNT_PATH` for a file-based credential. Keep credentials out of source control. If neither source is configured, backend push delivery is disabled while the API continues to serve its existing routes and in-app notifications.
