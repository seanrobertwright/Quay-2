/// <reference types="node" />
import { test } from "node:test";
import assert from "node:assert/strict";
import { orbFrame, orbFrameAtGeometryTime, resolveOrb } from "./orbEngine.ts";
import { orbInk, paintOrbFrame } from "./orbPaint.ts";
import { ORB_DESIGNS, ORB_SIZES, ORB_SIZE_PX, REDUCED_MOTION_TIME, type OrbDesign, type OrbSize } from "./types.ts";

// Hard-coded golden dot and line counts from haplollc/ThinkingOrbs orbs-golden.json at t = 0.6.
const GOLDEN_COUNTS_AT_0_6: ReadonlyArray<readonly [OrbDesign, OrbSize, number, number]> = [
  ["working", "regular", 516, 0],
  ["working", "small", 39, 0],
  ["searching", "regular", 204, 0],
  ["searching", "small", 54, 0],
  ["solving", "regular", 138, 0],
  ["solving", "small", 30, 0],
  ["listening", "regular", 134, 0],
  ["listening", "small", 42, 0],
  ["connecting", "regular", 48, 81],
  ["connecting", "small", 9, 0],
  ["weaving", "regular", 153, 0],
  ["weaving", "small", 35, 0],
  ["composing", "regular", 566, 0],
  ["composing", "small", 208, 0],
  ["breathing", "regular", 484, 0],
  ["breathing", "small", 120, 0],
  ["shaping", "regular", 24, 0],
  ["shaping", "small", 18, 0],
];

test("every design and size produces the upstream golden dot and line counts at t = 0.6", () => {
  for (const [design, size, expectedDots, expectedLines] of GOLDEN_COUNTS_AT_0_6) {
    const resolved = resolveOrb(design, size);
    const frame = orbFrameAtGeometryTime(resolved, ORB_SIZE_PX[size], REDUCED_MOTION_TIME);
    assert.equal(frame.dots.length, expectedDots, `${design} ${size} dot count`);
    assert.equal(frame.lines.length, expectedLines, `${design} ${size} line count`);
  }
});

test("first dot coordinates match upstream golden vectors within 1e-4", () => {
  const workingReg = orbFrameAtGeometryTime(resolveOrb("working", "regular"), 64, 0.6).dots[0];
  assert.ok(Math.abs(workingReg.x - 32.34438) < 1e-4);
  assert.ok(Math.abs(workingReg.y - 30.683937) < 1e-4);
  assert.ok(Math.abs(workingReg.z - -24.13443) < 1e-4);
  assert.ok(Math.abs(workingReg.r - 0.356187) < 1e-4);
  assert.ok(Math.abs(workingReg.white - 0.72) < 1e-4);
  assert.ok(Math.abs(workingReg.a - 0.200238) < 1e-4);

  const shapingSmall = orbFrameAtGeometryTime(resolveOrb("shaping", "small"), 20, 0.6).dots[0];
  assert.ok(Math.abs(shapingSmall.x - 10) < 1e-4);
  assert.ok(Math.abs(shapingSmall.y - 2.906581) < 1e-4);
  assert.equal(shapingSmall.z, 0);
  assert.ok(Math.abs(shapingSmall.r - 0.831194) < 1e-4);
});

test("every frame sorts dots far to near, drops invisible marks, and produces finite values", () => {
  for (const design of ORB_DESIGNS) {
    for (const size of ORB_SIZES) {
      const frame = orbFrame(design, size, 1.25);
      assert.ok(frame.dots.length > 0, `${design} ${size} has dots`);
      for (let i = 0; i < frame.dots.length; i++) {
        const d = frame.dots[i];
        assert.ok(Number.isFinite(d.x) && Number.isFinite(d.y) && Number.isFinite(d.z), `${design} ${size} finite pos`);
        assert.ok(Number.isFinite(d.r) && d.r > 0, `${design} ${size} positive radius`);
        assert.ok(Number.isFinite(d.a) && d.a >= 0.02, `${design} ${size} visible alpha`);
        if (i > 0) {
          assert.ok(frame.dots[i - 1].z <= d.z, `${design} ${size} z-sorted ascending`);
        }
      }
      if (design !== "connecting") {
        assert.equal(frame.lines.length, 0, `${design} draws no lines`);
      }
      if (design === "shaping") {
        assert.ok(frame.dots.every((d) => d.z === 0), "shaping stays flat at z = 0");
      }
    }
  }
});

