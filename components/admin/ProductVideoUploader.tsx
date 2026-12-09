"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useDropzone, type FileRejection } from "react-dropzone";
import { Film, Replace, Trash2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { productVideoSource } from "@/lib/cf-image";
import { extractVideoPoster } from "@/lib/extract-video-poster";
import { cn } from "@/lib/utils";
import {
  MAX_VIDEO_UPLOAD_BYTES,
  RECOMMENDED_VIDEO_UPLOAD_BYTES,
} from "@/lib/video-upload-limits";

const VIDEO_DROPZONE_ACCEPT = {
  "video/mp4": [".mp4"],
  "video/webm": [".webm"],
  "video/quicktime": [".mov"],
} as const;

function formatBytes(bytes: number): string {
  const mb = bytes / (1024 * 1024);
  return mb >= 10 ? `${mb.toFixed(0)} MB` : `${mb.toFixed(1)} MB`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

export interface ProductVideoUploaderProps {
  /** Persisted R2 video URL (edit form) or null if none / removed. */
  existingUrl?: string | null;
  /** Persisted R2 video poster URL (edit form) or null if none. */
  existingPosterUrl?: string | null;
  /** Newly staged local video File waiting to upload on submit. */
  videoFile: File | null;
  /** Newly generated local JPEG poster File extracted from `videoFile`. */
  posterFile?: File | null;
  onSelectFile: (file: File) => void;
  onPosterReady?: (poster: File | null) => void;
  onRemove: () => void;
  /** 0–100 while uploading to R2 during submit; null when idle. */
  uploadProgress?: number | null;
  disabled?: boolean;
}

export function ProductVideoUploader({
  existingUrl = null,
  existingPosterUrl = null,
  videoFile,
  posterFile = null,
  onSelectFile,
  onPosterReady,
  onRemove,
  uploadProgress = null,
  disabled = false,
}: ProductVideoUploaderProps) {
  const [rejectionError, setRejectionError] = useState<string | null>(null);
  const [extractingPoster, setExtractingPoster] = useState(false);
  const [videoMeta, setVideoMeta] = useState<{
    width: number;
    height: number;
    duration: number;
  } | null>(null);

  useEffect(() => {
    if (!videoFile || !onPosterReady) {
      setExtractingPoster(false);
      return;
    }
    let cancelled = false;
    setExtractingPoster(true);
    void extractVideoPoster(videoFile).then((poster) => {
      if (cancelled) return;
      setExtractingPoster(false);
      onPosterReady(poster);
    });
    return () => {
      cancelled = true;
    };
  }, [videoFile, onPosterReady]);

  const localPreviewUrl = useMemo(() => {
    if (!videoFile) return null;
    return URL.createObjectURL(videoFile);
  }, [videoFile]);

  useEffect(() => {
    return () => {
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
    };
  }, [localPreviewUrl]);

  const previewSrc = localPreviewUrl ?? (existingUrl ? productVideoSource(existingUrl) : null);
  const hasVideo = Boolean(previewSrc);

  useEffect(() => {
    setVideoMeta(null);
  }, [previewSrc]);

  const onDropAccepted = useCallback(
    (accepted: File[]) => {
      const next = accepted[0];
      if (!next) return;
      setRejectionError(null);
      onSelectFile(next);
    },
    [onSelectFile],
  );

  const onDropRejected = useCallback((rejections: FileRejection[]) => {
    const first = rejections[0];
    if (!first) return;
    const code = first.errors[0]?.code;
    if (code === "file-too-large") {
      setRejectionError(
        `Video exceeds the ${Math.round(MAX_VIDEO_UPLOAD_BYTES / (1024 * 1024))} MB limit. Compress to MP4 (H.264) and try again.`,
      );
      return;
    }
    if (code === "file-invalid-type") {
      setRejectionError("Unsupported format. Choose an MP4, WebM, or MOV video file.");
      return;
    }
    setRejectionError(first.errors[0]?.message ?? "Could not accept this video file.");
  }, []);

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    onDropAccepted,
    onDropRejected,
    accept: VIDEO_DROPZONE_ACCEPT,
    maxSize: MAX_VIDEO_UPLOAD_BYTES,
    maxFiles: 1,
    multiple: false,
    disabled,
    noClick: hasVideo,
  });

  const isMov = Boolean(videoFile?.name.toLowerCase().endsWith(".mov"));
  const isLarge = Boolean(videoFile && videoFile.size > RECOMMENDED_VIDEO_UPLOAD_BYTES);
  const isUploading = uploadProgress !== null;

  return (
    <div className="space-y-3 border-t border-border pt-6">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
        <div>
          <h3 className="text-sm font-medium">Product video (optional)</h3>
          <p className="text-xs text-muted-foreground">
            Shown on desktop product pages below the image carousel instead of the main photo, with full-quality fullscreen playback.
          </p>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          MP4, WebM, MOV · max {Math.round(MAX_VIDEO_UPLOAD_BYTES / (1024 * 1024))} MB
        </span>
      </div>

      <div
        {...getRootProps()}
        className={cn(
          "rounded-lg border transition-colors",
          hasVideo
            ? "border-border bg-muted/20 p-4"
            : "border-2 border-dashed border-input p-6 cursor-pointer hover:bg-muted/40",
          isDragActive && "border-primary bg-primary/5",
          disabled && "pointer-events-none opacity-60",
        )}
      >
        <input {...getInputProps()} aria-label="Upload product video" />

        {!hasVideo ? (
          <div className="flex flex-col items-center justify-center gap-2 py-2 text-center">
            <div className="flex size-10 items-center justify-center rounded-md border border-border bg-background text-muted-foreground">
              <Upload className="size-4" aria-hidden />
            </div>
            <p className="text-sm font-medium">
              {isDragActive ? "Drop product video here" : "Drag & drop or click to add a video"}
            </p>
            <p className="max-w-md text-xs text-muted-foreground">
              Portrait 3:4 or 4:5 H.264 MP4 under 25 MB streams fastest while preserving crisp full-resolution detail in fullscreen.
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
            <div className="relative aspect-[.78] w-36 shrink-0 overflow-hidden rounded border border-border bg-black">
              <video
                key={previewSrc}
                src={previewSrc ?? undefined}
                muted
                loop
                playsInline
                controls
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const el = e.currentTarget;
                  if (el.videoWidth && el.videoHeight) {
                    setVideoMeta({
                      width: el.videoWidth,
                      height: el.videoHeight,
                      duration: el.duration,
                    });
                  }
                }}
                className="size-full object-cover"
              />
            </div>

            <div className="flex min-w-0 flex-1 flex-col justify-between gap-3">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2">
                  <Film className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <p className="truncate text-sm font-medium">
                    {videoFile ? videoFile.name : "Saved product video"}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground tabular-nums">
                  {videoFile && <span>{formatBytes(videoFile.size)}</span>}
                  {videoMeta && (
                    <>
                      <span>
                        {videoMeta.width} × {videoMeta.height}
                      </span>
                      {videoMeta.duration > 0 && <span>{formatDuration(videoMeta.duration)}</span>}
                    </>
                  )}
                  <span>{videoFile ? "Ready to upload on save" : "Hosted on R2"}</span>
                  {extractingPoster ? (
                    <span>Capturing poster frame…</span>
                  ) : posterFile ? (
                    <span>Poster frame ready</span>
                  ) : existingPosterUrl ? (
                    <span>Poster saved</span>
                  ) : null}
                </div>

                {isLarge && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    Over 25 MB — this will upload fine, though an H.264 MP4 under 25 MB starts playing faster on slower connections.
                  </p>
                )}
                {isMov && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">
                    MOV plays natively on Safari, but MP4 (H.264) gives the most reliable playback across Chrome, Firefox, and Windows.
                  </p>
                )}
              </div>

              {isUploading && (
                <div className="space-y-1.5" role="status" aria-live="polite">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">Uploading video to R2…</span>
                    <span className="tabular-nums text-muted-foreground">{uploadProgress}%</span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-foreground transition-[width] duration-150 ease-out"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    open();
                  }}
                  disabled={disabled || isUploading}
                >
                  <Replace className="mr-1.5 size-3.5" aria-hidden />
                  Replace video
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-destructive hover:text-destructive"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRejectionError(null);
                    onRemove();
                  }}
                  disabled={disabled || isUploading}
                >
                  <Trash2 className="mr-1.5 size-3.5" aria-hidden />
                  Remove video
                </Button>
              </div>
            </div>
          </div>
        )}
      </div>

      {rejectionError && (
        <p role="alert" className="text-xs text-destructive">
          {rejectionError}
        </p>
      )}
    </div>
  );
}
