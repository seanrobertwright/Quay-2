// Ported from haplollc/ThinkingOrbs (MIT License):
//   Sources/ThinkingOrbs/ThinkingOrb.swift
// Copyright (c) 2026 Haplo LLC
// Copyright (c) 2026 Jakub Antalik (the original thinking-orbs designs and engine)
// See LICENSE.MIT in this directory for the full license text.

import { useEffect, useRef, useState } from "react";
import { sharedOrbClock, type OrbClock } from "./orbClock.ts";
import { orbFrameAtGeometryTime, resolveOrb } from "./orbEngine.ts";
import { paintOrbFrame } from "./orbPaint.ts";
import { ORB_SIZE_PX, REDUCED_MOTION_TIME, type OrbDesign, type OrbSize } from "./types.ts";

export interface ThinkingOrbProps {
  /** Which of the nine designs to show. */
  design: OrbDesign;
  /** Tuned preset size: `"small"` (20 px, inline) or `"regular"` (64 px, centered). Defaults to `"small"`. */
  size?: OrbSize;
  /** Accessible name when the orb stands alone with no visible text beside it; omit when decorative. */
  label?: string;
  /** Extra classes on the canvas element. */
  className?: string;
  /** Internal clock override for deterministic tests; production callers leave this unset. */
  clock?: OrbClock;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function readReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function isDarkTheme(): boolean {
  if (typeof document === "undefined") return true;
  return document.documentElement.dataset.theme !== "light";
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readReducedMotion);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(REDUCED_MOTION_QUERY);
    const onChange = () => setReduced(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  return reduced;
}

/**
 * A dotted, 3D thinking orb drawn on a DPR-scaled canvas.
 *
 * Every mounted, on-screen orb ticks in phase on one shared animation clock, pauses while
 * scrolled offscreen or while the window is hidden, and renders a single still frame when
 * reduced motion is enabled. Ink is strictly grayscale and adapts to Quay's dark/light theme.
 */
export const ThinkingOrb = ({
  design,
  size = "small",
  label,
  className,
  clock = sharedOrbClock,
}: ThinkingOrbProps) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reducedMotion = useReducedMotion();
  const [onScreen, setOnScreen] = useState(true);
  const px = ORB_SIZE_PX[size];

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[entries.length - 1];
        if (entry) setOnScreen(entry.isIntersecting);
      },
      { threshold: 0 },
    );
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const resolved = resolveOrb(design, size);

    const draw = (geometryTime: number) => {
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const dpr = typeof window !== "undefined" ? Math.max(1, window.devicePixelRatio || 1) : 1;
      const backing = Math.round(px * dpr);
      if (canvas.width !== backing) canvas.width = backing;
      if (canvas.height !== backing) canvas.height = backing;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      paintOrbFrame(ctx, orbFrameAtGeometryTime(resolved, px, geometryTime), px, isDarkTheme());
    };

    if (reducedMotion) {
      draw(REDUCED_MOTION_TIME);
      if (typeof MutationObserver === "undefined" || typeof document === "undefined") return;
      const themeObserver = new MutationObserver(() => draw(REDUCED_MOTION_TIME));
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      return () => themeObserver.disconnect();
    }

    if (!onScreen) return;

    draw(clock.seconds() * resolved.speed);
    return clock.subscribe((seconds) => {
      draw(seconds * resolved.speed);
    });
  }, [design, size, px, reducedMotion, onScreen, clock]);

  const classes = className ? `block shrink-0 ${className}` : "block shrink-0";
  const accessible = label ? { role: "img" as const, "aria-label": label } : { "aria-hidden": true as const };

  return (
    <canvas
      ref={canvasRef}
      width={px}
      height={px}
      style={{ width: px, height: px }}
      data-orb={design}
      data-orb-size={size}
      className={classes}
      {...accessible}
    />
  );
};
