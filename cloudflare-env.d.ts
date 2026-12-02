declare namespace Cloudflare {
  interface Env {
    DB?: D1Database;
    LEE_LENS_MANAGER_EMAIL?: string;
    BUCKET?: R2Bucket;
  }
}
