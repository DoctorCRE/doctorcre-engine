import { mountIdealClientProfile } from "../ideal-client-profile.tsx";
import { resolveDealroomBoot } from "./boot-mode.ts";
import { mountCharts } from "./charts.ts";
import { CHARTS_STATE_COPY } from "./charts-model.ts";
import { createLeadBoardClient } from "./leads-client.ts";
import { createLiveClient } from "./live-client.ts";

async function boot(): Promise<void> {
  const resolved = resolveDealroomBoot(globalThis.location);
  const client =
    resolved.mode === "live"
      ? createLiveClient()
      : await (await import("./fixture-client.ts")).createFixtureClient(resolved.options);
  mountCharts({ client });
  const host = document.getElementById("historicalClientFit");
  if (host) {
    mountIdealClientProfile(
      host,
      resolved.mode === "live"
        ? createLeadBoardClient()
        : {
            getIdealClientProfile: async () => ({
              schema_version: "ideal-client-profile.v1",
              coverage: "recorded_closed_won_only",
              profiles: [],
            }),
          },
    );
  }
}

boot().catch(() => {
  const state = document.getElementById("chartsState");
  if (!state) return;
  state.hidden = false;
  state.textContent = CHARTS_STATE_COPY.unavailable.title;
});
