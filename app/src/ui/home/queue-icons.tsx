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
