"use client";

import * as React from "react";
import useEmblaCarousel, {
  type UseEmblaCarouselType,
} from "embla-carousel-react";
import { cn } from "@/lib/utils";

type CarouselApi = UseEmblaCarouselType[1];
type UseCarouselParameters = Parameters<typeof useEmblaCarousel>;
type CarouselOptions = UseCarouselParameters[0];
type CarouselPlugin = UseCarouselParameters[1];

type CarouselProps = {
  opts?: CarouselOptions;
  plugins?: CarouselPlugin;
  orientation?: "horizontal" | "vertical";
  setApi?: (api: CarouselApi) => void;
  /** Applied to the Embla viewport (`overflow-hidden` wrapper) — e.g. cursor-grab for draggable strips. */
  viewportClassName?: string;
};

const CarouselContext = React.createContext<{
  carouselRef: ReturnType<typeof useEmblaCarousel>[0];
  api: ReturnType<typeof useEmblaCarousel>[1];
  scrollPrev: () => void;
  scrollNext: () => void;
  canScrollPrev: boolean;
  canScrollNext: boolean;
  selectedIndex: number;
  scrollSnapList: number[];
  scrollTo: (index: number) => void;
} | null>(null);

function useCarousel() {
  const context = React.useContext(CarouselContext);
  if (!context) {
    throw new Error("useCarousel must be used within a <Carousel />");
  }
  return context;
}

const Carousel = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement> & CarouselProps
>(
  (
    {
      orientation = "horizontal",
      opts,
      setApi,
      plugins,
      viewportClassName,
      className,
      children,
      ...props
    },
    ref
  ) => {
    const [carouselRef, api] = useEmblaCarousel(
      {
        ...opts,
        axis: orientation === "horizontal" ? "x" : "y",
      },
      plugins
    );
    const [canScrollPrev, setCanScrollPrev] = React.useState(false);
    const [canScrollNext, setCanScrollNext] = React.useState(false);
    const [selectedIndex, setSelectedIndex] = React.useState(0);
    const [scrollSnapList, setScrollSnapList] = React.useState<number[]>([]);

    const scrollPrev = React.useCallback(() => {
      api?.scrollPrev();
    }, [api]);

    const scrollNext = React.useCallback(() => {
      api?.scrollNext();
    }, [api]);

    const scrollTo = React.useCallback(
      (index: number) => {
        api?.scrollTo(index);
      },
      [api]
    );

    React.useEffect(() => {
      if (!api || !setApi) return;
      setApi(api);
    }, [api, setApi]);

    React.useEffect(() => {
      if (!api) return;
      setCanScrollPrev(api.canScrollPrev());
      setCanScrollNext(api.canScrollNext());
      setScrollSnapList(api.scrollSnapList());
      setSelectedIndex(api.selectedScrollSnap());

      api.on("select", () => {
        setSelectedIndex(api.selectedScrollSnap());
      });
      api.on("reInit", () => {
        setCanScrollPrev(api.canScrollPrev());
        setCanScrollNext(api.canScrollNext());
        setScrollSnapList(api.scrollSnapList());
        setSelectedIndex(api.selectedScrollSnap());
      });
    }, [api]);

    return (
      <CarouselContext.Provider
        value={{
          carouselRef,
          api: api ?? undefined,
          scrollPrev,
          scrollNext,
          canScrollPrev,
          canScrollNext,
          selectedIndex,
          scrollSnapList,
          scrollTo,
        }}
      >
        <div
          ref={ref}
          className={cn("relative", className)}
          {...props}
        >
          <div
            ref={carouselRef}
            className={cn("min-w-0 w-full overflow-hidden", viewportClassName)}
          >
            {React.Children.toArray(children)[0]}
          </div>
          {React.Children.toArray(children).slice(1)}
        </div>
      </CarouselContext.Provider>
    );
  }
);
Carousel.displayName = "Carousel";

