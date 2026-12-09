# Discord PC Gaming & Activity Tracker Bot

A `discord.js` + SQLite bot that tracks PC gaming sessions, game rotation, highest hours played, voice channel timings, and message counts for linked Discord players.

## Features & Commands
- `/link [gamertag]` — Links your Discord account to enable tracking and opens an interactive command menu with action buttons.
- `/unlink [clear_data]` — Unlinks your account (optionally clears your stored stats).
- `/status [user]` — Shows live status, active PC game, desktop apps, voice channel, and tracking info.
- `/recent [user] [page]` — Shows recent PC games played (5 per page with pagination and timestamps).
- `/rotation [user] [days] [sort]` — Shows PC game rotation analytics with time filters (`7d`/`30d`/`90d`/`all`) and sorting.
- `/hours [user] [period]` — Shows personal highest hours played and server-specific **Top Gamers** leaderboard.
- `/recvc [user] [page]` — Shows recent voice channel sessions with join/leave timestamps and server names.
- `/mvc [days]` — Shows server-specific **Most VC** leaderboard, top voice channels, and peak timings.
- `/topmsg [user] [period] [view]` — Shows server-wide **Top Messages** leaderboard, channel analytics, and member stats.
- `/profile [user]` — Shows combined player profile, achievements, weekly report, and activity summary.

## Setup
1. Copy `.env.example` to `.env`:
   ```powershell
   Copy-Item .env.example .env
   ```
2. Fill in `.env` with your **Discord Bot Token**, **Client ID**, and optionally your test server **Guild ID** (for instant slash command updates).
3. In the [Discord Developer Portal](https://discord.com/developers/applications) under **Bot → Privileged Gateway Intents**, enable:
   - **Presence Intent**
   - **Server Members Intent**
4. Register slash commands:
   ```powershell
   npm run register
   ```
5. Start the bot (and live web dashboard at `http://localhost:3000`):
   ```powershell
   npm start
   ```
   *(You can also run the website alone with `npm run web`.)*

## Deploy Website to Vercel (Cloud DB Mode)
Vercel hosts the dashboard (`public/` + `api/index.js`), while the Discord bot runs on your PC (`npm start`) or a persistent host (Railway/Render/Fly.io). Both connect to the same **Turso (libSQL)** cloud database:
1. Create a free database at [turso.tech](https://turso.tech) and copy your **Database URL** (`libsql://...`) and **Auth Token**.
2. Add `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` to your local `.env` (for the bot) **and** to your Vercel Project Environment Variables (along with `CLIENT_ID`, and optionally `CLIENT_SECRET` & `OAUTH_REDIRECT_URI=https://your-app.vercel.app/auth/callback`).
3. Deploy with `npx vercel --prod` (or connect your GitHub repo in Vercel).
