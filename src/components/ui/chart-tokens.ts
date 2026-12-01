/** Fills and strokes the Sankey waterfall and the Allocation flow chart share, so they read as siblings. */
import type { CSSProperties } from "react";

export const LIT_FILL = "var(--acc-dist)";
export const LIT_INK = "var(--acc-dist-ink)";
export const START_FILL = "var(--clr-dark-purple-5)";
export const START_STROKE = "var(--clr-dark-purple-40)";
export const STEP_FILL = "var(--clr-dark-purple-10)";
export const STEP_STROKE = "var(--clr-dark-purple-60)";
export const HATCH_STROKE = "var(--clr-dark-purple-40)";
export const HATCH_CELL = 6;
export const HATCH_ANGLE_DEG = 45;

/** Below this content width the mass and CO₂e waterfalls switch to rows. */
export const ROWS_BELOW_PX = 720;

/** The water hatch as CSS, for HTML bars. */
export const HATCH_BACKGROUND: CSSProperties = {
  backgroundImage:
    "repeating-linear-gradient(135deg, var(--clr-dark-purple-40) 0 1px, transparent 1px 5px)",
};
