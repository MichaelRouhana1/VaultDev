"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Expand,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  Shrink,
  Volume2,
  VolumeX,
} from "lucide-react";
import { ProductImage } from "@/components/storefront/ProductImage";
import { cfImage, productImageSource, productVideoSource } from "@/lib/cf-image";
import { cn } from "@/lib/utils";

type NetworkConnection = EventTarget & {
  effectiveType?: string;
  saveData?: boolean;
};

const DESKTOP_MQ = "(min-width: 768px)";
const REDUCED_MOTION_MQ = "(prefers-reduced-motion: reduce)";

const inlineControlClass =
  "inline-flex size-8 items-center justify-center bg-background/88 text-foreground backdrop-blur-sm transition-colors hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring motion-reduce:transition-none";

const viewerControlClass =
  "inline-flex size-10 items-center justify-center border border-white/15 bg-black/65 text-white backdrop-blur-md transition-colors hover:bg-black/85 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white motion-reduce:transition-none";

function formatTimecode(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

function isConstrainedConnection(): boolean {
  if (typeof navigator === "undefined") return false;
  const conn = (navigator as Navigator & { connection?: NetworkConnection }).connection;
  if (!conn) return false;
  return (
    Boolean(conn.saveData) ||
    conn.effectiveType === "slow-2g" ||
    conn.effectiveType === "2g"
  );
}

/**
 * True when the browser has buffered enough video for smooth, stutter-free playback
 * (`HAVE_ENOUGH_DATA`, or at least 4s / 85% of a short clip buffered ahead).
 */
function hasEnoughBuffer(video: HTMLVideoElement): boolean {
  if (video.readyState >= 4) return true;
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0 || video.buffered.length === 0) {
    return false;
  }
  const current = video.currentTime;
  const targetAhead = Math.min(duration * 0.85, 4);
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= current + 0.25 && video.buffered.end(i) >= current) {
      if (video.buffered.end(i) - current >= targetAhead) {
        return true;
      }
    }
  }
  return false;
}

export interface ProductDetailVideoProps {
  src: string;
  /** Dedicated frame captured from the video (`products.video_poster_url`), if available. */
  videoPosterSrc?: string | null;
  /** Fallback poster (main product photo) when `videoPosterSrc` is null or fails to load. */
  posterSrc?: string;
  name: string;
  onVideoError: () => void;
  onPosterError?: () => void;
  onFullscreenChange?: (open: boolean) => void;
}

/**
 * Desktop PDP editorial video slot (replaces main photo below the sliding carousel).
 *
 * Performance & smooth-playback strategy:
 * - Zero bytes fetched on mobile (`< 768px`).
 * - Hero product images always load first; once above-the-fold gallery images settle
 *   (or after a short 1.8s fallback), the video preloads in the background (`preload="auto"`)
 *   while the visitor browses the carousel and purchase panel above the fold.
 * - Waits for sufficient buffer (`canplaythrough` / >= 4s buffered ahead) before starting
 *   playback and crossfading from the crisp poster, eliminating first-pass buffer stutter.
 * - Promotes `<video>` to its own GPU compositor layer, hides the poster underneath once
 *   playing, and updates the hairline progress bar via `transform: scaleX()` ref (0 React
 *   re-renders during playback).
 * - Pauses automatically when scrolled off-screen, on tab hide, or when fullscreen opens.
 * - Fullscreen opens a dedicated uncropped (`object-contain`) cinema lightbox playing the
 *   original R2 video at full native resolution, plus optional OS fullscreen.
 */
