import { getSystemErrorMap } from "node:util";

const systemErrorCodes = new Set([...getSystemErrorMap().values()].map(([code]) => code));
const errorNames = new Set([
  "AbortError",
  "AssertionError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TargetClosedError",
  "TimeoutError",
  "TypeError",
]);

export function scriptErrorKind(error: unknown): string {
  if (error instanceof Error) {
    if ("code" in error && typeof error.code === "string" && systemErrorCodes.has(error.code)) return error.code;
    if (errorNames.has(error.name)) return error.name;
  }
  return "Error";
}

export function warnScriptError(operation: string, error: unknown): void {
  console.warn(operation, scriptErrorKind(error));
}

export function warnCleanupError(operation: string, error: unknown): void {
  if (error instanceof Error) {
    if (["AbortError", "TargetClosedError"].includes(error.name)) return;
    if (
      "code" in error &&
      typeof error.code === "string" &&
      ["ENOENT", "ESRCH", "ERR_SERVER_NOT_RUNNING"].includes(error.code)
    )
      return;
    // Some Playwright operations expose these as plain errors with an API prefix.
    if (
      /^(?:[a-zA-Z.]+: )?(?:Target page, context or browser has been closed\b|Route is already handled!$)/.test(
        error.message,
      )
    )
      return;
  }
  warnScriptError(operation, error);
}

type ProofResource = { close(): Promise<unknown> };

export async function closeProofResource(
  operation: string,
  resource: ProofResource | Promise<ProofResource | undefined> | undefined,
): Promise<void> {
  try {
    await (await resource)?.close();
  } catch (error) {
    warnCleanupError(operation, error);
  }
}
