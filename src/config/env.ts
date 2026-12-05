import type { CurrentUser, Identity } from "./current-user";

export type Env = {
  DB: D1Database;
  ALLOWED_ORIGINS: string;
  ASGARDEO_ISSUER: string;
  ASGARDEO_JWKS_URL: string;
  ASGARDEO_CLIENT_ID: string;
  R2_ACCOUNT_ID: string;
  R2_BUCKET: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
  PAYHERE_MERCHANT_ID?: string;
  PAYHERE_MERCHANT_SECRET?: string;
  PAYHERE_SANDBOX?: string;
  // meeting links: Google Meet when the three secrets are set, Jitsi otherwise
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  GOOGLE_REFRESH_TOKEN?: string;
  GOOGLE_CALENDAR_ID?: string;
  // email: emails stay PENDING until SES is configured
  SES_REGION?: string;
  SES_ACCESS_KEY_ID?: string;
  SES_SECRET_ACCESS_KEY?: string;
  EMAIL_FROM?: string;
  EMAIL_REPLY_TO?: string;
  APP_URL?: string;
};

export type AppEnv = {
  Bindings: Env;
  Variables: { user: CurrentUser; identity: Identity };
};
