// Ported from haplollc/ThinkingOrbs (MIT License).
// Copyright (c) 2026 Haplo LLC
// Copyright (c) 2026 Jakub Antalik (the original thinking-orbs designs and engine)
// See LICENSE.MIT in this directory for the full license text.

/** The nine thinking orb designs, each hand-tuned for one kind of activity. */
export const ORB_DESIGNS = [
  "working",
  "searching",
  "solving",
  "listening",
  "connecting",
  "weaving",
  "composing",
  "breathing",
  "shaping",
] as const;

export type OrbDesign = (typeof ORB_DESIGNS)[number];

/** The two tuned sizes; each has its own dot count, dot radius and speed rather than linear scaling. */
export const ORB_SIZES = ["regular", "small"] as const;

export type OrbSize = (typeof ORB_SIZES)[number];

/** Side length in CSS pixels for each tuned preset size. */
export const ORB_SIZE_PX: Record<OrbSize, number> = {
  regular: 64,
  small: 20,
};

/** Representative geometry time (in design-scaled units) drawn as a still frame under reduced motion. */
export const REDUCED_MOTION_TIME = 0.6;

/** One dot in a finished frame, in the frame's own point space (0..size on both axes). */
export interface OrbDot {
  x: number;
  y: number;
  /** Depth: larger is nearer. Dots in a frame are sorted ascending (far to near). */
  z: number;
  r: number;
  /** Ink on paper, 0 (darkest) to 1 (white). Mirrored (`1 - white`) on a dark background. */
  white: number;
  /** Opacity, 0 to 1. */
  a: number;
}

/** A stroked edge between two dots (drawn only by `connecting`). */
export interface OrbLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Ink on paper, as `OrbDot.white`. */
  white: number;
  /** Opacity, 0 to 1. */
  a: number;
  /** Stroke width in CSS pixels. */
  w: number;
}

/** One finished instant of an orb: draw `lines` first, then `dots` in array order (far to near). */
export interface OrbFrame {
  dots: OrbDot[];
  lines: OrbLine[];
}
