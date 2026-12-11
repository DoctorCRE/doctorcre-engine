import { createRoot } from "react-dom/client";
import { z } from "zod";
import { markPageEntryLoaded, resolveDealroomBoot } from "../../../js/boot-mode.js";
import { createLeadClient, type LeadClient } from "./client.ts";
import { LeadProfileScreen } from "./profile-view.tsx";

export function mountLeadProfile(host: HTMLElement, location: Location, client: LeadClient = createLeadClient()) {
  const params = new URLSearchParams(location.search);
  const mode = params.get("mode") ?? "";
  const backQuery = new URLSearchParams({ tab: "categories" });
  if (mode) backQuery.set("mode", mode);
  const id = z.uuid().safeParse(location.pathname.split("/")[2]);
  const live = resolveDealroomBoot(location).mode === "live";
  const root = createRoot(host);
  root.render(
    <>
      <a className="v2-btn v2-btn--quiet" href={`/leads?${backQuery}`}>
        Back to Categories
      </a>
      {!id.success && <p role="alert">Lead profile not found.</p>}
      {id.success &&
        (live ? (
          <LeadProfileScreen client={client} id={id.data} mode={mode} />
        ) : (
          <p>Sign in to the live DoctorCRE app to view the lead profile.</p>
        ))}
    </>,
  );
  return root;
}

const host = typeof document === "undefined" ? null : document.getElementById("leadProfile");
if (host) {
  markPageEntryLoaded();
  mountLeadProfile(host, location);
  document.documentElement.removeAttribute("data-first-paint");
}
