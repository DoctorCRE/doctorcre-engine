export type ResumeDocument = {
  visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
};

export type ReadOnResumeOptions = {
  document: ResumeDocument;
  refresh: () => unknown;
};

function errorName(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "name" in error && typeof error.name === "string") {
    return error.name;
  }
  return undefined;
}

// A second return to view during a read queues one more read.
export function mountReadOnResume({ document, refresh }: ReadOnResumeOptions): { dispose(): void } {
  let hidden = document.visibilityState === "hidden";
  let reading = false;
  let queued = false;

  const read = () => {
    if (reading) {
      queued = true;
      return;
    }
    reading = true;
    Promise.resolve()
      .then(refresh)
      .catch((error: unknown) => {
        const name = errorName(error);
        if (name !== "AbortError") console.warn("Refresh on return failed", { name });
      })
      .finally(() => {
        reading = false;
        if (queued && document.visibilityState === "visible") {
          queued = false;
          read();
        } else {
          queued = false;
        }
      });
  };

  const visibility = () => {
    if (document.visibilityState === "hidden") {
      hidden = true;
    } else if (hidden) {
      hidden = false;
      read();
    }
  };

  // eslint-disable-next-line no-restricted-syntax -- Refresh once after a hidden-to-visible transition and cap queued reads at one.
  document.addEventListener("visibilitychange", visibility);
  return {
    dispose() {
      document.removeEventListener?.("visibilitychange", visibility);
    },
  };
}
