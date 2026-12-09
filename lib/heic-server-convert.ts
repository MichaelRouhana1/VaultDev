import convert from "heic-convert";
import sharp from "sharp";
import {
  HEIC_CONVERSION_ERROR_MESSAGE,
  HEIC_SERVER_JPEG_QUALITY,
  HEIC_SERVER_MAX_LONG_EDGE_PX,
  MAX_HEIC_SERVER_BASE64_BYTES,
  MAX_HEIC_SERVER_FALLBACK_BYTES,
} from "@/lib/image-upload-limits";

export type HeicServerConvertResult = { base64: string } | { error: string };

/**
 * Decodes an HEIC/HEIF buffer, resizes to max 2560px on the long edge, encodes JPEG at
 * quality 82, and enforces both the 3 MB input cap and 4 MB base64 output cap for Vercel.
 */
export async function convertHeicBufferToJpegBase64(
  inputBuffer: Buffer,
  options?: { maxBase64Bytes?: number },
): Promise<HeicServerConvertResult> {
  if (!inputBuffer.byteLength) {
    return { error: HEIC_CONVERSION_ERROR_MESSAGE };
  }
  if (inputBuffer.byteLength > MAX_HEIC_SERVER_FALLBACK_BYTES) {
    return { error: HEIC_CONVERSION_ERROR_MESSAGE };
  }

  const maxBase64Bytes = options?.maxBase64Bytes ?? MAX_HEIC_SERVER_BASE64_BYTES;

  try {
    // heic-decode uses spread on buffer slices; plain ArrayBuffer is not iterable — use Buffer.
    const decoded = await convert({
      buffer: inputBuffer as unknown as ArrayBuffer,
      format: "JPEG",
      quality: 0.95,
    });

    const resized = await sharp(Buffer.from(decoded))
      .rotate()
      .resize({
        width: HEIC_SERVER_MAX_LONG_EDGE_PX,
        height: HEIC_SERVER_MAX_LONG_EDGE_PX,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: HEIC_SERVER_JPEG_QUALITY })
      .toBuffer();

    const base64 = resized.toString("base64");
    if (Buffer.byteLength(base64, "utf8") > maxBase64Bytes) {
      return { error: HEIC_CONVERSION_ERROR_MESSAGE };
    }

    return { base64 };
  } catch (err) {
    console.error("convertHeicBufferToJpegBase64 failed:", err);
    return { error: HEIC_CONVERSION_ERROR_MESSAGE };
  }
}
