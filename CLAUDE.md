# TV Display Manager: notes for Claude

Sign Fab's standalone app for the TVs on the production floors (facilities P1–P7). See README.md for
features and setup. It runs on a Windows PC (Node.js) and the TVs open `http://PC-IP:8090/player/`.

## Layout
- `server/index.js`: Express + WebSocket server (REST API, TV pairing, live pushes, version check).
- `server/store.js`: JSON file storage in `data/db.json` (+ `data/uploads/`), with `migrate()` for older data.
- `server/data/`: job data. Only the `sample` source exists (fake data shaped like the Control export,
  `normalize.js` maps Control columns; a job is open while Status = WIP).
- `public/admin/`: admin console (vanilla JS single-page app, no build step).
- `public/player/`: TV player page. `public/shared/widgets.js` + `widgets.css`: the screen/widget renderer
  used by both the admin previews and the TVs.
- Windows launchers: `Start TV Display Manager.vbs` (starts node hidden on port 8090, restarts an outdated
  server, opens the admin), `Stop TV Display Manager.vbs`, `Create Desktop Shortcut.bat` + `install/`.

## Rules
- **TV-side code must stay ES2017** (`public/shared/*.js`, `public/player/*.js`): no `?.`, `??`, object
  spread, `catch {}` without a binding, named regex groups, or CSS `inset`. Older TV browsers go blank otherwise.
  The admin and server can use modern JS.
- **Every release: bump `version.txt` and `public/shared/version.js` together** (format `YYYY.MM.DD.N`).
  A changed version makes the launcher restart the server and makes every TV reload itself.
- `.bat`, `.vbs`, `.ps1` and `version.txt` must keep CRLF line endings (enforced by `.gitattributes`).
- Never commit `data/` (real TV setup, uploads) or `node_modules/`.
- Keep the admin-console wording plain; the users are production staff, not developers.
- Admin password (`server/auth.js`): all `/api` routes and the admin WebSocket need a signed-in admin once a
  password is set; localhost is always allowed. Never send `settings.adminAuth` to a browser (see `publicSettings`).
  The TV player must not depend on `/api`.

## Running and testing
- `npm install`, then `npm start` (or set `PORT=8090`). Admin: http://localhost:8090/admin/
- `TVDM_DATA_DIR` points the server at a different data folder; use a throwaway one for tests.

## Not built yet
- Connector to the real job data: Control exports `Control_Orders_Latest.csv` to Candy's SharePoint hourly
  (the Production Dashboard uses it). Later system: EVO (go-live Feb 1, 2027).
- Microsoft 365 sign-in and roles for the admin console (a single shared admin password exists now),
  shift schedules, built-vs-goal KPIs.
