# Project notes

freecode reads this before every change. Add anything it should always remember about this project.

- Cookie Oven is a self-hosted Node runner (`server.js` + `src/`) with a plain HTML/CSS/JS dashboard in `public/`.
- The live bot needs a persistent Discord Gateway connection. The Worker in `src/worker.js` is only a clearly labelled interface preview that injects `window.__PREVIEW__`; never present it as the live bot.
- Discord bot tokens are accepted only in the dashboard, kept in process memory, never persisted, logged, or returned by the API.
- Level-up and cookie-drop messages must be Discord Components V2 containers, not embeds. Drop buttons are one-time claims and must disable with `Claimed by <user>!`.
- Defaults: 1 cookie per message, 10 cookies per level, 3 distinct talkers minimum, 10-minute drop windows, 10 cookies per drop.
