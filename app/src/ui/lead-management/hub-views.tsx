import { z } from "zod";
import { createBoundedRoot } from "../error-boundary.tsx";
import { resolveDealroomBoot } from "../js/boot-mode.ts";
import { CampaignsView } from "./campaigns-view.tsx";
import { createLeadClient, type LeadClient } from "./client.ts";
import { SourcesView } from "./radar-view.tsx";
import { SopsView } from "./sops-view.tsx";
import { TilesView } from "./tiles-view.tsx";

export type NonBoardTab = "categories" | "campaigns" | "sops" | "sources";

function HubView({
  tab,
  client,
  params,
  mode,
}: {
  tab: NonBoardTab;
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
      return <SopsView client={client} visitDay={params.get("walk-ins")} mode={mode} />;
    case "sources":
      return <SourcesView client={client} />;
  }
}

export function mountHubView({
  host,
  tab,
  params,
  mode,
  location,
  client = createLeadClient(),
}: {
  host: HTMLElement;
  tab: NonBoardTab;
  params: URLSearchParams;
  mode: string;
  location: Location;
  client?: LeadClient | undefined;
}) {
  const root = createBoundedRoot(host, "lead-management-hub-views");
  root.render(
    resolveDealroomBoot(location).mode === "live" ? (
      <HubView tab={tab} client={client} params={params} mode={mode} />
    ) : (
      <p>Sign in to the live DoctorCRE app to use Lead Management.</p>
    ),
  );
  return () => root.unmount();
}
