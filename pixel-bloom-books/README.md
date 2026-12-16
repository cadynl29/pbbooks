# Pixel Bloom Books: your own copy, on your own server

This folder is the complete bookkeeping app, with its own database and its own logins. Your books as of 3 December 2026 are already inside (`seed.json`). They're loaded the first time the app starts.

- **The CEO** signs in and lands on the plain-English **CEO summary**. Only the CEO can add people, change their access, switch accounts off and download backups.
- **The accounts officer** signs in with their own username and password and keeps the books.
- **View-only** people can read everything but change nothing.
- Every change syncs live to everyone who has the books open, and Activity shows who changed what, and when.

**Two companies, one sign-in.** The app holds the books of **Pixel Bloom** and **Ulta Dharma** (the record label, loaded from `ud-seed.json` the first time this version starts; its pages are at `/ud`). After signing in, anyone who can open both chooses which books to work on, and a button at the top switches between them. In Team & access the CEO ticks which company's books each person can open.

**Download Excel gives you your own workbook.** It starts from the company's original Excel file (in `templates/`), fills in today's records and keeps every formula, dropdown, colour, table and chart; Excel recalculates it when you open it. Only signed-in people with access to that company can get the template.

There's nothing to install for the app itself: it only needs Node.js 22.13 or newer, which the hosting service provides.

---

## Option A: Railway (recommended, about US$5 a month)

Railway runs the app for you, gives it a secure `https://` address, and keeps your data on a disk (a "volume"). You need a GitHub account (free) and a Railway account.

### 1. Put the app on GitHub
1. Sign in at **github.com** and click **New repository**.
2. Name it `pixel-bloom-books`, choose **Private**, and click **Create repository**.
3. On the next page, click **uploading an existing file**.
4. Unzip this package on your computer. Drag **everything inside the folder** onto the GitHub page, including the `public` folder: `server.js`, `package.json`, `Dockerfile`, `seed.json`, `README.md`, the start scripts and `public`. If hidden files (starting with a dot) don't come along, that's fine.
5. Click **Commit changes**.

### 2. Create the app on Railway
1. Go to **railway.com**, sign up (signing in with GitHub is easiest) and choose the **Hobby** plan.
2. Click **New Project** → **Deploy from GitHub repo** → pick `pixel-bloom-books`. Railway finds the `Dockerfile` and builds the app by itself.

### 3. Give it a disk so the books are kept
1. In the project, add a **Volume** and attach it to the `pixel-bloom-books` service.
2. Set the **mount path** to `/data`.

**This step matters.** Without the volume, the books would be wiped every time the app restarts.

### 4. Set the CEO's login
Open the service's **Variables** tab and add:

| Name | Value |
|---|---|
| `CEO_NAME` | Gilbert Allotey |
| `CEO_USERNAME` | the username you'll sign in with, e.g. `gilbert` |
| `CEO_PASSWORD` | a strong password, at least 8 characters (longer is better) |

These are used once, the first time the app starts, to create your account. You can change your password inside the app afterwards.

### 5. Give it a web address
In the service's **Settings** → **Networking**, click **Generate Domain**. You'll get an address like `https://pixel-bloom-books-production.up.railway.app`.

You can also use your own domain, such as `books.pixelbloom.com`: add it under **Custom Domain** and create the record Railway shows you at your domain provider.

### 6. Sign in and add your accounts officer
1. Open the address and sign in as the CEO.
2. Go to **Team & access** → **Add a person**: their full name, a username, **Accounts officer**, and the temporary password shown.
3. Give them the web address, their username and the temporary password, in person or by phone. The first time they sign in, they'll be asked to choose their own password.

---

## Option B: Render (about US$7 a month)

1. Put the app on GitHub (step 1 above).
2. On **render.com**: **New** → **Web Service** → connect the `pixel-bloom-books` repository.
3. Language: **Docker**. Instance type: **Starter**. The free type can't keep a disk, so your books would be lost.
4. Under **Advanced**, add a **Disk** with mount path `/data` (1 GB is plenty).
5. Add the three variables from step 4 above, then **Create Web Service**.
6. Render gives you an `https://….onrender.com` address. Sign in and add your officer as in step 6.

Render also takes an automatic snapshot of the disk every day.

---

## Option C: an office computer (intranet only)

This only works inside the office network, and only while that computer is on.

1. Install **Node.js** (the LTS version, 22 or newer) from **nodejs.org**.
2. Unzip this package somewhere permanent, e.g. `C:\PixelBloomBooks`.
3. Open `start-windows.bat` (or `start-mac-linux.sh` on a Mac) in a text editor. Change `change-this-password` to a strong password, then save.
4. Double-click `start-windows.bat`. Leave the black window open: closing it stops the books.
5. On that computer, open `http://localhost:3000`. On other office computers, open `http://<that computer's address>:3000`, for example `http://192.168.1.20:3000`. Your router can give the computer a fixed address so it doesn't change.
6. Set the computer to never sleep.

On an office network the address is `http://`, not `https://`, so logins aren't encrypted over the Wi-Fi. Only use this on a network you trust.

---

## Backups

- The app saves a full copy of the database **every day** and keeps the last 30 days, in the `backups` folder of its data disk.
- As CEO, go to **Team & access** → **Download a backup of the database** now and then (for example every Friday). Keep the file somewhere other than the server, such as Google Drive or a USB drive.
- **Download Excel** at the top of the page gives a readable copy of all the registers.

## Everyday questions

**Someone forgot their password.** In **Team & access**, click **New password** next to their name and give them the temporary password. They'll choose a new one when they sign in.

**Someone leaves the company.** Click **Switch off** next to their name. They're signed out straight away and can't sign in again. Their past changes stay in Activity.

**I (the CEO) forgot my password.** In your hosting service's Variables, set `CEO_PASSWORD` to a new password and add `CEO_RESET_PASSWORD` = `yes`, then restart the app. Sign in with the new password, then **remove** `CEO_RESET_PASSWORD`.

**Updating the app later.** Upload the changed files to the same GitHub repository. Railway or Render rebuilds the app automatically. Your books stay safe on the disk.

**Moving the books from the Claude version.** `seed.json` holds the books as of 3 December 2026, and it's only loaded when the database is empty. If the books change in the Claude version before you switch, ask Claude for a fresh `seed.json` before your first start.

## What's in the folder

| File | What it is |
|---|---|
| `server.js` | The server: database, logins, permissions, live sync, backups |
| `public/index.html` | The app people use in their browser |
| `public/pb-client.js` | Connects the app to the server |
| `seed.json` | Your books as of 3 December 2026, loaded on first start |
| `Dockerfile` | Build instructions used by Railway and Render |
| `start-windows.bat`, `start-mac-linux.sh` | Start the app on an office computer |
