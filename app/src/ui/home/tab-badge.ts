import { useEffect } from "react";
import { reportAppFailure } from "../failure-report.ts";

const HOME_TITLE = "Home · DoctorCRE";

async function runBadge(api: unknown, ...args: number[]) {
  if (typeof api !== "function") return;
  try {
    await api.apply(navigator, args);
  } catch (error) {
    if (
      !(error instanceof DOMException && ["InvalidStateError", "NotAllowedError", "SecurityError"].includes(error.name))
    ) {
      reportAppFailure("Could not update the Home app badge.", error);
    }
  }
}

export function setHomeTabBadge(count: number): void {
  if (count > 0) {
    document.title = `(${count}) ${HOME_TITLE}`;
    void runBadge(navigator.setAppBadge, count);
    return;
  }
  document.title = HOME_TITLE;
  void runBadge(navigator.clearAppBadge);
}

export function useHomeTabBadge(home: boolean, count: number | null): void {
  useEffect(() => {
    if (home && count != null) setHomeTabBadge(count);
  }, [home, count]);
  useEffect(() => {
    if (home) return () => setHomeTabBadge(0);
  }, [home]);
}
