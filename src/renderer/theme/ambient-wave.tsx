/* The circadian ambient wave: three shallow wave lines across the bottom of a
   region, behind its content. Decorative only (aria-hidden, no pointer
   events). Every region draws the wave in window coordinates, so the waves
   line up across the sidebar, main area and chat column, and all of them
   share one clock: speed changes with the phase without jumping. */
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { useReduceMotion } from "../lib/motion";
import { useTheme } from "./controller";

// One period is 1200 units = 100vw; each layer is two periods wide and
// slides by one period per loop. The SVG is static: only its layer moves,
// by a compositor transform, so blur filters are rasterised once.
const width = 2400;
const height = 165;
function wave(
  base: number,
  amplitude: number,
  cycles: number,
  shift: number,
  fill: number,
  shadow: boolean,
) {
  const turn = (x: number, scale: number) =>
    Math.sin(((x / 1200) * cycles * scale + shift) * Math.PI * 2);
  const points: string[] = [];
  for (let x = 0; x <= width; x += 20)
    points.push(
      `${x} ${(base + amplitude * (turn(x, 1) + 0.35 * turn(x, 2))).toFixed(1)}`,
    );
  const line = `M${points.join(" L")}`;
  return {
    line,
    area: `${line} L${width} ${height} L0 ${height} Z`,
    // The crest glow is brightest at the peaks: a vertical gradient from the
    // highest point of the line down to its troughs.
    peak: base - amplitude * 1.35,
    trough: base + amplitude,
    fill,
    shadow,
  };
}
// Back to front; the front layers cast a soft shadow onto the ones behind.
const layers = [
  { ...wave(88, 26, 1, 0, 0.8, false), loop: 1, reverse: false },
  { ...wave(108, 19, 2, 0.3, 0.5, true), loop: 1.45, reverse: true },
  { ...wave(126, 15, 1, 0.6, 0.6, true), loop: 2.1, reverse: false },
];

// The shared clock, in milliseconds of a 24 s loop at rate 1.
const base = 24_000;
let clock = { at: 0, value: 0, rate: 1 };
const running = new Set<Animation>();
const clockValue = (now: number) => clock.value + (now - clock.at) * clock.rate;
function sync(animation: Animation) {
  animation.playbackRate = clock.rate;
  animation.currentTime = clockValue(performance.now());
}
function setRate(rate: number) {
  if (rate === clock.rate) return;
  const now = performance.now();
  clock = { at: now, value: clockValue(now), rate };
  running.forEach(sync);
}

export function AmbientWave({ intensity = 1 }: { intensity?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  // useId() output is not a safe url(#...) fragment as is.
  const id = `wave${useId().replace(/[^\w-]/g, "")}`;
  const { setting, resolved } = useTheme();
  const reduce = useReduceMotion();
  const animate = setting.wave && !reduce;

  // Draw in window coordinates: shift by the region's left edge.
  useLayoutEffect(() => {
    const element = ref.current;
    const region = element?.parentElement;
    if (!element || !region) return;
    const place = () =>
      element.style.setProperty(
        "--wave-x",
        `${-region.getBoundingClientRect().left}px`,
      );
    place();
    const observer = new ResizeObserver(place);
    observer.observe(region);
    observer.observe(document.documentElement);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setRate(base / 1000 / resolved.wave.duration);
  }, [resolved.wave.duration]);

  useEffect(() => {
    if (!animate || !ref.current) return;
    const created = Array.from(
      ref.current.querySelectorAll<HTMLElement>("[data-wave-layer]"),
      (element, index) => {
        const layer = layers[index]!;
        const frames = ["translateX(0)", "translateX(-50%)"];
        if (layer.reverse) frames.reverse();
        const animation = element.animate(
          frames.map((transform) => ({ transform })),
          {
            duration: base * layer.loop,
            iterations: Infinity,
            easing: "linear",
          },
        );
        sync(animation);
        running.add(animation);
        return animation;
      },
    );
    return () =>
      created.forEach((animation) => {
        running.delete(animation);
        animation.cancel();
      });
  }, [animate]);

  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="circadian-wave"
      data-testid="ambient-wave"
      hidden={!setting.wave}
      style={{ ["--wave-intensity" as string]: intensity }}
    >
      {layers.map((layer, index) => {
        const fill = `${id}-fill-${index}`;
        const crest = `${id}-crest-${index}`;
        return (
          <div key={index} data-wave-layer className="circadian-wave-layer">
            <svg
              viewBox={`0 0 ${width} ${height}`}
              preserveAspectRatio="none"
              focusable="false"
            >
              <defs>
                <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopOpacity={layer.fill} />
                  <stop offset="1" stopOpacity={0} />
                </linearGradient>
                <linearGradient
                  id={crest}
                  gradientUnits="userSpaceOnUse"
                  x1="0"
                  y1={layer.peak}
                  x2="0"
                  y2={layer.trough}
                >
                  <stop offset="0" className="circadian-wave-glow" />
                  <stop
                    offset="1"
                    className="circadian-wave-glow"
                    stopOpacity={0.2}
                  />
                </linearGradient>
              </defs>
              {layer.shadow && (
                <path
                  d={layer.line}
                  className="circadian-wave-shadow"
                  filter={`url(#${id}-shadow)`}
                />
              )}
              <path d={layer.area} fill={`url(#${fill})`} />
              <path
                d={layer.line}
                className="circadian-wave-halo"
                stroke={`url(#${crest})`}
                filter={`url(#${id}-glow)`}
              />
              <path
                d={layer.line}
                className="circadian-wave-crest"
                stroke={`url(#${crest})`}
              />
            </svg>
          </div>
        );
      })}
      {/* Shared filters, in a zero-size SVG. */}
      <svg className="circadian-wave-defs" focusable="false">
        <filter id={`${id}-glow`} x="-5%" y="-50%" width="110%" height="200%">
          <feGaussianBlur stdDeviation="5" />
        </filter>
        <filter id={`${id}-shadow`} x="-5%" y="-50%" width="110%" height="200%">
          <feOffset dy="-4" />
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </svg>
    </div>
  );
}