test("non-finite times clamp to time zero and negative times remain finite", () => {
  for (const design of ["solving", "shaping", "connecting", "working"] as const) {
    const atZero = orbFrame(design, "small", 0);
    assert.deepEqual(orbFrame(design, "small", Number.NaN), atZero, `${design} NaN clamps to 0`);
    assert.deepEqual(orbFrame(design, "small", Number.POSITIVE_INFINITY), atZero, `${design} +Inf clamps to 0`);
    assert.deepEqual(orbFrame(design, "small", Number.NEGATIVE_INFINITY), atZero, `${design} -Inf clamps to 0`);

    const neg = orbFrame(design, "small", -3.7);
    assert.ok(neg.dots.length > 0, `${design} negative time still renders dots`);
    assert.ok(neg.dots.every((d) => Number.isFinite(d.x) && Number.isFinite(d.y)), `${design} negative time finite`);
  }
});

test("orbInk mirrors white values for dark themes and clamps out-of-range inputs", () => {
  assert.equal(orbInk(0, false), "rgb(0,0,0)");
  assert.equal(orbInk(1, false), "rgb(255,255,255)");
  assert.equal(orbInk(0, true), "rgb(255,255,255)");
  assert.equal(orbInk(1, true), "rgb(0,0,0)");
  assert.equal(orbInk(-0.5, true), "rgb(255,255,255)");
  assert.equal(orbInk(2, true), "rgb(0,0,0)");
});

test("paintOrbFrame clears the box, draws lines before dots, flips ink by theme, and resets alpha", () => {
  const ops: string[] = [];
  let lastFill = "";
  let lastStroke = "";
  const ctx = {
    globalAlpha: 1,
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    clearRect: (...args: number[]) => ops.push(`clear:${args.join(",")}`),
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {
      lastStroke = ctx.strokeStyle;
      ops.push("stroke");
    },
    arc: () => {},
    fill: () => {
      lastFill = ctx.fillStyle;
      ops.push("fill");
    },
  };

  const frame = {
    lines: [{ x1: 1, y1: 2, x2: 3, y2: 4, white: 0, a: 0.4, w: 1 }],
    dots: [{ x: 10, y: 10, z: 0, r: 2, white: 0, a: 0.5 }],
  };

  paintOrbFrame(ctx as unknown as CanvasRenderingContext2D, frame, 20, true);
  assert.deepEqual(ops, ["clear:0,0,20,20", "stroke", "fill"]);
  assert.equal(lastStroke, "rgb(255,255,255)");
  assert.equal(lastFill, "rgb(255,255,255)");
  assert.equal(ctx.globalAlpha, 1);

  paintOrbFrame(ctx as unknown as CanvasRenderingContext2D, frame, 20, false);
  assert.equal(lastStroke, "rgb(0,0,0)");
  assert.equal(lastFill, "rgb(0,0,0)");
});

test("paintOrbFrame clamps alpha above 1 so Canvas 2D does not keep the previous dot's alpha", () => {
  const alphas: number[] = [];
  let currentAlpha = 1;
  const ctx = {
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      // Mirror HTML5 Canvas 2D: ignore out-of-range writes.
      if (v >= 0 && v <= 1) currentAlpha = v;
    },
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 0,
    clearRect: () => {},
    beginPath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    stroke: () => {},
    arc: () => {},
    fill: () => alphas.push(currentAlpha),
  };

  paintOrbFrame(
    ctx as unknown as CanvasRenderingContext2D,
    {
      lines: [],
      dots: [
        { x: 5, y: 5, z: -1, r: 1, white: 0.5, a: 0.25 },
        { x: 10, y: 10, z: 1, r: 2, white: 0.1, a: 1.04 },
      ],
    },
    20,
    true,
  );

  assert.deepEqual(alphas, [0.25, 1]);
});
