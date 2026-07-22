import type { ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  studioListContainer,
  studioListItem,
  studioPageTransition,
  studioPageVariants,
} from "@/lib/studioMotion";
import { cn } from "@/lib/utils";

/** Soft fade for studio mode + tab panels. */
export function StudioFade({
  id,
  className,
  children,
}: {
  id: string;
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.div
      key={id}
      className={className}
      variants={studioPageVariants(reduce)}
      initial="initial"
      animate="animate"
      exit="exit"
      transition={studioPageTransition}
    >
      {children}
    </motion.div>
  );
}

/** Stagger children on mount (lists, model rows). */
export function StudioStagger({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.div
      className={className}
      variants={studioListContainer(reduce)}
      initial="hidden"
      animate="show"
    >
      {children}
    </motion.div>
  );
}

export function StudioStaggerItem({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.div className={cn(className)} variants={studioListItem(reduce)}>
      {children}
    </motion.div>
  );
}
