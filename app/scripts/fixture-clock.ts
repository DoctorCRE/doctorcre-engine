/** Fixture day every regression sees, so dates on screen never depend on when a run happens. */
export const FIXTURE_NOW = "2026-12-03T17:00:00.000Z";

/**
 * Starts `Date` at `anchor` and lets it advance in real time, so timers and durations still work.
 * Serialized into each page, so it closes over nothing.
 */
export function freezeClock(anchor: string) {
  const RealDate = Date;
  const offset = RealDate.parse(anchor) - RealDate.now();
  const now = () => RealDate.now() + offset;
  globalThis.Date = new Proxy(RealDate, {
    construct: (target, args, newTarget) => Reflect.construct(target, args.length ? args : [now()], newTarget),
    apply: () => new RealDate(now()).toString(),
    get: (target, key) => (key === "now" ? now : Reflect.get(target, key)),
  });
}
