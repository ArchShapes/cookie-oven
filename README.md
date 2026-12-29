# Cookie Oven — Discord leveling bot runner

A self-hosted Discord bot with a local dashboard. Paste a bot token in the dashboard to turn it on.

- 1 cookie per message, 1 level every 10 cookies.
- Level-ups post a Components V2 container: `@user just reached level 3!`.
- Reward roles use prefix → level → role rules (for example prefix `1` for level 1, prefix `2` for level 2).
- Every 10 minutes, if enough distinct people chatted in the chosen drop channel, the bot posts a cookie drop there:
  > Click the button below to get free cookies! 🍪
  
  with a `Get` button that awards 10 cookies once; after the first claim it is disabled and reads `Claimed by <name>!`.

## Requirements

- Node.js 20 or newer.
- A Discord bot application you control (created in the Discord Developer Portal).

## 1. Create the Discord bot

1. Open <https://discord.com/developers/applications> and create a new application.
2. Go to **Bot** → **Reset Token** and copy the token. Keep it private; you will paste it into the dashboard, not into any file.
3. On the **Bot** page, enable the **Message Content** intent (required to read message text) and the **Server Members** intent. Save changes.
4. Under **OAuth2 → URL Generator**, select scopes `bot` and `applications.commands`, and permissions **View Channels, Send Messages, Read Message History, Manage Roles** (permission integer `268504064`).
5. Open the generated URL and invite the bot to your server.
6. Drag the bot's role above every role you want it to hand out (Server Settings → Roles). The bot cannot assign roles above its highest role.

## 2. Run the app

```bash
npm install
npm start
```

Open <http://localhost:3000>, paste the bot token, and press **Start bot**.

Useful environment variables:

| Variable | Default | Purpose |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | Interface the dashboard listens on. Keep it on localhost unless you understand the risk. |
| `PORT` | `3000` | Dashboard port. |
| `DATA_DIR` | `./data` | Where `store.json` (cookie totals, drops, settings) is saved. |

## 3. Configure the bot

### Level roles

On the **Level roles** page, pick a prefix, the level it stands for, and the role to hand out. When a member reaches that level, the bot adds the new role. If **Replace lower reward roles** is on, roles from lower reward rules are removed when a higher reward is given.

### Cookie drops

On the **Cookie drops** page, choose the drop channel and the minimum number of distinct people who must talk there during a 10-minute window (1–50, default 3). At the end of each window:

- Fewer than the minimum distinct human authors posted in that channel → nothing is sent, and the window resets.
- Enough distinct authors → one drop message is posted. Only the first person to press `Get` gets 10 cookies; the button is then disabled and labelled `Claimed by <name>!`.

If a `Get` button is pressed after the bot restarts, the claim is still checked against saved drop data, so a drop can only be won once.

## Privacy and safety

- The bot token is held only in process memory while the bot runs. It is never logged, never returned by the API, and never written to disk.
- Cookie counts, drops, and guild settings are stored in `<DATA_DIR>/store.json` with file mode `0600`.
- The dashboard binds to `127.0.0.1` by default and rejects cross-origin write requests.
- Turning the bot off (or closing the app) disconnects it; nothing runs while the app is stopped.

## Architecture and limitations

- `server.js` (with `src/server.js`, `src/bot.js`, `src/store.js`, `src/messages.js`, `src/validation.js`, `src/engine.js`) is the real runner: an Express server plus a discord.js Gateway connection.
- `public/` is the dashboard (plain HTML, CSS, JS, self-hosted fonts).
- `src/worker.js` is a **preview-only** Worker used by the hosted interface preview: it serves the dashboard with demo data (`public/js/demo-api.js`) and shows an “Interface preview” banner. It does not connect to Discord and cannot run the live bot.
- The live bot needs a persistent host that keeps a Node process running, because Discord Gateway connections are long-lived. Serverless or request-only hosts are not enough.
- The Node app must stay running (and reachable by Discord) for cookies, level-ups, role rewards, and drop timers to work.

## Tests

```bash
npm test
```

The tests use a fake Discord client (no real token or network connection) to verify cookie math, level-up containers, role changes, drop windows, one-time claims, token privacy, and the HTTP API.
