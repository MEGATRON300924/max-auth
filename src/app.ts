import express, { Request } from "express";
import helmet from "helmet";
import cors from "cors";
import cookieParser from "cookie-parser";
import compression from "compression";
import swaggerUi from "swagger-ui-express";

import { env } from "./config/env";
import { swaggerSpec } from "./config/swagger";
import { requestId } from "./middleware/requestId";
import { usageTelemetry } from "./middleware/usage";
import { globalRateLimiter } from "./middleware/rateLimiter";
import { notFoundHandler, errorHandler } from "./middleware/errorHandler";
import { oauthController } from "./controllers/oauth.controller";
import apiRouter from "./routes";

export function createApp() {
  const app = express();
  const firstPartyOrigins = [
    "https://max-ai.name.ng",
    "https://www.max-ai.name.ng",
    "https://api.max-ai.name.ng",
    "https://myaccount.max-ai.name.ng",
    "https://auth.max-ai.name.ng",
    "https://developers.max-ai.name.ng",
    "https://home.max-ai.name.ng",
    "https://chat.max-ai.name.ng",
    "https://teachers.max-ai.name.ng",
    "https://schools.max-ai.name.ng",
    "https://max-spotlight-graph.vercel.app",
    "https://spotlight.max-ai.name.ng",
  ];
  // Explicitly approved external webchat integration; this does not grant OAuth client trust.
  const approvedIntegrationOrigins = [
    "https://intelligence.vyranium.cc.cd",
  ];
  const allowedOrigins = [...new Set([...env.CORS_ALLOWED_ORIGINS, ...firstPartyOrigins, ...approvedIntegrationOrigins])];

  app.set("trust proxy", 1);
  app.use(helmet({ contentSecurityPolicy: env.isProduction ? undefined : false, crossOriginResourcePolicy: { policy: "same-site" } }));
  app.use(cors((req, callback) => {
    const isNewsletterRegistration = req.path === "/api/v1/newsletter/subscribers";
    callback(null, { origin: isNewsletterRegistration ? ["https://max-ai.name.ng", "https://www.max-ai.name.ng"] : allowedOrigins, credentials: true, methods: ["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"], allowedHeaders: ["Content-Type", "Authorization", "x-csrf-token", "x-client-id", "x-request-id"] });
  }));
  app.use(express.json({ limit: "1mb", verify: (req, _res, buffer) => { (req as Request).rawBody = Buffer.from(buffer); } }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));
  app.use(cookieParser());
  app.use(compression());
  app.use(requestId);

  app.get("/health", (_req, res) => {
    res.status(200).json({ success: true, service: env.APP_NAME, status: "healthy" });
  });

  app.use(globalRateLimiter);
  app.use("/docs", swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  app.get("/docs.json", (_req, res) => res.json(swaggerSpec));
  app.get("/.well-known/openid-configuration", oauthController.discovery);
  app.get("/.well-known/jwks.json", oauthController.jwks);
  app.get("/", (_req, res) => res.json({ success: true, service: env.APP_NAME, status: "running", docs: "/docs", identity: "/.well-known/openid-configuration" }));
  app.use("/api/v1", usageTelemetry, apiRouter);
  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
