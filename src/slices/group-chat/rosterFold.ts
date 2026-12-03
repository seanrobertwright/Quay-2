// When a Group chat stage tab folds its roster rail behind the control bar's Roster toggle, and the
// one shape the tab hands both the toggle and the folded rail.

/** The roster rail's width beside the stream, in pixels, and the folded roster panel's widest. */
export const RAIL_WIDTH_PX = 256;
/** The narrowest the stream's column may be beside the rail, in pixels. */
export const STREAM_MIN_PX = 360;
/** Below this tab width, in pixels, the stream's column beside the rail would be narrower than `STREAM_MIN_PX`, so the rail folds behind the control bar's Roster toggle. */
export const FOLD_BELOW_PX = RAIL_WIDTH_PX + STREAM_MIN_PX;

/** The folded roster: whether its panel is open, the panel's element id, and the toggle's and Escape's ways to change that. */
export interface RosterFold {
  open: boolean;
  panelId: string;
  onToggle: () => void;
  onClose: () => void;
}
