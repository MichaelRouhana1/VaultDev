"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Play } from "lucide-react";
import { ProductImage } from "@/components/storefront/ProductImage";
import { ProductVideoViewer } from "@/components/storefront/ProductDetailVideo";
import { cfImage, productImageSource, productVideoSource } from "@/lib/cf-image";
import { cn } from "@/lib/utils";

type NetworkConnection = EventTarget & {
  effectiveType?: string;
  saveData?: boolean;
};

const REDUCED_MOTION_MQ = "(prefers-reduced-motion: reduce)";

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
 * True when enough video is buffered for smooth playback without stalling
 * (`HAVE_ENOUGH_DATA`, or at least 3s / 85% of a short clip buffered ahead).
 */
function hasEnoughBuffer(video: HTMLVideoElement): boolean {
  if (video.readyState >= 4) return true;
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration <= 0 || video.buffered.length === 0) {
    return false;
  }
  const current = video.currentTime;
  const targetAhead = Math.min(duration * 0.85, 3);
  for (let i = 0; i < video.buffered.length; i++) {
    if (video.buffered.start(i) <= current + 0.25 && video.buffered.end(i) >= current) {
      if (video.buffered.end(i) - current >= targetAhead) {
        return true;
      }
    }
  }
  return false;
}

export interface MobileProductVideoSlideProps {
  src: string;
  /** Dedicated frame captured from the video (`products.video_poster_url`), if available. */
  videoPosterSrc?: string | null;
  /** Fallback poster (Slide 1 photo) when `videoPosterSrc` is null or fails to load. */
  fallbackPosterSrc?: string;
  name: string;
  /** Strictly true only on mobile (`< 768px`) so desktop never fetches this video. */
  isMobile: boolean;
  /**
   * Flips true on the user's first touch/swipe of the carousel or tap on the video pill.
   * When false, `<video>` is not mounted and 0 video bytes are fetched.
   */
  primed: boolean;
  /** True only while this slide is the selected slide in Embla. */
  active: boolean;
  muted: boolean;
  onMutedChange: (next: boolean) => void;
  onVideoError: () => void;
  onFullscreenChange: (open: boolean) => void;
}

