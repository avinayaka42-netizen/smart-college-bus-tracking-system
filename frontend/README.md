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

Students can view route tracking and a boarding QR pass. Drivers can manage assigned trips, location sharing, boarding, and delay alerts. Administrators can approve accounts and manage buses, routes, stops, trips, and announcements.

Route selection during registration is optional because the current backend exposes the route list only to administrators; an administrator can assign a route later.
