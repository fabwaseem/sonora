import type { Transition, Variants } from "motion/react";

/** Shared studio motion — short, quiet, product-feeling. */
export const STUDIO_EASE = [0.16, 1, 0.3, 1] as const;

export const studioTransition: Transition = {
  duration: 0.16,
  ease: STUDIO_EASE,
};

/** Whole-screen / mode swaps — keep nearly invisible. */
export const studioPageTransition: Transition = {
  duration: 0.1,
  ease: STUDIO_EASE,
};

/** TTS right rail show/hide (Voices tab expands main). */
export const studioRailTransition: Transition = {
  duration: 0.34,
  ease: STUDIO_EASE,
};

export const TTS_RAIL_WIDTH = 300;
export const STUDIO_NAV_WIDTH = 220;

export const studioSpring: Transition = {
  type: "spring",
  stiffness: 420,
  damping: 36,
  mass: 0.8,
};

/** Mode / tab page enter + exit — opacity only, no slide. */
export function studioPageVariants(reduce: boolean): Variants {
  return {
    initial: { opacity: reduce ? 1 : 0.72 },
    animate: { opacity: 1 },
    exit: { opacity: reduce ? 1 : 0.72 },
  };
}

export function studioListContainer(reduce: boolean): Variants {
  return {
    hidden: {},
    show: {
      transition: {
        staggerChildren: reduce ? 0 : 0.035,
        delayChildren: reduce ? 0 : 0.02,
      },
    },
  };
}

export function studioListItem(reduce: boolean): Variants {
  if (reduce) {
    return {
      hidden: { opacity: 0 },
      show: { opacity: 1, transition: { duration: 0.15 } },
    };
  }
  return {
    hidden: { opacity: 0, y: 8 },
    show: {
      opacity: 1,
      y: 0,
      transition: studioTransition,
    },
  };
}
