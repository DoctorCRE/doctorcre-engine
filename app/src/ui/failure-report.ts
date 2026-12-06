const errorNames = new Set([
  "Error",
  "AbortError",
  "DataCloneError",
  "InvalidCharacterError",
  "InvalidStateError",
  "NetworkError",
  "NotAllowedError",
  "QuotaExceededError",
  "RangeError",
  "ReferenceError",
  "SecurityError",
  "SyntaxError",
  "TimeoutError",
  "TypeError",
  "URIError",
]);

function errorName(error: unknown) {
  return error !== null && typeof error === "object" && "name" in error ? error.name : undefined;
}

export function isStorageUnavailable(error: unknown) {
  const name = errorName(error);
  return name === "SecurityError" || name === "QuotaExceededError";
}

export function reportAppFailure(operation: string, error: unknown) {
  const name = errorName(error);
  if (name === "AbortError") return;
  const status = error !== null && typeof error === "object" && "status" in error ? error.status : undefined;
  if (status === 401 || status === 403) return;
  if (typeof status === "number" && Number.isInteger(status) && status >= 100 && status <= 599) {
    console.warn(operation, { status });
  } else {
    console.warn(operation, { name: typeof name === "string" && errorNames.has(name) ? name : "Error" });
  }
}

export async function readAppResponseJson(response: Response, operation: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (response.status !== 401 && response.status !== 403 && (response.ok || !(error instanceof SyntaxError))) {
      reportAppFailure(operation, error);
    }
    return null;
  }
}
