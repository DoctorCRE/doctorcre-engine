import { createRoot } from "react-dom/client";
import { z } from "zod";
import { markPageEntryLoaded, resolveDealroomBoot } from "../../../js/boot-mode.js";
import { CampaignsView } from "./campaigns-view.tsx";
import { createLeadClient, type LeadClient } from "./client.ts";
import { SourcesView } from "./radar-view.tsx";
import { SopsView } from "./sops-view.tsx";
import { TilesView } from "./tiles-view.tsx";

const tabs = {
  categories: "Categories",
  board: "Board",
  campaigns: "Campaigns",
  sops: "SOPs",
  sources: "Sources",
};
const tabSchema = z.enum(["categories", "board", "campaigns", "sops", "sources"]);
type Tab = z.infer<typeof tabSchema>;

function HubView({
  tab,
  client,
  params,
  mode,
}: {
  tab: Exclude<Tab, "board">;
  client: LeadClient;
  params: URLSearchParams;
  mode: string;
}) {
  switch (tab) {
    case "categories":
      return <TilesView client={client} mode={mode} />;
    case "campaigns": {
      const candidate = z.uuid().safeParse(params.get("candidate"));
      const party = z.uuid().safeParse(params.get("party"));
      const recipient = candidate.success
        ? { kind: "candidate" as const, id: candidate.data }
        : party.success
          ? { kind: "party" as const, id: party.data }
          : null;
      return <CampaignsView client={client} recipient={recipient} mode={mode} />;
    }
    case "sops":
      return <SopsView client={client} />;
    case "sources":
      return <SourcesView client={client} />;
  }
}

export function mountLeadHub({
  host,
  tabsHost,
  location,
  client = createLeadClient(),
}: {
  host: HTMLElement;
  tabsHost: HTMLElement;
  location: Location;
  client?: LeadClient;
}) {
  const params = new URLSearchParams(location.search);
  const result = tabSchema.safeParse(params.get("tab"));
  const tab = result.success ? result.data : "board";
  const mode = params.get("mode") ?? "";

  const nav = createRoot(tabsHost);
  nav.render(
    <div className="v2-segmented lead-management-tabs">
      {Object.entries(tabs).map(([key, label]) => {
        const query = new URLSearchParams({ tab: key });
        for (const name of ["mode", "actor"]) {
          const value = params.get(name);
          if (value !== null) query.set(name, value);
        }
        return (
          <a
            key={key}
            className={key === tab ? "v2-segment is-selected" : "v2-segment"}
            href={`/leads?${query}`}
            aria-current={key === tab ? "page" : undefined}
          >
            {label}
          </a>
        );
      })}
    </div>,
  );
  if (tab === "board") return () => nav.unmount();

  const doc = host.ownerDocument;
  // Shell slots can already have moved. Remove Board nodes before its entry looks for leadBoard.
  for (const node of doc.querySelectorAll("[data-leads-board]")) node.remove();
  doc.body.classList.remove("leads-body");
  const skip = doc.querySelector<HTMLAnchorElement>("a.skip");
  if (skip) {
    skip.href = "#leadManagement";
    skip.textContent = "Skip to lead management";
  }
  host.hidden = false;
  const root = createRoot(host);
  root.render(
    resolveDealroomBoot(location).mode === "live" ? (
      <HubView tab={tab} client={client} params={params} mode={mode} />
    ) : (
      <p>Sign in to the live DoctorCRE app to use Lead Management.</p>
    ),
  );
  return () => {
    root.unmount();
    nav.unmount();
  };
}

const host = typeof document === "undefined" ? null : document.getElementById("leadManagement");
const tabsHost = typeof document === "undefined" ? null : document.getElementById("leadManagementTabs");
if (host && tabsHost) {
  markPageEntryLoaded();
  mountLeadHub({ host, tabsHost, location });
}
