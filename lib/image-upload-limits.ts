/**
 * Max image upload size (bytes) for direct-to-R2 uploads (JPEG, PNG, WebP, etc.).
 * Used by server validation and client dropzones — keep in sync.
 */
export const MAX_IMAGE_UPLOAD_BYTES = 15 * 1024 * 1024;

/**
 * Max HEIC/HEIF file size allowed to fall back to the Next.js Server Action.
 * Kept at 3 MB so requests stay safely below Vercel's 4.5 MB serverless payload limit.
 */
export const MAX_HEIC_SERVER_FALLBACK_BYTES = 3 * 1024 * 1024;

/**
 * Max base64 response size returned by the HEIC server fallback.
 * Kept at 4 MB so JSON responses stay safely below Vercel's 4.5 MB response limit.
 */
export const MAX_HEIC_SERVER_BASE64_BYTES = 4 * 1024 * 1024;

/** Max long-edge dimension (px) for server-converted HEIC JPEGs. */
export const HEIC_SERVER_MAX_LONG_EDGE_PX = 2560;

/** JPEG quality (0–100) for server-converted HEIC JPEGs (~0.82). */
export const HEIC_SERVER_JPEG_QUALITY = 82;

/** Clean user-facing error shown whenever HEIC conversion fails or exceeds fallback limits. */
export const HEIC_CONVERSION_ERROR_MESSAGE =
  "This photo format couldn't be converted. Please upload a JPEG or PNG.";