const CarouselContent = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    className={cn(
      "flex",
      "ml-0",
      "min-w-0",
      "w-full",
      "gap-0",
      className
    )}
    style={{ backfaceVisibility: "hidden" }}
    {...props}
  />
));
CarouselContent.displayName = "CarouselContent";

const CarouselItem = React.forwardRef<
  HTMLDivElement,
  React.HTMLAttributes<HTMLDivElement>
>(({ className, ...props }, ref) => (
  <div
    ref={ref}
    role="group"
    aria-roledescription="slide"
    className={cn("min-w-0 shrink-0 grow-0", className)}
    {...props}
  />
));
CarouselItem.displayName = "CarouselItem";

const CarouselPrevious = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, ...props }, ref) => {
  const { scrollPrev, canScrollPrev } = useCarousel();
  return (
    <button
      ref={ref}
      type="button"
      className={cn("absolute h-8 w-8 rounded-none", className)}
      disabled={!canScrollPrev}
      onClick={scrollPrev}
      aria-label="Previous slide"
      {...props}
    />
  );
});
CarouselPrevious.displayName = "CarouselPrevious";

const CarouselNext = React.forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(({ className, ...props }, ref) => {
  const { scrollNext, canScrollNext } = useCarousel();
  return (
    <button
      ref={ref}
      type="button"
      className={cn("absolute h-8 w-8 rounded-none", className)}
      disabled={!canScrollNext}
      onClick={scrollNext}
      aria-label="Next slide"
      {...props}
    />
  );
});
CarouselNext.displayName = "CarouselNext";

function CarouselDots({
  className,
  variant = "default",
  videoIndex,
}: {
  className?: string;
  /** Light dots for use over photography (e.g. mobile PDP). */
  variant?: "default" | "onImage";
  /** Optional slide index representing a video; renders a tiny play indicator instead of a circle. */
  videoIndex?: number;
}) {
  const { scrollSnapList, selectedIndex, scrollTo } = useCarousel();
  if (scrollSnapList.length <= 1) return null;
  const onImage = variant === "onImage";
  return (
    <div
      className={cn("flex items-center justify-center gap-1.5", !onImage && "mt-3", className)}
      role="tablist"
      aria-label="Image gallery pagination"
    >
      {scrollSnapList.map((_, index) => {
        const isSelected = index === selectedIndex;
        const isVideo = videoIndex !== undefined && index === videoIndex;
        if (isVideo) {
          return (
            <button
              key={index}
              type="button"
              role="tab"
              aria-selected={isSelected}
              aria-label="Go to product video"
              onClick={() => scrollTo(index)}
              className={cn(
                "inline-flex h-2.5 w-3 items-center justify-center transition-opacity duration-200",
                onImage
                  ? isSelected
                    ? "text-white opacity-100 drop-shadow-sm"
                    : "text-white/55 hover:text-white/85"
                  : isSelected
                    ? "text-foreground opacity-100"
                    : "text-muted-foreground/55 hover:text-muted-foreground",
              )}
            >
              <svg viewBox="0 0 8 9" className="h-2.5 w-2 fill-current" aria-hidden>
                <path d="M1 1.2v6.6L7.2 4.5 1 1.2z" />
              </svg>
            </button>
          );
        }
        return (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={isSelected}
            aria-label={`Go to image ${index + 1}`}
            onClick={() => scrollTo(index)}
            className={cn(
              "h-1.5 rounded-full transition-all duration-200",
              onImage
                ? isSelected
                  ? "w-4 bg-white shadow-sm"
                  : "w-1.5 bg-white/45 hover:bg-white/75"
                : isSelected
                  ? "w-4 bg-foreground"
                  : "w-1.5 bg-muted-foreground/40 hover:bg-muted-foreground/60",
            )}
          />
        );
      })}
    </div>
  );
}

export {
  type CarouselApi,
  Carousel,
  CarouselContent,
  CarouselItem,
  CarouselPrevious,
  CarouselNext,
  CarouselDots,
  useCarousel,
};
