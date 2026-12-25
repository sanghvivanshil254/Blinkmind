import http from "node:http";
import cors from "cors";
import express from "express";
import { Server } from "socket.io";
import { config } from "./config.js";
import { initDb } from "./db/index.js";
import { seedDemoGame } from "./db/seed.js";
import { recoverTimers } from "./game/engine.js";
import { redis } from "./redis/index.js";
import { createAdminRouter } from "./routes/admin.js";
import { createApiRouter } from "./routes/api.js";
import { createAuthRouter, seedDemoUsers } from "./routes/auth.js";
import { attachSockets } from "./sockets/index.js";

async function main() {
  const app = express();
  app.use(cors({ origin: config.clientOrigin }));
  app.use(express.json({ limit: "256kb" }));

  const httpServer = http.createServer(app);
  const io = new Server(httpServer, {
    cors: { origin: config.clientOrigin },
  });

  app.use(createApiRouter(io));
  app.use(createAuthRouter());
  app.use(createAdminRouter(io));
  app.use(
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error("Unhandled HTTP error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  );
  attachSockets(io);

  await redis.connect();
  await initDb();
  await seedDemoUsers();
  await seedDemoGame();
  await recoverTimers(io);

  httpServer.listen(config.port, () => {
    console.log(`Blinkmind server listening on http://localhost:${config.port}`);
  });
}

main().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
