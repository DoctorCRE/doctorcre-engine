export function mountLocalTicker(options: {
  tick(): void;
  intervalMs: number;
  maxTicks?: number;
  idleMs?: number;
  document?: Document;
  window?: Window;
}): { dispose(): void };
export function mountVisibilityPoll(options: {
  poll(): void;
  document?: Document;
  window?: Window;
  periodic?: boolean;
  lifecycle?: boolean;
}): { refresh(): Promise<unknown>; poll(): Promise<unknown>; dispose(): void };