export function ProductDetailVideo({
  src,
  videoPosterSrc,
  posterSrc,
  name,
  onVideoError,
  onPosterError,
  onFullscreenChange,
}: ProductDetailVideoProps) {
  const t = useTranslations("ProductDetail");
  const resolvedSrc = productVideoSource(src);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const pendingResumeTimeRef = useRef<number | null>(null);

  const [isDesktop, setIsDesktop] = useState(false);
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [constrainedNet, setConstrainedNet] = useState(false);
  const [customPosterFailed, setCustomPosterFailed] = useState(false);
  const [heroImagesSettled, setHeroImagesSettled] = useState(false);
  const [nearViewport, setNearViewport] = useState(false);
  const [inViewport, setInViewport] = useState(false);
  const [userActivated, setUserActivated] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [muted, setMuted] = useState(true);
  const [bufferReady, setBufferReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [fullscreenState, setFullscreenState] = useState<{
    startTime: number;
    initialMuted: boolean;
  } | null>(null);

  const fullscreenOpen = fullscreenState !== null;

  useEffect(() => {
    onFullscreenChange?.(fullscreenOpen);
  }, [fullscreenOpen, onFullscreenChange]);

  // Reset per-video state cleanly if product/video URL changes.
  useEffect(() => {
    setHeroImagesSettled(false);
    setBufferReady(false);
    setVideoReady(false);
    setIsPlaying(false);
    setUserPaused(false);
    setUserActivated(false);
    setFullscreenState(null);
    if (progressBarRef.current) {
      progressBarRef.current.style.transform = "scaleX(0)";
    }
  }, [resolvedSrc]);

  // Gate media loading to desktop viewports, and watch reduced-motion + connection state.
  useEffect(() => {
    const desktopMq = window.matchMedia(DESKTOP_MQ);
    const motionMq = window.matchMedia(REDUCED_MOTION_MQ);
    const conn = (navigator as Navigator & { connection?: NetworkConnection }).connection;

    const syncDesktop = () => setIsDesktop(desktopMq.matches);
    const syncMotion = () => setPrefersReducedMotion(motionMq.matches);
    const syncNet = () => setConstrainedNet(isConstrainedConnection());

    syncDesktop();
    syncMotion();
    syncNet();

    desktopMq.addEventListener("change", syncDesktop);
    motionMq.addEventListener("change", syncMotion);
    conn?.addEventListener("change", syncNet);
    return () => {
      desktopMq.removeEventListener("change", syncDesktop);
      motionMq.removeEventListener("change", syncMotion);
      conn?.removeEventListener("change", syncNet);
    };
  }, []);

  // Wait for product gallery images to finish loading, then preload the video in the background.
  useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    let idleId: number | null = null;
    let idleFallbackTimer: number | null = null;

    const scheduleReady = () => {
      if (cancelled) return;
      if (typeof window.requestIdleCallback === "function") {
        idleId = window.requestIdleCallback(
          () => {
            if (!cancelled) setHeroImagesSettled(true);
          },
          { timeout: 300 },
        );
      } else {
        idleFallbackTimer = window.setTimeout(() => {
          if (!cancelled) setHeroImagesSettled(true);
        }, 120);
      }
    };

    const images = Array.from(
      document.querySelectorAll<HTMLImageElement>("img[data-gallery-photo]"),
    );
    const pending = images.filter((img) => !img.complete);

    if (pending.length === 0) {
      scheduleReady();
      return () => {
        cancelled = true;
        if (idleId !== null && typeof window.cancelIdleCallback === "function") {
          window.cancelIdleCallback(idleId);
        }
        if (idleFallbackTimer !== null) window.clearTimeout(idleFallbackTimer);
      };
    }

    let remaining = pending.length;
    const onDone = () => {
      remaining -= 1;
      if (remaining <= 0) {
        window.clearTimeout(safetyTimer);
        scheduleReady();
      }
    };

    for (const img of pending) {
      img.addEventListener("load", onDone, { once: true });
      img.addEventListener("error", onDone, { once: true });
    }

    // Never block video preloading indefinitely if an off-screen carousel clone is slow.
    const safetyTimer = window.setTimeout(() => {
      scheduleReady();
    }, 1800);

    return () => {
      cancelled = true;
      window.clearTimeout(safetyTimer);
      if (idleId !== null && typeof window.cancelIdleCallback === "function") {
        window.cancelIdleCallback(idleId);
      }
      if (idleFallbackTimer !== null) window.clearTimeout(idleFallbackTimer);
      for (const img of pending) {
        img.removeEventListener("load", onDone);
        img.removeEventListener("error", onDone);
      }
    };
  }, [isDesktop, resolvedSrc]);

  // Observe proximity and visibility for play/pause lifecycle.
  useEffect(() => {
    if (!isDesktop) {
      setNearViewport(false);
      setInViewport(false);
      return;
    }
    const el = containerRef.current;
    if (!el) return;

    const prefetchIo = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setNearViewport(true);
          prefetchIo.disconnect();
        }
      },
      { rootMargin: "400px 0px", threshold: 0 },
    );

    const visibilityIo = new IntersectionObserver(
      (entries) => {
        setInViewport(entries.some((e) => e.isIntersecting));
      },
      { threshold: 0.2 },
    );

    prefetchIo.observe(el);
    visibilityIo.observe(el);

    return () => {
      prefetchIo.disconnect();
      visibilityIo.disconnect();
    };
  }, [isDesktop, resolvedSrc]);

  const deferAutoFetch = prefersReducedMotion || constrainedNet;
  // Once hero images have settled (or user scrolls near / clicks), preload full video in background.
  const shouldAttachSource =
    isDesktop && (userActivated || (!deferAutoFetch && (heroImagesSettled || nearViewport)));

  const shouldPlayInline =
    shouldAttachSource &&
    (bufferReady || userActivated) &&
    inViewport &&
    !fullscreenOpen &&
    !userPaused &&
    (!deferAutoFetch || userActivated);

  const checkBuffer = useCallback((video: HTMLVideoElement) => {
    if (hasEnoughBuffer(video)) {
      setBufferReady(true);
    }
  }, []);

  // Synchronize playback with visibility, buffer readiness, fullscreen handoff, and tab visibility.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !shouldAttachSource) return;

    const sync = () => {
      if (document.hidden || !shouldPlayInline) {
        if (!video.paused) video.pause();
        return;
      }
      const p = video.play();
      if (p !== undefined) {
        p.catch(() => {
          setIsPlaying(false);
        });
      }
    };

    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      document.removeEventListener("visibilitychange", sync);
    };
  }, [shouldAttachSource, shouldPlayInline, resolvedSrc]);

  const togglePlayPause = useCallback(() => {
    if (!shouldAttachSource) {
      setUserActivated(true);
      setUserPaused(false);
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      setUserActivated(true);
      setUserPaused(false);
      void video.play().catch(() => {});
    } else {
      setUserPaused(true);
      video.pause();
    }
  }, [shouldAttachSource]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (videoRef.current) {
        videoRef.current.muted = next;
      }
      return next;
    });
  }, []);

  const openFullscreen = useCallback(
    (trigger: HTMLButtonElement | null) => {
      triggerRef.current = trigger;
      setUserActivated(true);
      const video = videoRef.current;
      const startTime = video && Number.isFinite(video.currentTime) ? video.currentTime : 0;
      if (video && !video.paused) {
        video.pause();
      }
      setFullscreenState({ startTime, initialMuted: muted });
    },
    [muted],
  );

  const handleCloseFullscreen = useCallback((resumeTime: number, nextMuted: boolean) => {
    setMuted(nextMuted);
    setFullscreenState(null);
    const video = videoRef.current;
    if (video) {
      video.muted = nextMuted;
      if (Number.isFinite(resumeTime) && resumeTime >= 0) {
        if (video.readyState >= 1) {
          try {
            video.currentTime = resumeTime;
          } catch {
            // Ignore seek errors if metadata isn't ready yet.
          }
        } else {
          pendingResumeTimeRef.current = resumeTime;
        }
      }
    } else if (Number.isFinite(resumeTime) && resumeTime >= 0) {
      pendingResumeTimeRef.current = resumeTime;
    }
  }, []);

  const customPoster = videoPosterSrc?.trim() || null;
  const usingCustomPoster = Boolean(customPoster) && !customPosterFailed;
  const effectivePosterSrc = usingCustomPoster ? customPoster! : posterSrc;

  useEffect(() => {
    setCustomPosterFailed(false);
  }, [customPoster]);

  const viewerPosterUrl = effectivePosterSrc
    ? cfImage(productImageSource(effectivePosterSrc), { width: 1200 })
    : undefined;
  const showCenterPlayPrompt = (!shouldAttachSource || (!isPlaying && !videoReady)) && deferAutoFetch;
  const isBufferingInView =
    inViewport && shouldAttachSource && !videoReady && !userPaused && !fullscreenOpen;

  return (
    <>
      <div
        ref={containerRef}
        className="group/video relative block aspect-[.78] w-full overflow-hidden bg-muted"
      >
        {effectivePosterSrc && (
          <ProductImage
            variant="pdp"
            key={effectivePosterSrc}
            src={effectivePosterSrc}
            data-gallery-photo={usingCustomPoster ? undefined : effectivePosterSrc}
            alt={name}
            fill
            sizes="min(max(350px, calc((100svh - 56px) * .78), 20vw), 46vw)"
            className={cn(
              "pointer-events-none select-none object-cover transition-opacity duration-300 motion-reduce:transition-none",
              videoReady ? "opacity-0" : "opacity-100",
            )}
            onError={usingCustomPoster ? () => setCustomPosterFailed(true) : onPosterError}
          />
        )}

        {shouldAttachSource && (
          <video
            ref={videoRef}
            key={resolvedSrc}
            src={resolvedSrc}
            muted={muted}
            loop
            playsInline
            preload="auto"
            disableRemotePlayback
            aria-label={t("productVideoAria", { name })}
            onLoadedMetadata={(event) => {
              const el = event.currentTarget;
              const pending = pendingResumeTimeRef.current;
              if (pending !== null && pending < el.duration) {
                pendingResumeTimeRef.current = null;
                el.currentTime = pending;
              }
              checkBuffer(el);
            }}
            onLoadedData={(event) => checkBuffer(event.currentTarget)}
            onProgress={(event) => checkBuffer(event.currentTarget)}
            onCanPlay={(event) => checkBuffer(event.currentTarget)}
            onCanPlayThrough={() => setBufferReady(true)}
            onPlaying={() => {
              setVideoReady(true);
              setIsPlaying(true);
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onTimeUpdate={(event) => {
              const el = event.currentTarget;
              if (el.duration > 0 && progressBarRef.current) {
                const ratio = Math.min(1, Math.max(0, el.currentTime / el.duration));
                progressBarRef.current.style.transform = `scaleX(${ratio})`;
              }
            }}
            onError={onVideoError}
            className={cn(
              "pointer-events-none absolute inset-0 size-full transform-gpu object-cover transition-opacity duration-300 ease-out [backface-visibility:hidden] motion-reduce:transition-none",
              videoReady ? "opacity-100" : "opacity-0",
            )}
          />
        )}

        {/* Full-frame hit target: opens full-quality fullscreen viewer (matches main photo click-to-expand) */}
        <button
          type="button"
          onClick={(event) => openFullscreen(event.currentTarget)}
          aria-label={t("viewFullVideo")}
          className="absolute inset-0 z-[1] cursor-pointer focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-ring"
        />

        {/* Editorial play prompt when autoplay is deferred for reduced motion or Save-Data */}
        {showCenterPlayPrompt && (
          <div className="pointer-events-none absolute inset-0 z-[2] grid place-items-center">
            <button
              type="button"
              onClick={togglePlayPause}
              aria-label={t("playVideo")}
              title={t("playVideo")}
              className="pointer-events-auto inline-flex size-12 items-center justify-center bg-background/90 text-foreground backdrop-blur-sm transition-colors hover:bg-background focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            >
              <Play className="size-5 fill-current" aria-hidden />
            </button>
          </div>
        )}

        {/* Subtle bottom-end control cluster aligned with ProductPhotoStrip chrome */}
        <div
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 z-[2] flex items-end justify-end p-4 transition-opacity duration-200 motion-reduce:transition-none",
            isPlaying
              ? "opacity-90 group-hover/video:opacity-100 group-focus-within/video:opacity-100"
              : "opacity-100",
          )}
        >
          <div className="pointer-events-auto flex items-center gap-1.5">
            <button
              type="button"
              onClick={togglePlayPause}
              className={inlineControlClass}
              aria-label={isPlaying ? t("pauseVideo") : t("playVideo")}
              title={isPlaying ? t("pauseVideo") : t("playVideo")}
            >
              {isBufferingInView ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : isPlaying ? (
                <Pause className="size-4" aria-hidden />
              ) : (
                <Play className="size-4" aria-hidden />
              )}
            </button>

            <button
              type="button"
              onClick={toggleMute}
              className={inlineControlClass}
              aria-label={muted ? t("unmuteVideo") : t("muteVideo")}
              title={muted ? t("unmuteVideo") : t("muteVideo")}
            >
              {muted ? <VolumeX className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}
            </button>

            <button
              type="button"
              onClick={(event) => openFullscreen(event.currentTarget)}
              className={inlineControlClass}
              aria-label={t("viewFullVideo")}
              title={t("viewFullVideo")}
            >
              <Maximize className="size-4" aria-hidden />
            </button>
          </div>
        </div>

        {/* Hairline GPU-composited loop progress bar (zero React re-renders during playback) */}
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 z-[3] h-[2px] bg-foreground/15 transition-opacity duration-200",
            videoReady ? "opacity-100" : "opacity-0",
          )}
        >
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left bg-foreground/80 will-change-transform"
            style={{ transform: "scaleX(0)" }}
          />
        </div>
      </div>

      {fullscreenState && (
        <ProductVideoViewer
          src={resolvedSrc}
          posterSrc={viewerPosterUrl}
          name={name}
          startTime={fullscreenState.startTime}
          initialMuted={fullscreenState.initialMuted}
          onClose={handleCloseFullscreen}
          restoreFocus={() => triggerRef.current?.focus({ preventScroll: true })}
        />
      )}
    </>
  );
}

