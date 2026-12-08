# Discord PC Gaming & Activity Tracker Bot

A `discord.js` + SQLite bot that tracks PC gaming sessions, game rotation, highest hours played, voice channel timings, and message counts for linked Discord players.

## Features & Commands
- `/link [gamertag]` — Links your Discord account to enable tracking and opens an interactive command menu with action buttons.
- `/unlink [clear_data]` — Unlinks your account (optionally clears your stored stats).
- `/status [user]` — Shows current live status, active PC game, voice channel, and other Discord activity.
- `/recent [user]` — Shows recent PC games played and session durations.
- `/rotation [user] [days]` — Shows your most repetitive PC games by session count and total time.
- `/hours [user]` — Shows your highest hours played per game and the server's top PC gamers.
- `/recvc [user]` — Shows recent voice channel names and time spent.
- `/mvc [user] [server]` — Shows most visited voice channels and peak VC timings (hours of day).
- `/topmsg [user]` — Shows most messages sent in the server and your message count.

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