export function MobileProductVideoSlide({
  src,
  videoPosterSrc,
  fallbackPosterSrc,
  name,
  isMobile,
  primed,
  active,
  muted,
  onMutedChange,
  onVideoError,
  onFullscreenChange,
}: MobileProductVideoSlideProps) {
  const t = useTranslations("ProductDetail");
  const resolvedSrc = productVideoSource(src);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const progressBarRef = useRef<HTMLDivElement | null>(null);
  const pendingResumeTimeRef = useRef<number | null>(null);
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);
  const [constrainedNet, setConstrainedNet] = useState(false);
  const [customPosterFailed, setCustomPosterFailed] = useState(false);
  const [userActivated, setUserActivated] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [bufferReady, setBufferReady] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [fullscreenState, setFullscreenState] = useState<{
    startTime: number;
    initialMuted: boolean;
  } | null>(null);

  const customPoster = videoPosterSrc?.trim() || null;
  const usingCustomPoster = Boolean(customPoster) && !customPosterFailed;
  const effectivePosterSrc = usingCustomPoster ? customPoster! : fallbackPosterSrc;

  useEffect(() => {
    setCustomPosterFailed(false);
  }, [customPoster]);

  // Prefetch dedicated video poster image as soon as the user first touches/swipes the carousel.
  useEffect(() => {
    if (!isMobile || !primed || !usingCustomPoster || !customPoster) return;
    const preloader = new Image();
    preloader.src = cfImage(productImageSource(customPoster), { width: 1200 });
  }, [isMobile, primed, usingCustomPoster, customPoster]);

  const fullscreenOpen = fullscreenState !== null;

  useEffect(() => {
    onFullscreenChange(fullscreenOpen);
  }, [fullscreenOpen, onFullscreenChange]);

  // Reset per-video state cleanly if product/video URL changes.
  useEffect(() => {
    setUserActivated(false);
    setAutoplayBlocked(false);
    setBufferReady(false);
    setVideoReady(false);
    setIsPlaying(false);
    setFullscreenState(null);
    if (progressBarRef.current) {
      progressBarRef.current.style.transform = "scaleX(0)";
    }
  }, [resolvedSrc]);

  useEffect(() => {
    const motionMq = window.matchMedia(REDUCED_MOTION_MQ);
    const conn = (navigator as Navigator & { connection?: NetworkConnection }).connection;

    const syncMotion = () => setPrefersReducedMotion(motionMq.matches);
    const syncNet = () => setConstrainedNet(isConstrainedConnection());

    syncMotion();
    syncNet();

    motionMq.addEventListener("change", syncMotion);
    conn?.addEventListener("change", syncNet);
    return () => {
      motionMq.removeEventListener("change", syncMotion);
      conn?.removeEventListener("change", syncNet);
    };
  }, []);

  // Keep DOM video muted prop aligned with parent mute toggle.
  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.muted = muted;
    }
  }, [muted]);

  const deferAutoFetch = prefersReducedMotion || constrainedNet;
  // 0 video bytes until user interacts (`primed`) on mobile; on Save-Data/reduced-motion wait for explicit tap.
  const shouldAttachSource = isMobile && (userActivated || (primed && !deferAutoFetch));
  const shouldPlayInline =
    shouldAttachSource &&
    active &&
    !fullscreenOpen &&
    !autoplayBlocked &&
    (bufferReady || userActivated) &&
    (!deferAutoFetch || userActivated);

  const checkBuffer = useCallback((video: HTMLVideoElement) => {
    if (hasEnoughBuffer(video)) {
      setBufferReady(true);
    }
  }, []);

  // Play only while Slide 2 is active and tab is visible; pause immediately on swipe away or hide.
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
          // iOS Low Power Mode or strict autoplay policy blocked inline play:
          // surface a clean Play button over the poster instead of a frozen frame.
          setAutoplayBlocked(true);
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

  const handleManualInlinePlay = useCallback(() => {
    setUserActivated(true);
    setAutoplayBlocked(false);
    const video = videoRef.current;
    if (video) {
      void video.play().catch(() => {
        setAutoplayBlocked(true);
      });
    }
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

  const handleCloseFullscreen = useCallback(
    (resumeTime: number, nextMuted: boolean) => {
      onMutedChange(nextMuted);
      setFullscreenState(null);
      const video = videoRef.current;
      if (video) {
        video.muted = nextMuted;
        if (Number.isFinite(resumeTime) && resumeTime >= 0) {
          if (video.readyState >= 1) {
            try {
              video.currentTime = resumeTime;
            } catch {
              // Ignore seek errors before metadata.
            }
          } else {
            pendingResumeTimeRef.current = resumeTime;
          }
        }
      } else if (Number.isFinite(resumeTime) && resumeTime >= 0) {
        pendingResumeTimeRef.current = resumeTime;
      }
    },
    [onMutedChange],
  );

  const viewerPosterUrl = effectivePosterSrc
    ? cfImage(productImageSource(effectivePosterSrc), { width: 1200 })
    : undefined;

  const showCenterPlayButton =
    active &&
    !fullscreenOpen &&
    !isPlaying &&
    (autoplayBlocked || (deferAutoFetch && !userActivated));

  const isBufferingInView =
    active &&
    shouldAttachSource &&
    !videoReady &&
    !autoplayBlocked &&
    !fullscreenOpen &&
    (!deferAutoFetch || userActivated);

  return (
    <>
      <div
        data-video-slide="true"
        className="relative aspect-[2/3] w-full overflow-hidden bg-muted"
      >
        {/* Video poster: real video frame when available (lazy + prefetched on first touch), else Slide 1 photo */}
        {effectivePosterSrc && (
          <ProductImage
            variant="pdp"
            key={effectivePosterSrc}
            src={effectivePosterSrc}
            alt={name}
            fill
            loading={usingCustomPoster ? (primed || active ? "eager" : "lazy") : "eager"}
            sizes="100vw"
            onError={usingCustomPoster ? () => setCustomPosterFailed(true) : undefined}
            className={cn(
              "pointer-events-none select-none object-cover transition-opacity duration-300 motion-reduce:transition-none",
              videoReady ? "opacity-0" : "opacity-100",
            )}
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
              setAutoplayBlocked(false);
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

        {/* Tap anywhere on the video frame to open full-quality fullscreen viewer */}
        <button
          type="button"
          onPointerDown={(event) => {
            pointerDownPosRef.current = { x: event.clientX, y: event.clientY };
          }}
          onClick={(event) => {
            const down = pointerDownPosRef.current;
            pointerDownPosRef.current = null;
            if (down && Math.hypot(event.clientX - down.x, event.clientY - down.y) > 10) {
              return;
            }
            openFullscreen(event.currentTarget);
          }}
          aria-label={t("viewFullVideo")}
          className="absolute inset-0 z-[1] cursor-pointer focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-ring"
        />

        {/* Quiet buffering indicator on poster if user swiped to Slide 2 before preload completed */}
        {isBufferingInView && (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0 z-[2] grid place-items-center"
          >
            <span className="inline-flex size-11 items-center justify-center rounded-full bg-black/45 text-white backdrop-blur-sm">
              <Loader2 className="size-5 animate-spin" />
            </span>
          </div>
        )}

        {/* Clean Play prompt when iOS Low Power Mode, Save-Data, or reduced motion defers autoplay */}
        {showCenterPlayButton && (
          <div className="pointer-events-none absolute inset-0 z-[2] grid place-items-center">
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                handleManualInlinePlay();
              }}
              aria-label={t("playVideo")}
              className="pointer-events-auto inline-flex size-12 items-center justify-center rounded-full bg-black/55 text-white shadow-[0_2px_12px_rgba(0,0,0,0.35)] backdrop-blur-sm transition-colors hover:bg-black/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
            >
              <Play className="ms-0.5 size-5 fill-current" aria-hidden />
            </button>
          </div>
        )}

        {/* Hairline GPU-composited progress indicator at the bottom edge of the frame */}
        <div
          aria-hidden
          className={cn(
            "pointer-events-none absolute inset-x-0 bottom-0 z-[3] h-[2px] bg-white/20 transition-opacity duration-200",
            videoReady ? "opacity-100" : "opacity-0",
          )}
        >
          <div
            ref={progressBarRef}
            className="h-full w-full origin-left bg-white/90 will-change-transform"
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
