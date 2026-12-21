# TV Display Manager

Manages the TVs mounted in the production facilities: where each TV is on the floor,
whether it is online, and which data screen it shows.

## Desktop shortcut (Windows)

1. Install Node.js (LTS) from nodejs.org if it isn't installed.
2. Extract the zip to a folder such as `C:\TVDisplayManager` (right-click, Extract All). Don't run
   anything from inside the zip.
3. Double-click **Create Desktop Shortcut.bat** (once). A **TV Display Manager** icon appears on the
   desktop and in the Start menu, along with **Stop TV Display Manager** in the Start menu.
4. Double-click the icon. It starts the server **in the background** (no window, nothing on the
   taskbar) and opens the admin console. If the server is already running, it just opens the admin.
   The first start installs packages (about a minute) in a visible window.

- **Stop it:** Start menu, **Stop TV Display Manager**. TVs keep their last data until it starts again.
- **Server messages:** `data\server.log`.
- **Troubleshooting:** `install\start-with-console.bat` runs the server in a visible window.
- **Start with Windows:** in PowerShell from this folder, run
  `powershell -ExecutionPolicy Bypass -File install\create-shortcut.ps1 -Startup`

The shortcut uses port 8090.

## Updating

Extract the new version over the old folder (your data in `data\` is kept), then open the desktop
icon. If the old version is still running in the background, the icon restarts it with the new one.
The admin console shows a yellow warning if the server ever runs older code than the files on disk.
TVs update themselves: changes in the admin console appear within seconds, a TV that missed a
change (Wi-Fi drop, standby) catches up within 15 seconds, and after an update each TV reloads
itself with the new version. **TVs → Reload all TVs** is there if one ever looks stuck.
(For developers: bump `version.txt` and `public/shared/version.js` together on each release.)

## Run it from the command line

Requires Node.js 20 or later.

```bash
npm install
npm start
```

- Admin console: http://SERVER:8080/admin/
- TV player (open this on each TV's kiosk browser): http://SERVER:8080/player/

Settings (environment variables):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | 8080 | Web port |
| `TVDM_DATA_DIR` | `./data` | Where facilities, TVs and screens are saved (`db.json`), plus uploaded images (`uploads/`) |
| `TVDM_REFRESH_SECONDS` | 60 | How often job data is refreshed and pushed to TVs |

## Setting up a TV

1. On the TV's player (Fire TV Stick + Fully Kiosk Browser, or a mini PC in Chrome kiosk mode),
   set the start page to `http://SERVER:8080/player/`. The TV shows a 6-digit pairing code.
2. In the admin console, open **Floor Map**, choose the facility, click **+ Add TV**, and drag it
   to where it is mounted.
3. Click the TV, choose **Pair device**, and enter the code. The TV switches to its screen.
4. Pick its **Screen** and, for station screens, its **Station**.

## What's in it

| Area | What it does |
|---|---|
| **Floor Map** | Upload a floor plan per facility (P1–P7), drag TVs into place, see live status (green online, red offline, gray not paired), and edit each TV with a live preview |
| **TVs** | Every TV in one list with status, screen, station and last seen |
| **Screens** | Screen Designer: drag and resize widgets on a 12×12 grid with a live preview. Widgets: header, logo, clock, KPI tiles, job schedule, past-due list, station queue, text, ticker, image, birthdays / work anniversaries. Saving updates every TV using that screen right away |
| **Slideshows** | Each TV can rotate through several screens, each with its own time (5 s to 1 h), in the order you set in the TV's panel |
| **Announcements** | Banner (info/warning) or full-screen emergency message, for all facilities or one |
| **Event fliers** | Upload a flier image (potluck, safety day…), choose the dates and facilities; it shows full screen in those TVs' slideshows between the dates, then comes off by itself |
| **Birthdays & Anniversaries** | One box per month: paste that month's list as-is ("Tristan Brown – 1 Year Anniversary – 12/01", "Mary Broeckelman – Birthday – 12/01"). Lines with "Anniversary" go on the Work Anniversaries slide (blue, with the year count), the rest on the Birthdays slide (gold). TVs show only the current month's box, so each list runs for exactly its month. A "Happy Birthday" / "Happy Work Anniversary" banner appears on the day. Add a facility code (– P2) to a line to show it only on that facility's TVs. Lines it can't read are listed under the box |
| **Admin password** | Settings → Admin password. Once set, other computers must sign in to use the admin console (they stay signed in for 30 days; 5 wrong tries lock that computer out for 10 minutes). The TVs never need it. The PC running the server never asks, so if the password is forgotten, open the admin console there and set a new one. Changing the password signs everyone else out |
| **Settings** | Company logo and name, shown in the console and in TV screen headers (optional white background for dark logos) |
| **Data** | Data source status, manual refresh, job preview |

Screens can be set to "This TV's facility" and "This TV's station", so one screen design serves
every TV, each showing its own jobs.

**On the TV:** tables page automatically when there are more rows than fit. If the network drops,
the TV keeps showing the last data with an "Offline" note and reconnects by itself. Identify
(shows the TV's name for 10 seconds) and Reload can be sent from the console. The player reloads
itself daily at 3 am.

## Project layout

```
server/
  index.js          REST API, WebSocket hub, refresh loop
  store.js          JSON file storage
  defaults.js       Starter screens
  data/
    index.js        Data source registry (add connectors here)
    normalize.js    Control export columns -> job fields; the open-job rule
    sample.js       Fake jobs shaped like the Control export
public/
  admin/            Admin console
  player/           TV player page
  shared/           Widget renderer used by both (so previews match the TVs)
```

## Data

The app currently uses **fake sample data** with the same columns as the Control orders export
used by the Production Dashboard (Order Number, Company, Description, Facility, Station, Due Date,
Rush Order?, On HOLD, Kitting Completed?, …). Only open (WIP) jobs are shown, so a job completed in
Control drops off at the next refresh.

### Adding the real connector (next phase)

Add a module under `server/data/` with `fetchRows()` that returns Control-shaped rows (for example,
reading `Control_Orders_Latest.csv` from SharePoint through Microsoft Graph), and register it in
`server/data/index.js`. `normalize.js` maps the columns, so screens need no changes. The same
applies to EVO later.

## Not built yet

- Sign-in and roles (admin / facility manager / viewer) with Microsoft 365
- SharePoint/Control connector, then EVO
- Shift schedules (different screens by time of day)
- Built-vs-goal KPIs and holds (need goals and holds data)
- Packaging as an installable Windows service or desktop app
