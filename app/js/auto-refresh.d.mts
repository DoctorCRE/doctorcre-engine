export declare function readWithDeadline<T>(
  read: (signal: AbortSignal) => Promise<T>,
  options?: {
    timeoutMs?: number | undefined;
    signal?: AbortSignal | undefined;
    clock?: Pick<WindowOrWorkerGlobalScope, "setTimeout" | "clearTimeout">;
  },
): Promise<T>;
export declare function mountAutoRefresh(options: {
  document: Document;
  window: Window;
  refresh(options: { signal: AbortSignal }): Promise<unknown> | undefined;
  onResume?: () => void;
  onWake?: () => void;
  onError?: (error: unknown) => void;
  intervalMs?: number;
  shouldRefresh?: () => boolean;
}): { refresh(): Promise<unknown>; revalidate(): Promise<unknown>; poll(): Promise<unknown>; dispose(): void };
export declare function updatedLabel(value: Date | string | number | null | undefined, timeZone?: string): string;
