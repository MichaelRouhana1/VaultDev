import { convertHeicToJpegServer } from "@/actions/convertHeic";
import {
  HEIC_CONVERSION_ERROR_MESSAGE,
  MAX_HEIC_SERVER_FALLBACK_BYTES,
} from "@/lib/image-upload-limits";

export { HEIC_CONVERSION_ERROR_MESSAGE };

/**
 * Browsers like Chrome/Firefox cannot decode HEIC/HEIF for img/canvas (react-easy-crop).
 * Conversion order:
 *   1. Native browser `createImageBitmap` (fast path on Safari / macOS / iOS; no size cap).
 *   2. Client-side `heic2any` WASM decoder (handles files up to 15 MB client-side).
 *   3. Admin-only server fallback (`convertHeicToJpegServer`) ONLY when `file.size <= 3 MB`
 *      (staying safely under Vercel's 4.5 MB serverless payload limit).
 * On any failure or oversize, throws a clean user-facing error and never surfaces a raw 413.
 */
export function isHeicLikeFile(file: File): boolean {
  return (
    /\.heic$/i.test(file.name) ||
    /\.heif$/i.test(file.name) ||
    file.type === "image/heic" ||
    file.type === "image/heif" ||
    file.type === "image/heif-sequence"
  );
}

function base64ToJpegFile(base64: string, suggestedName: string): File {
  const binary = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  const name = suggestedName.replace(/\.(heic|heif)$/i, ".jpg");
  return new File([binary], name, { type: "image/jpeg" });
}

async function tryNativeImageBitmapDecode(file: File, outName: string): Promise<File | null> {
  if (typeof createImageBitmap !== "function" || typeof document === "undefined") {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(file);
    if (!bitmap.width || !bitmap.height) return null;
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(bitmap, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.92),
    );
    if (!blob || blob.size === 0) return null;
    return new File([blob], outName, { type: "image/jpeg" });
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export type EnsureDisplayableImageDeps = {
  tryNativeDecode?: (file: File, outName: string) => Promise<File | null>;
  tryHeic2Any?: (file: File, outName: string) => Promise<File>;
  serverConvert?: (file: File) => Promise<{ base64: string } | { error: string }>;
};

async function defaultHeic2Any(file: File, outName: string): Promise<File> {
  const heic2any = (await import("heic2any")).default;
  const result = await heic2any({
    blob: file,
    toType: "image/jpeg",
    quality: 0.92,
  });
  const blob = Array.isArray(result) ? result[0] : result;
  if (!blob || blob.size === 0) {
    throw new Error("Empty heic2any output");
  }
  return new File([blob], outName, { type: "image/jpeg" });
}

export async function ensureBrowserDisplayableImage(
  file: File,
  deps?: EnsureDisplayableImageDeps,
): Promise<File> {
  if (!isHeicLikeFile(file)) return file;

  const outName = file.name.replace(/\.(heic|heif)$/i, ".jpg");
  const nativeDecode = deps?.tryNativeDecode ?? tryNativeImageBitmapDecode;
  const clientHeic2Any = deps?.tryHeic2Any ?? defaultHeic2Any;
  const serverConvert = deps?.serverConvert ?? convertHeicToJpegServer;

  // 1. Native createImageBitmap (Safari / browsers with native HEIC decoding)
  try {
    const nativeFile = await nativeDecode(file, outName);
    if (nativeFile) return nativeFile;
  } catch {
    // Fall through to heic2any
  }

  // 2. Client-side heic2any
  try {
    return await clientHeic2Any(file, outName);
  } catch (clientErr) {
    console.warn("[HEIC] Client conversion failed, checking server fallback:", clientErr);
  }

  // 3. Server fallback — strictly guarded to <= 3 MB so Vercel never rejects with 413
  if (file.size > MAX_HEIC_SERVER_FALLBACK_BYTES) {
    throw new Error(HEIC_CONVERSION_ERROR_MESSAGE);
  }

  try {
    const server = await serverConvert(file);
    if (!server || "error" in server || !server.base64) {
      throw new Error(HEIC_CONVERSION_ERROR_MESSAGE);
    }
    return base64ToJpegFile(server.base64, file.name);
  } catch (serverErr) {
    console.warn("[HEIC] Server fallback failed:", serverErr);
    throw new Error(HEIC_CONVERSION_ERROR_MESSAGE);
  }
}
