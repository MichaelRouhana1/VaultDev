"use server";

import { convertHeicBufferToJpegBase64, type HeicServerConvertResult } from "@/lib/heic-server-convert";
import {
  HEIC_CONVERSION_ERROR_MESSAGE,
  MAX_HEIC_SERVER_FALLBACK_BYTES,
} from "@/lib/image-upload-limits";
import { requireAdminAction } from "@/lib/security";

/**
 * Admin-only: decode HEIC/HEIF to a resized JPEG (<= 2560px long edge, quality 82)
 * when both native browser decode and heic2any fail.
 * Guarded to <= 3 MB input and <= 4 MB base64 output to stay under Vercel's 4.5 MB limit.
 */
export async function convertHeicToJpegServer(file: File): Promise<HeicServerConvertResult> {
  const gate = await requireAdminAction();
  if (!gate.authorized) return { error: gate.response.error };

  if (!file?.size || file.size > MAX_HEIC_SERVER_FALLBACK_BYTES) {
    return { error: HEIC_CONVERSION_ERROR_MESSAGE };
  }

  try {
    const buffer = Buffer.from(await file.arrayBuffer());
    return await convertHeicBufferToJpegBase64(buffer);
  } catch (err) {
    console.error("convertHeicToJpegServer failed:", err);
    return { error: HEIC_CONVERSION_ERROR_MESSAGE };
  }
}
