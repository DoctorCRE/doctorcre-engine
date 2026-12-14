import type { ReactNode, Ref } from "react";

/** The 16px arrow-up-right from the shared icon set, for headings that open another screen. */
export function OpenArrow({ className }: { className?: string } = {}) {
  return (
    <svg
      className={className ? `v2-icon ${className}` : "v2-icon"}
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M7 7h10v10" />
      <path d="M7 17 17 7" />
    </svg>
  );
}

export function DisclosureChevron({ className }: { className?: string }) {
  return (
    <svg
      className={className ? `v2-icon ${className}` : "v2-icon"}
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.25"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

export type SnapshotCount = readonly [label: string, count: number, href: string];

export function BoardSnapshot({
  title,
  href,
  status,
  note,
  counts,
  total,
  sectionRef,
  headingRef,
  children,
}: {
  title: string;
  href: string;
  status: string | null;
  note?: string | null;
  counts: readonly SnapshotCount[];
  total?: number | undefined;
  sectionRef?: Ref<HTMLElement>;
  headingRef?: Ref<HTMLHeadingElement>;
  children?: ReactNode;
}) {
  return (
    <section className="home-snapshot" ref={sectionRef} aria-label={title}>
      <h2 tabIndex={-1} ref={headingRef}>
        <a className="v2-btn v2-btn--quiet" href={href}>
          <span className="home-snapshot-heading">
            {title}
            {total !== undefined && <span className="v2-count">{total}</span>}
          </span>
          <OpenArrow />
        </a>
      </h2>
      {status ? (
        <p className="home-read-message" role="status">
          {status}
        </p>
      ) : (
        <div className="home-snapshot-counts">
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
