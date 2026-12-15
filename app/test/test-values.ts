export function required<T>(value: T): NonNullable<T> {
  if (value === null || value === undefined) throw new Error("Expected a value in the test fixture");
  return value;
}

export function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function moduleExports<T>(value: unknown, exports: { [K in keyof T]: "function" | "object" }): T {
  function hasExports(candidate: unknown): candidate is T {
    return (
      record(candidate) &&
      Object.entries(exports).every(
        ([name, type]) => Object.hasOwn(candidate, name) && typeof candidate[name] === type && candidate[name] !== null,
      )
    );
  }
  if (!hasExports(value)) throw new Error(`Missing expected exports: ${Object.keys(exports).join(", ")}`);
  return value;
}
