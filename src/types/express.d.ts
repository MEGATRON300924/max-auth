import { AccessTokenPayload } from "../security/jwt";

declare global {
  namespace Express {
    interface Request {
      user?: AccessTokenPayload;
      requestId?: string;
      rawBody?: Buffer;
      partner?: { applicationId: string; businessId: string; businessKey: string; integrationName: string; scopes: string[] };
    }
  }
}

export {};
