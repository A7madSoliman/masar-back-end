import cookieParser from "cookie-parser";
import cors from "cors";
import express, { type Express } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import { env } from "./config/env.js";
import { createErrorMiddleware } from "./middlewares/error.middleware.js";
import { notFoundMiddleware } from "./middlewares/not-found.middleware.js";
import { healthRouter } from "./routes/health.routes.js";

export interface CreateAppOptions {
  nodeEnv?: "development" | "test" | "production";
  frontendOrigin?: string;
  enableRateLimit?: boolean;
  registerExtraRoutes?: (app: Express) => void;
}

export function createApp(options: CreateAppOptions = {}): Express {
  const nodeEnv = options.nodeEnv ?? env.NODE_ENV;
  const isProduction = nodeEnv === "production";
  const allowedOrigin = options.frontendOrigin ?? env.FRONTEND_ORIGIN;
  const shouldEnableRateLimit = options.enableRateLimit ?? nodeEnv !== "test";

  const app = express();

  app.disable("x-powered-by");

  app.use(helmet());

  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) {
          callback(null, true);
          return;
        }
        if (origin === allowedOrigin) {
          callback(null, true);
          return;
        }
        callback(null, false);
      },
      credentials: true,
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: "100kb" }));

  if (shouldEnableRateLimit) {
    app.use(
      rateLimit({
        windowMs: 15 * 60 * 1000,
        limit: 200,
        standardHeaders: "draft-8",
        legacyHeaders: false,
      }),
    );
  }

  app.use("/health", healthRouter);

  options.registerExtraRoutes?.(app);

  app.use(notFoundMiddleware);
  app.use(createErrorMiddleware({ isProduction }));

  return app;
}

export const app = createApp();
