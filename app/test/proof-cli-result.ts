import { record } from "./test-values.ts";

export function commandError(error: unknown): { code: unknown; stdout: string; stderr: string } {
  if (!record(error) || typeof error.stdout !== "string" || typeof error.stderr !== "string") throw error;
  return { code: error.code, stdout: error.stdout, stderr: error.stderr };
}

export function errorCode(error: unknown): unknown {
  return record(error) ? error.code : undefined;
}
