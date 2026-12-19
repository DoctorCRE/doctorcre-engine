import { resolveDealroomBoot } from "./boot-mode.ts";
import { createLiveClient } from "./live-client.ts";
import { mountSearch } from "./search.ts";
import { mountPrefs } from "./shell.ts";

async function boot(): Promise<void> {
  mountPrefs();

  const resolved = resolveDealroomBoot(globalThis.location);
  const client =
    resolved.mode === "live"
      ? createLiveClient()
      : await (await import("./fixture-client.ts")).createFixtureClient(resolved.options);
  mountSearch({ client });
}

void boot();
