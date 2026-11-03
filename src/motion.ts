import type { Transition } from "motion/react";

/**
 * The shared motion language for the whole app.
 *
 * The swipe deck already moves like this (see SwipeDeck.tsx): a soft spring
 * for anything the user can grab or interrupt, one easing curve for flights,
 * and no animation longer than ~320ms. The ingredient page reads the same
 * numbers so both features feel like one product.
 */
export const SPRING_SOFT: Transition = {
  type: "spring",
  stiffness: 290,
  damping: 23,
  mass: 0.85,
};

/** Snappier spring for small, direct movements: an ingredient entering a plate. */
export const SPRING_SNAP: Transition = {
  type: "spring",
  stiffness: 380,
  damping: 26,
  mass: 0.8,
};

/** The one non-spring curve, used for full-card flights and panel reveals. */
export const EASE_OUT: [number, number, number, number] = [
  0.24, 0.65, 0.45, 1,
];

export const DURATION = {
  /** Immediate press feedback. */
  tap: 0.12,
  /** Small state changes: placeholder fades, chips. */
  fast: 0.18,
  /** Plates settling, panels opening. */
  base: 0.24,
  /** Cards arriving. */
  enter: 0.32,
} as const;

/** Delay between two neighbouring result cards. Never adds up past three. */
export const STAGGER = 0.06;
