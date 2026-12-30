import { app } from "../src/app.js";
import { env } from "../src/config/env.js";

if (env.NODE_ENV === "production" && env.EMAIL_PROVIDER === "console") {
  console.warn(
    "[mail-config] EMAIL_PROVIDER=console is active in production; transactional emails will NOT be delivered over SMTP.",
  );
}

export default app;
