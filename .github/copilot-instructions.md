# Repository instructions

## Project layout

- `Client/` is a React 19 + Vite 7 single-page application using React Router 7, Tailwind CSS 4, Clerk, Axios, Quill, and Vitest.
- `server/` is an Express 5 ES-module API using Mongoose, Clerk webhooks, JWT for company authentication, Cloudinary for uploads, and Sentry.
- `docker-compose.yml` runs the client on port 5173 and the API on host port 5001 (container port 5000).
- GitHub Actions in `.github/workflows/` run frontend lint/test/build and backend syntax/test/container checks on pushes and pull requests to `main`.

## Setup and environment

The repository has two Node packages. Install and run commands separately in `Client/` and `server/`; there is no root package workspace.

Node 22 is used by CI and both Dockerfiles.

Copy `server/.env.example` to `server/.env` and set:

- `MONGODB_URI`
- `JWT_SECRET`
- Cloudinary credentials
- `CLERK_WEBHOOK_SECRET`
- `CLERK_SECRET_KEY`

Copy `.env.example` to the location expected by Docker/Compose with `VITE_CLERK_PUBLISHABLE_KEY` and browser-reachable `VITE_BACKEND_URL`. The Vite values are compiled into the frontend bundle, so rebuild the client after changing them.

## Build, test, and lint commands

### Frontend

Run from `Client/`:

```sh
npm ci
npm run dev
npm run lint
npm test
npm run build
npm run preview
```

Run one frontend test file:

```sh
npm test -- src/components/Hero.test.jsx
```

Vitest is configured with jsdom and Testing Library in `vite.config.js`.

### Backend

Run from `server/`:

```sh
npm ci
npm run server
npm start
npm run check
npm test
```

Run one backend test file:

```sh
node --test utils/generateToken.test.js
```

`npm run check` syntax-checks every JavaScript file except `node_modules/`.

### Docker

The Compose service ports are `5173` for the client and `5001` for the API:

```sh
cp .env.example .env
cp server/.env.example server/.env
./docker-up.sh
```

Stop or inspect the stack with `./docker-up.sh down` or `./docker-up.sh config`.

## Architecture and request flow

The browser entry point is `Client/src/main.jsx`: it creates the Clerk provider, React Router browser router, and `AppContextProvider`, then renders `App.jsx`.

`Client/src/context/AppContext.jsx` owns shared client state and fetches public jobs, company data, Clerk user data, and the user's applications. Most page components consume it through `AppContext`; `Client/src/context/AppContext.js` contains only the context object and is the import target used throughout the UI.

Frontend routes are declared in `Client/src/App.jsx`. Public routes include `/`, `/apply-job/:id`, `/applications`, and `/resume-analyzer`. Recruiter dashboard routes under `/dashboard` are registered only when `companyToken` is present.

The API entry point is `server/server.js`. It connects MongoDB and Cloudinary, installs CORS, JSON parsing, and Clerk middleware, mounts Clerk webhooks at `/webhooks`, and exposes three route groups:

- `/api/jobs`
- `/api/company`
- `/api/users`

There are two authentication mechanisms:

- Clerk protects candidate/user operations. The server uses `req.auth.userId` for the current Clerk user.
- Companies authenticate with a JWT in the `token` request header. `server/middleware/authmiddleware.js` verifies it and loads `req.company`.

Backend organization follows route -> controller -> Mongoose model. Avoid adding business logic in `server.js`; add routes under `server/routes/`, handlers under `server/controllers/`, and persisted shapes under `server/models/`.

MongoDB models connect candidates, companies, jobs, and applications:

- Clerk user `_id` values are strings in `User` and `JobApplication.userId`.
- `Job.companyId` references `Company`.
- `JobApplication` references `User`, `Company`, and `Job`.

The Clerk webhook synchronizes `user.created`, `user.updated`, and `user.deleated` events into the local `User` collection. Preserve webhook signature verification and Svix handling when changing it.

## Key frontend conventions

- API URLs are assembled with `backendUrl` from `import.meta.env.VITE_BACKEND_URL`; do not hard-code the API origin in pages.
- Candidate requests to Clerk-backed endpoints send `Authorization: Bearer <Clerk token>`. Recruiter requests send `token: <company JWT>` (not the Clerk Bearer format).
- API handlers commonly return `{ success, message, ... }`. Check `data.success` before updating UI state and use `react-toastify` for errors/success feedback.
- Recruiter tokens and company state are persisted in local storage under `companyToken`; `AppContextProvider` restores the token during startup.
- Recruiter dashboard content is nested under `Dashboard` using React Router `<Outlet />`.
- Keep uploaded multipart fields compatible with Multer: company registration uses the `image` field and resume updates use the `resume` field.
- The frontend is a Vite SPA. Nginx and deployment rewrites must continue to fall back to `index.html` for routes such as `/apply-job/:id`.
- The existing test style uses Vitest, `@testing-library/react`, and `@testing-library/user-event`; render components with `AppContext.Provider` for shared-context behavior.

## Key backend conventions

- Source files use ESM imports and should match the package `"type": "module"` setting in both packages.
- Response helpers are not centralized; controllers directly build `{ success, message, ... }` JSON responses.
- Protected company controllers read the loaded company from `req.company`. Protected Clerk controllers read the Clerk user ID from `req.auth.userId`.
- Upload handling is configured in `server/config/multer.js`; Cloudinary configuration and upload calls belong in the Cloudinary integration path.
- `server/config/db.js` adds `/test` before an existing Mongoose URI query string. Account for this database-name behavior when changing connection setup.
- Run `npm run check` before backend changes are considered complete, and run the relevant Node test file directly for focused validation.
