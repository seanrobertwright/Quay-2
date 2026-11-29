// Ported from haplollc/ThinkingOrbs (MIT License):
//   Sources/ThinkingOrbs/ThinkingOrb.swift (`OrbCanvas.paint`)
// Copyright (c) 2026 Haplo LLC
// Copyright (c) 2026 Jakub Antalik (the original thinking-orbs designs and engine)
// See LICENSE.MIT in this directory for the full license text.

import type { OrbFrame } from "./types.ts";

const TWO_PI = Math.PI * 2;

/** Pre-quantised 8-bit matte grayscale colors so painting allocates no strings per dot. */
const INKS: readonly string[] = Array.from({ length: 256 }, (_, i) => `rgb(${i},${i},${i})`);

/** Converts a 0..1 ink-on-paper value into a dark- or light-theme grayscale CSS color. */
export function orbInk(white: number, dark: boolean): string {
  const w = Math.min(1, Math.max(0, white));
  const index = Math.floor((dark ? 1 - w : w) * 255 + 0.5);
  return INKS[index];
}

/**
 * Paints one finished orb frame onto a 2D canvas context scaled to CSS pixels.
 * Draws lines first so nodes sit cleanly on top of their edges, then dots in z-sorted order.
 * Clamps alpha to `[0, 1]` because Canvas 2D silently ignores out-of-range `globalAlpha` writes.
 */
export function paintOrbFrame(ctx: CanvasRenderingContext2D, frame: OrbFrame, sizePx: number, dark: boolean): void {
  ctx.clearRect(0, 0, sizePx, sizePx);

  for (let i = 0; i < frame.lines.length; i++) {
    const line = frame.lines[i];
    ctx.globalAlpha = Math.min(1, Math.max(0, line.a));
    ctx.strokeStyle = orbInk(line.white, dark);
    ctx.lineWidth = line.w;
    ctx.beginPath();
    ctx.moveTo(line.x1, line.y1);
    ctx.lineTo(line.x2, line.y2);
    ctx.stroke();
  }

  for (let i = 0; i < frame.dots.length; i++) {
    const dot = frame.dots[i];
    ctx.globalAlpha = Math.min(1, Math.max(0, dot.a));
    ctx.fillStyle = orbInk(dot.white, dark);
    ctx.beginPath();
    ctx.arc(dot.x, dot.y, dot.r, 0, TWO_PI);
    ctx.fill();
  }

  ctx.globalAlpha = 1;
}
