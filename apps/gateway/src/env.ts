export interface Env {
  DB: D1Database;
  CACHE: KVNamespace;
  COORDINATOR: DurableObjectNamespace;
  BACKUPS?: R2Bucket;
  /** Workers AI binding: in-account inference and embeddings with no credential. */
  AI?: Ai;
  ASSETS?: Fetcher;
  ENVIRONMENT?: string;
  ENCRYPTION_KEY: string;
  SESSION_SECRET: string;
  BOOTSTRAP_TOKEN?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  PUBLIC_BASE_URL?: string;
  /** "1" renders the public landing page and hides sign-in calls to action. Presentation only. */
  GLITCHROUTE_PUBLIC_MODE?: string;
}

export interface RequestContext {
  env: Env;
  requestId: string;
  url: URL;
  request: Request;
  ip: string | null;
  userAgent: string | null;
  waitUntil: (promise: Promise<unknown>) => void;
}