export function ProductVideoViewer({
  src,
  posterSrc,
  name,
  startTime,
  initialMuted,
  onClose,
  restoreFocus,
}: {
  src: string;
  posterSrc?: string;
  name: string;
  startTime: number;
  initialMuted: boolean;
  onClose: (resumeTime: number, muted: boolean) => void;
  restoreFocus: () => void;
}) {
  const t = useTranslations("ProductDetail");
  const tCommon = useTranslations("Common");

  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const initializedTimeRef = useRef(false);

  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(initialMuted);
  const [currentTime, setCurrentTime] = useState(startTime);
  const [duration, setDuration] = useState(0);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [canNativeFullscreen, setCanNativeFullscreen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);

  const revealChrome = useCallback(() => {
    setChromeVisible(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    hideTimerRef.current = window.setTimeout(() => {
      setChromeVisible(false);
    }, 2600);
  }, []);

  useEffect(() => {
    setCanNativeFullscreen(Boolean(document.fullscreenEnabled));
    revealChrome();
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, [revealChrome]);

  useEffect(() => {
    const onFsChange = () => {
      setNativeFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const handleClose = useCallback(() => {
    if (document.fullscreenElement === stageRef.current) {
      void document.exitFullscreen().catch(() => {});
    }
    const video = videoRef.current;
    const resumeTime = video && Number.isFinite(video.currentTime) ? video.currentTime : currentTime;
    onClose(resumeTime, muted);
  }, [currentTime, muted, onClose]);

  const togglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
    revealChrome();
  }, [revealChrome]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      if (videoRef.current) videoRef.current.muted = next;
      return next;
    });
    revealChrome();
  }, [revealChrome]);

  const toggleNativeFullscreen = useCallback(() => {
    const stage = stageRef.current;
    if (!stage || !document.fullscreenEnabled) return;
    if (document.fullscreenElement === stage) {
      void document.exitFullscreen().catch(() => {});
    } else {
      void stage.requestFullscreen().catch(() => {});
    }
    revealChrome();
  }, [revealChrome]);

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      const video = videoRef.current;
      if (!video || !Number.isFinite(video.duration)) return;
      const next = Math.min(video.duration, Math.max(0, video.currentTime + deltaSeconds));
      video.currentTime = next;
      setCurrentTime(next);
      revealChrome();
    },
    [revealChrome],
  );

  const showControls = chromeVisible || !playing;

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) handleClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[79] bg-black/95" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed inset-0 z-[80] overflow-hidden bg-neutral-950 text-white outline-none"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            restoreFocus();
          }}
          onKeyDown={(event) => {
            if (event.target instanceof HTMLInputElement) return;
            if (event.key === " " || event.key.toLowerCase() === "k") {
              event.preventDefault();
              togglePlay();
            } else if (event.key.toLowerCase() === "m") {
              event.preventDefault();
              toggleMute();
            } else if (event.key.toLowerCase() === "f") {
              event.preventDefault();
              toggleNativeFullscreen();
            } else if (event.key === "ArrowRight") {
              event.preventDefault();
              seekBy(5);
            } else if (event.key === "ArrowLeft") {
              event.preventDefault();
              seekBy(-5);
            }
          }}
        >
          <Dialog.Title className="sr-only">
            {t("productVideoAria", { name })}
          </Dialog.Title>

          <div
            ref={stageRef}
            onPointerMove={revealChrome}
            onFocusCapture={revealChrome}
            className="relative flex size-full items-center justify-center bg-neutral-950"
          >
            {/* Full-resolution original video, uncropped */}
            <video
              ref={videoRef}
              src={src}
              poster={posterSrc}
              muted={muted}
              autoPlay
              loop
              playsInline
              preload="auto"
              onClick={togglePlay}
              onDoubleClick={toggleNativeFullscreen}
              onLoadedMetadata={(event) => {
                const el = event.currentTarget;
                setDuration(Number.isFinite(el.duration) ? el.duration : 0);
                if (!initializedTimeRef.current && startTime > 0 && startTime < el.duration) {
                  initializedTimeRef.current = true;
                  el.currentTime = startTime;
                }
              }}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
              className="max-h-full max-w-full transform-gpu cursor-pointer object-contain select-none [backface-visibility:hidden]"
            />

            {/* Top-end viewer controls */}
            <div
              className={cn(
                "absolute end-4 top-[max(1rem,env(safe-area-inset-top))] z-10 flex items-center gap-2 transition-opacity duration-200 md:end-8 motion-reduce:transition-none",
                showControls ? "opacity-100" : "opacity-0 focus-within:opacity-100",
              )}
            >
              {canNativeFullscreen && (
                <button
                  type="button"
                  onClick={toggleNativeFullscreen}
                  className={viewerControlClass}
                  aria-label={nativeFullscreen ? t("exitFullscreen") : t("enterFullscreen")}
                  title={nativeFullscreen ? t("exitFullscreen") : t("enterFullscreen")}
                >
                  {nativeFullscreen ? (
                    <Shrink className="size-4" aria-hidden />
                  ) : (
                    <Expand className="size-4" aria-hidden />
                  )}
                </button>
              )}
              <Dialog.Close
                className={viewerControlClass}
                aria-label={tCommon("close")}
                title={tCommon("close")}
              >
                <Minimize className="size-5" aria-hidden />
              </Dialog.Close>
            </div>

            {/* Bottom transport bar */}
            <div
              className={cn(
                "absolute inset-x-0 bottom-0 z-10 bg-gradient-to-t from-black/80 via-black/45 to-transparent px-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-12 transition-opacity duration-200 md:px-8 motion-reduce:transition-none",
                showControls ? "opacity-100" : "pointer-events-none opacity-0 focus-within:pointer-events-auto focus-within:opacity-100",
              )}
            >
              <div className="mx-auto max-w-5xl space-y-3">
                <div className="group/scrubber relative flex h-5 items-center">
                  <div
                    aria-hidden
                    className="pointer-events-none relative h-[2px] w-full bg-white/25 transition-[height] duration-150 group-hover/scrubber:h-[3px] group-focus-within/scrubber:h-[3px]"
                  >
                    <div
                      className="h-full bg-white"
                      style={{
                        width: `${duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)).toFixed(2) : 0}%`,
                      }}
                    />
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={duration || 1}
                    step={0.05}
                    value={Math.min(currentTime, duration || 1)}
                    onChange={(event) => {
                      const next = parseFloat(event.target.value);
                      setCurrentTime(next);
                      if (videoRef.current) videoRef.current.currentTime = next;
                      revealChrome();
                    }}
                    aria-label={t("seekVideo")}
                    aria-valuetext={`${formatTimecode(currentTime)} / ${formatTimecode(duration)}`}
                    className="absolute inset-0 size-full cursor-pointer opacity-0 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
                  />
                </div>

                <div className="flex items-center justify-between gap-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <button
                      type="button"
                      onClick={togglePlay}
                      className={viewerControlClass}
                      aria-label={playing ? t("pauseVideo") : t("playVideo")}
                      title={playing ? t("pauseVideo") : t("playVideo")}
                    >
                      {playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}
                    </button>

                    <button
                      type="button"
                      onClick={toggleMute}
                      className={viewerControlClass}
                      aria-label={muted ? t("unmuteVideo") : t("muteVideo")}
                      title={muted ? t("unmuteVideo") : t("muteVideo")}
                    >
                      {muted ? <VolumeX className="size-4" aria-hidden /> : <Volume2 className="size-4" aria-hidden />}
                    </button>

                    <span className="text-xs font-medium tracking-wider text-white/90 tabular-nums">
                      {formatTimecode(currentTime)}
                      <span className="mx-1 text-white/50">/</span>
                      {formatTimecode(duration)}
                    </span>
                  </div>

                  <p className="hidden truncate text-xs font-semibold uppercase tracking-[0.15em] text-white/80 sm:block">
                    {name}
                  </p>
                </div>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
