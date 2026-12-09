import type { ReactNode, Ref } from "react";

export type SnapshotCount = readonly [label: string, count: number, href: string];

export function BoardSnapshot({
  title,
  href,
  status,
  note,
  counts,
  sectionRef,
  headingRef,
  children,
}: {
  title: string;
  href: string;
  status: string | null;
  note?: string | null;
  counts: readonly SnapshotCount[];
  sectionRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <section className="home-snapshot" ref={sectionRef} aria-label={title}>
      <h2 tabIndex={-1} ref={headingRef}>
        <a className="v2-btn v2-btn--quiet" href={href}>
          {title} <span aria-hidden="true">↗</span>
        </a>
      </h2>
      {status ? (
        <p className="home-read-message" role="status">
          {status}
        </p>
      ) : (
        <div className="home-snapshot-counts" data-size={counts.length}>
          {counts.map(([label, count, destination]) => (
            <a key={label} href={destination} className="v2-row home-snapshot-count">
              <strong>{count}</strong> <span>{label}</span>
            </a>
          ))}
        </div>
      )}
      {note && (
        <p className="home-read-message" role="status">
          {note}
        </p>
      )}
      {children}
    </section>
  );
}
