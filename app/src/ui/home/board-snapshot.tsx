import type { ReactNode, Ref } from "react";
import { TileIcon } from "./tile-icon.tsx";

export type SnapshotCount = readonly [label: string, count: number];

/** A board's counts as one card; the whole card opens the board. */
export function BoardSnapshot({
  title,
  icon,
  href,
  status,
  counts,
  sectionRef,
  headingRef,
  children,
}: {
  title: string;
  icon: "deals" | "leads";
  href: string;
  status: string | null;
  counts: readonly SnapshotCount[];
  sectionRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  const snapshotClass = `home-slice home-bento-tile home-snapshot home-${icon}-snapshot`;
  return (
    <section className={snapshotClass} ref={sectionRef} aria-label={title}>
      <a className="home-snapshot-link" href={href}>
        <header className="home-tile-head">
          <h2 tabIndex={-1} ref={headingRef}>
            <TileIcon name={icon} />
            {title}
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
      </a>
      {children}
    </section>
  );
}
