/**
 * Max product video upload size (bytes). Used by server validation and client dropzone — keep in sync.
 * Uploaded directly from browser to Cloudflare R2 via presigned PUT (bypasses Next.js / Vercel body limits).
 */
export const MAX_VIDEO_UPLOAD_BYTES = 100 * 1024 * 1024; // 100 MB

/** Soft recommendation shown in admin UI so desktop PDP playback starts quickly. */
export const RECOMMENDED_VIDEO_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB
