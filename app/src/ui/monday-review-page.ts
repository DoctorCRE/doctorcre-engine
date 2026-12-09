import { markPageEntryLoaded, resolveDealroomBoot } from "../../js/boot-mode.js";
import { businessDay } from "../../js/business-date.js";
import { dealsPageOrigin, returnToDealsPage } from "../../js/routes.js";

async function boot(host: HTMLElement) {
  if (resolveDealroomBoot(location).mode !== "live") {
    host.innerHTML = `<header>
      <a href="/deals">← Back to deals</a>
      <h1 id="mondayReviewTitle">Monday review</h1>
      <p role="status">Sign in to the live DoctorCRE app to use Monday review.</p>
    </header>`;
  } else {
    const params = new URLSearchParams(location.search);
    const client = import("../../js/live-client.js");
    if (params.get("view") === "dropped-prospect") {
      const [{ mountDroppedProspect }, { authorLabel, fetchRead }] = await Promise.all([
        import("./deal-prospects"),
        client,
      ]);
      const origin = dealsPageOrigin("review");
      document.title = "Prospect · DoctorCRE";
      mountDroppedProspect(host, {
        id: params.get("prospect"),
        request: fetchRead,
        authorLabel,
        returnTo: origin?.href ?? "/deals?view=review&mode=live",
        ...(origin && { back: () => returnToDealsPage(origin) }),
      });
    } else {
      const [{ mountMondayReview }, { createWeeklyReviewClient }] = await Promise.all([
        import("./monday-review"),
        client,
      ]);
      const day = new Date(`${businessDay()}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
      mountMondayReview(host, createWeeklyReviewClient(day.toISOString().slice(0, 10)));
    }
  }
  document.documentElement.removeAttribute("data-first-paint");
}

const host = document.getElementById("mondayReview");
markPageEntryLoaded();
if (host) {
  void boot(host).catch((error: unknown) => {
    document.dispatchEvent(new Event("doctorcre:page-startup-failed"));
    reportError(error);
  });
}
