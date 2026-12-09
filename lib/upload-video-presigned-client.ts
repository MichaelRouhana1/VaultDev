"use client";

import { presignAdminVideoUpload } from "@/actions/r2-presign";
import type { R2VideoUploadFolder } from "@/lib/r2-presigned-put";

/**
 * Browser → R2 direct PUT for product video using a presigned URL.
 * Uses XMLHttpRequest so the admin UI can report real upload percentage progress.
 */
export async function uploadVideoFileViaPresign(
  file: File,
  folder: R2VideoUploadFolder,
  options?: {
    onProgress?: (percent: number) => void;
    signal?: AbortSignal;
  },
): Promise<{ publicUrl: string } | { error: string }> {
  const presigned = await presignAdminVideoUpload({
    folder,
    fileName: file.name,
    contentType: file.type || "application/octet-stream",
    size: file.size,
  });
  if ("error" in presigned) return { error: presigned.error };

  if (options?.signal?.aborted) {
    return { error: "Upload cancelled." };
  }

  const putResult = await new Promise<{ ok: true } | { error: string }>((resolve) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (result: { ok: true } | { error: string }) => {
      if (settled) return;
      settled = true;
      options?.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const onAbort = () => {
      xhr.abort();
      finish({ error: "Upload cancelled." });
    };

    options?.signal?.addEventListener("abort", onAbort, { once: true });

    xhr.upload.addEventListener("progress", (event) => {
      if (!event.lengthComputable || !options?.onProgress) return;
      const pct = Math.min(99, Math.max(0, Math.round((event.loaded / event.total) * 100)));
      options.onProgress(pct);
    });

    xhr.addEventListener("load", () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        options?.onProgress?.(100);
        finish({ ok: true });
      } else {
        finish({
          error: `Video upload failed (${xhr.status}). Confirm R2 CORS allows PUT and your origin.`,
        });
      }
    });

    xhr.addEventListener("error", () => {
      finish({
        error:
          "Network error uploading video to storage. Confirm R2 bucket CORS allows PUT from this site.",
      });
    });

    xhr.addEventListener("abort", () => {
      finish({ error: "Upload cancelled." });
    });

    xhr.open("PUT", presigned.uploadUrl);
    xhr.setRequestHeader("Content-Type", presigned.contentType);
    xhr.send(file);
  });

  if ("error" in putResult) return putResult;

  const base = (process.env.NEXT_PUBLIC_R2_PUBLIC_URL ?? "").replace(/\/$/, "");
  if (base && presigned.publicUrl !== base && !presigned.publicUrl.startsWith(`${base}/`)) {
    return { error: "Unexpected storage URL from server." };
  }

  return { publicUrl: presigned.publicUrl };
}
