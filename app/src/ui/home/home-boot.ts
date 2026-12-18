// The Worker closes Home's page with its first Engine reads, keyed by the path each Home read asks for.
const BOOT_ID = "doctorcre-home-boot";
// Past the page's first moments a read must be current, so unclaimed answers are dropped.
export const HOME_BOOT_MS = 30_000;

export type HomeBootRead = (path: string) => Response | null;

function bootReads(text: string | null | undefined) {
  try {
    const reads: unknown = JSON.parse(text ?? "null");
    return reads && typeof reads === "object" && !Array.isArray(reads) ? new Map(Object.entries(reads)) : new Map();
  } catch {
    return new Map<string, unknown>();
  }
}

/** Reads the page's boot answers once and hands each one out at most once. */
export function takeHomeBoot(document: Document, now = () => performance.now()): HomeBootRead {
  const element = document.getElementById(BOOT_ID);
  element?.remove();
  const reads = bootReads(element?.textContent);
  return (path) => {
    if (now() >= HOME_BOOT_MS) reads.clear();
    if (!reads.has(path)) return null;
    const body = reads.get(path);
    reads.delete(path);
    return Response.json(body);
  };
}
