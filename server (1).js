import express from "express";
import path from "node:path";
import { HttpError } from "./errors.js";
import { ValidationError } from "./validation.js";

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "img-src 'self' data: https://cdn.discordapp.com https://media.discordapp.net",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export function createApp({ manager, publicDir, logger = console }) {
  const app = express();
  app.disable("x-powered-by");

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Content-Security-Policy", CONTENT_SECURITY_POLICY);
    next();
  });

  app.use(express.json({ limit: "32kb" }));

  app.use("/api", (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
      const origin = req.headers.origin;
      if (origin) {
        let originHost = null;
        try {
          originHost = new URL(origin).host;
        } catch {
          // Treated as a cross-origin request below.
        }
        if (originHost !== req.headers.host) {
          res.status(403).json({ error: "Cross-origin requests are not allowed." });
          return;
        }
      }
    }
    next();
  });

  app.get("/api/status", (req, res) => {
    res.json(manager.getStatus());
  });

  app.post("/api/bot/start", async (req, res, next) => {
    try {
      const status = await manager.start(req.body?.token);
      res.json(status);
    } catch (error) {
      next(error);
    }
  });

  app.post("/api/bot/stop", async (req, res, next) => {
    try {
      const status = await manager.stop();
      res.json(status);
    } catch (error) {
      next(error);
    }
  });

  app.get("/api/guilds/:guildId/config", (req, res, next) => {
    try {
      res.json(manager.getGuildConfigView(req.params.guildId));
    } catch (error) {
      next(error);
    }
  });

  app.put("/api/guilds/:guildId/config", (req, res, next) => {
    try {
      res.json(manager.updateGuildConfig(req.params.guildId, req.body));
    } catch (error) {
      next(error);
    }
  });

  app.use("/api", (req, res) => {
    res.status(404).json({ error: "API route not found." });
  });

  app.use(
    express.static(publicDir, {
      index: "index.html",
      setHeaders(res, filePath) {
        if (filePath.includes(`${path.sep}fonts${path.sep}`)) {
          res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        } else {
          res.setHeader("Cache-Control", "no-cache");
        }
      },
    }),
  );

  app.use((req, res) => {
    if (req.method === "GET" && req.accepts("html")) {
      res.status(404).send("Not found");
      return;
    }
    res.status(404).json({ error: "Not found." });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((error, req, res, next) => {
    if (error instanceof HttpError) {
      res.status(error.status).json({ error: error.message });
      return;
    }
    if (error instanceof ValidationError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error?.type === "entity.parse.failed") {
      res.status(400).json({ error: "The request body was not valid JSON." });
      return;
    }
    if (error?.type === "entity.too.large") {
      res.status(413).json({ error: "That request is too large." });
      return;
    }
    logger.error?.("Request failed:", error?.message ?? error);
    res.status(500).json({ error: "Something went wrong on the runner. Check the terminal for details." });
  });

  return app;
}
