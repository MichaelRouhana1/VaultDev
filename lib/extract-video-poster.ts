"use client";

const MAX_POSTER_WIDTH_PX = 1080;
const POSTER_ASPECT = 2 / 3; // width / height matching the mobile PDP carousel
const POSTER_JPEG_QUALITY = 0.85;
const EXTRACTION_TIMEOUT_MS = 8000;

/**
 * Extracts a real frame from a locally selected video File in the browser:
 * - Loads into a hidden muted `<video>`
 * - Seeks to ~1s (or 10% of duration if shorter)
 * - Center-crops to 2:3 matching the mobile carousel, max 1080px wide
 * - Exports a JPEG `File` at quality 0.85
 *
 * Returns `null` gracefully if the browser cannot decode the video codec.
 */
export async function extractVideoPoster(file: File): Promise<File | null> {
  if (typeof document === "undefined" || typeof URL === "undefined") return null;

  const objectUrl = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = objectUrl;

  try {
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const timer = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("Timed out reading video metadata"));
      }, EXTRACTION_TIMEOUT_MS);

      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (err) reject(err);
        else resolve();
      };

      video.addEventListener("loadedmetadata", () => done(), { once: true });
      video.addEventListener("error", () => done(new Error("Video metadata error")), { once: true });
    });

    if (!video.videoWidth || !video.videoHeight) return null;

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 0;
    const desiredSeek = duration > 0 ? Math.min(1, duration * 0.1) : 0;
    const seekTarget =
      duration > 0.15 ? Math.min(desiredSeek, Math.max(0, duration - 0.05)) : 0;

    if (seekTarget > 0) {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error("Timed out seeking video frame"));
        }, EXTRACTION_TIMEOUT_MS);

        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };

        video.addEventListener("seeked", () => done(), { once: true });
        video.addEventListener("error", () => done(new Error("Video seek error")), { once: true });
        video.currentTime = seekTarget;
      });
    } else if (video.readyState < 2) {
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timer = window.setTimeout(() => {
          if (settled) return;
          settled = true;
          reject(new Error("Timed out loading first frame"));
        }, EXTRACTION_TIMEOUT_MS);
        const done = (err?: Error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          if (err) reject(err);
          else resolve();
        };
        video.addEventListener("loadeddata", () => done(), { once: true });
        video.addEventListener("error", () => done(new Error("Video frame error")), { once: true });
      });
    }

    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    if (!srcW || !srcH) return null;

    // Center-crop to 2:3 aspect ratio.
    const srcAspect = srcW / srcH;
    let cropX = 0;
    let cropY = 0;
    let cropW = srcW;
    let cropH = srcH;
    if (srcAspect > POSTER_ASPECT) {
      cropW = srcH * POSTER_ASPECT;
      cropX = (srcW - cropW) / 2;
    } else if (srcAspect < POSTER_ASPECT) {
      cropH = srcW / POSTER_ASPECT;
      cropY = (srcH - cropH) / 2;
    }

    const outW = Math.max(1, Math.min(MAX_POSTER_WIDTH_PX, Math.round(cropW)));
    const outH = Math.max(1, Math.round(outW / POSTER_ASPECT));

    const canvas = document.createElement("canvas");
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, outW, outH);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", POSTER_JPEG_QUALITY),
    );
    if (!blob || blob.size === 0) return null;

    const baseName = file.name.replace(/\.[^.]+$/, "") || "video";
    return new File([blob], `${baseName}-poster.jpg`, { type: "image/jpeg" });
  } catch (err) {
    console.warn("[VideoPoster] Could not capture poster frame in browser:", err);
    return null;
  } finally {
    video.pause();
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}
