import { isStorageUnavailable, reportAppFailure } from "./failure-report.ts";

const RECENTS = "doctorcre.quick-switcher.recents.v1";

export function recentIds(): string[] {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(RECENTS) || "[]");
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string").slice(0, 8) : [];
  } catch (error) {
    if (!isStorageUnavailable(error) && !(error instanceof SyntaxError)) {
      reportAppFailure("Could not read Quick Switcher history.", error);
    }
    return [];
  }
}
export function rememberDestination(id: string) {
  try {
    sessionStorage.setItem(
      RECENTS,
      JSON.stringify([id, ...recentIds().filter((previous) => previous !== id)].slice(0, 8)),
    );
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not write Quick Switcher history.", error);
  }
}
export function clearRecents() {
  try {
    sessionStorage.removeItem(RECENTS);
  } catch (error) {
    if (!isStorageUnavailable(error)) reportAppFailure("Could not clear Quick Switcher history.", error);
  }
}
export function rememberAddress(address: string) {
  const url = new URL(address);
  const deal = url.searchParams.get("deal");
  const node = url.searchParams.get("node");
  if (url.pathname === "/deals" && deal) rememberDestination(`deal:${deal}`);
  else if (url.pathname === "/relationships" && node) rememberDestination(node);
  else rememberDestination(`page:${url.pathname}`);
}
