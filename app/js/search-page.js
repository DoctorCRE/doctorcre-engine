import { createLiveClient } from "./ui-live-client.generated.js";
import { resolveDealroomBoot } from "./ui-boot-mode.generated.js";
import { mountPrefs } from "./ui-shell.generated.js";
import { mountSearch } from "./search.js";

async function boot() {
  mountPrefs();

  const resolved = resolveDealroomBoot(globalThis.location);
  const client = resolved.mode === "live" ? createLiveClient() : await (await import("./fixture-client.js")).createFixtureClient(resolved.options);
  mountSearch({ client });
}

boot();
