import { app, defaultMailTransport } from "./app.js";
import { env } from "./config/env.js";
import { disconnectPrisma } from "./config/prisma.js";

if (env.NODE_ENV === "production" && env.EMAIL_PROVIDER === "console") {
  console.warn(
    "[mail-config] EMAIL_PROVIDER=console is active in production; transactional emails will NOT be delivered over SMTP.",
  );
}

const server = app.listen(env.PORT, () => {
  console.log(
    `MASAR backend listening on http://localhost:${env.PORT} (${env.NODE_ENV})`,
  );
});

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}. Shutting down gracefully...`);

  server.close(async (closeError) => {
    try {
      await defaultMailTransport.close();
      await disconnectPrisma();
    } catch (disconnectError) {
      console.error("Failed to close resources cleanly:", disconnectError);
      process.exit(1);
    }

    if (closeError) {
      console.error("Error closing HTTP server:", closeError);
      process.exit(1);
    }

    process.exit(0);
  });
}

process.on("SIGINT", () => {
  void shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM");
});
