import { app, defaultMailTransport } from "./app.js";
import { env } from "./config/env.js";
import { disconnectPrisma } from "./config/prisma.js";

const SHUTDOWN_FORCE_EXIT_MS = 10_000;

interface RedactedProcessError {
  errorName: string;
  errorCode: string | null;
}

function redactProcessError(err: unknown): RedactedProcessError {
  if (typeof err !== "object" || err === null) {
    return {
      errorName: typeof err === "string" ? "StringError" : "UnknownError",
      errorCode: null,
    };
  }

  const candidate = err as { name?: unknown; code?: unknown };
  return {
    errorName:
      typeof candidate.name === "string" && candidate.name.trim().length > 0
        ? candidate.name.slice(0, 80)
        : "Error",
    errorCode:
      typeof candidate.code === "string" && candidate.code.trim().length > 0
        ? candidate.code.slice(0, 64)
        : null,
  };
}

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

async function shutdown(signal: string, exitCode = 0): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}. Shutting down gracefully...`);

  const forceExitTimer = setTimeout(() => {
    console.error("[shutdown]", {
      event: "graceful_shutdown_timeout",
      signal,
      timeoutMs: SHUTDOWN_FORCE_EXIT_MS,
    });
    process.exit(1);
  }, SHUTDOWN_FORCE_EXIT_MS);
  forceExitTimer.unref();

  server.closeIdleConnections?.();

  server.close(async (closeError) => {
    let finalExitCode = exitCode;

    try {
      await defaultMailTransport.close();
      await disconnectPrisma();
    } catch (disconnectError) {
      console.error("[shutdown]", {
        event: "resource_close_failed",
        signal,
        ...redactProcessError(disconnectError),
      });
      finalExitCode = 1;
    }

    if (closeError) {
      console.error("[shutdown]", {
        event: "http_server_close_failed",
        signal,
        ...redactProcessError(closeError),
      });
      finalExitCode = 1;
    }

    clearTimeout(forceExitTimer);
    process.exit(finalExitCode);
  });
}

process.on("SIGINT", () => {
  void shutdown("SIGINT", 0);
});

process.on("SIGTERM", () => {
  void shutdown("SIGTERM", 0);
});

process.on("unhandledRejection", (reason) => {
  console.error("[process]", {
    event: "unhandled_rejection",
    ...redactProcessError(reason),
  });
});

process.on("uncaughtException", (error) => {
  console.error("[process]", {
    event: "uncaught_exception",
    ...redactProcessError(error),
  });
  void shutdown("uncaughtException", 1);
});
