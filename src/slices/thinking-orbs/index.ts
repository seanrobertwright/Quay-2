export { ThinkingOrb, type ThinkingOrbProps } from "./ThinkingOrb.tsx";
export {
  ORB_DESIGNS,
  ORB_SIZES,
  ORB_SIZE_PX,
  REDUCED_MOTION_TIME,
  type OrbDesign,
  type OrbDot,
  type OrbFrame,
  type OrbLine,
  type OrbSize,
} from "./types.ts";
export { orbFrame, orbFrameAtGeometryTime, resolveOrb, type OrbMode, type OrbResolved } from "./orbEngine.ts";
export { orbInk, paintOrbFrame } from "./orbPaint.ts";
export { createOrbClock, sharedOrbClock, type OrbClock, type OrbClockHost, type OrbClockListener } from "./orbClock.ts";
