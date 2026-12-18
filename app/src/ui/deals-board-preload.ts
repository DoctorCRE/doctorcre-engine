import { resolveDealroomBoot } from "../../js/boot-mode.js";
import { createLiveClient } from "../../js/live-client.js";

// The Deals page loads this before pipeline.js, so the board read runs while that larger script downloads; pipeline.js takes over this client and its read.
// Direct Deal links skip preloading the board so get-deal-room runs uncontended first.
function startBoardRead() {
  const client = createLiveClient();
  if (new URLSearchParams(globalThis.location?.search).get("deal")) {
    return { client, board: () => null };
  }
  // The read can fail before pipeline.js arrives, so its outcome waits here until pipeline.js takes it.
  const outcome = client.getBoard({ workspace: "team" }).then(
    (board) => ({ ok: true as const, board }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  async function board() {
    const read = await outcome;
    if (read.ok) return read.board;
    throw read.error;
  }
  return { client, board };
}

export const boardPreload = resolveDealroomBoot(globalThis.location).mode === "live" ? startBoardRead() : null;
