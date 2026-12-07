import type { ReactNode, Ref } from "react";
import { TileIcon } from "./tile-icon.tsx";

export type SnapshotCount = readonly [label: string, count: number];

/** A board's counts as one card; its title link covers the card, so the whole card opens the board. */
export function BoardSnapshot({
  title,
  icon,
  href,
  status,
  note,
  counts,
  sectionRef,
  headingRef,
  children,
}: {
  title: string;
  icon: "deals" | "leads";
  href: string;
  status: string | null;
  /** Why the counts shown may be incomplete or out of date. */
  note?: string | null;
  counts: readonly SnapshotCount[];
  sectionRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  const snapshotClass = `home-slice home-bento-tile home-snapshot home-${icon}-snapshot`;
  return (
    <section className={snapshotClass} ref={sectionRef} aria-label={title}>
      <header className="home-tile-head">
        <h2 tabIndex={-1} ref={headingRef}>
          <a className="home-snapshot-link" href={href}>
            <TileIcon name={icon} />
            {title}
          </a>
        </h2>
      </header>
      {status ? (
        <span className="home-tile-status" role="status">
          {status}
        </span>
      ) : (
        <span className="home-snapshot-counts">
          {counts.map(([label, count]) => (
            <span key={label} className="home-snapshot-count">
              <strong>{count}</strong> {label}
            </span>
          ))}
        </span>
      )}
      {note && (
        <span className="home-snapshot-note" role="status">
          {note}
        </span>
      )}
      {children}
    </section>
  );
}
