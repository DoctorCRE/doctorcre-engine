import { type ReactNode, useState } from "react";

const SECTIONS = ["relationships", "commission", "touchpoints", "history", "radar"] as const;
export type RailSection = (typeof SECTIONS)[number];
export type Fold = { open: boolean; toggle(): void };

const besidePlan = () => matchMedia("(min-width: 901px)").matches;

/** Beside the plan one section opens at a time, so the column never outgrows the screen; a phone scrolls and opens them all. */
export function useRailFolds() {
  const [open, setOpen] = useState<ReadonlySet<RailSection>>(() => new Set(besidePlan() ? ["touchpoints"] : SECTIONS));
  const show = (section: RailSection) => setOpen(new Set(besidePlan() ? [section] : [...open, section]));
  const fold = (section: RailSection): Fold => ({
    open: open.has(section),
    toggle: () =>
      open.has(section) ? setOpen(new Set([...open].filter((shown) => shown !== section))) : show(section),
  });
  return { fold, show };
}

export function FoldButton({ fold, children }: { fold: Fold; children: ReactNode }) {
  return (
    <button className="dcc-head-button" type="button" aria-expanded={fold.open} onClick={fold.toggle}>
      {children}
      <svg className="dcc-icon" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor">
        <path d="M6 3.5L10.5 8 6 12.5" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
