import { resolveDealroomBoot } from "../../js/boot-mode.js";
import { createLiveClient } from "../../js/live-client.js";

// The Deals page loads this before pipeline.js, so the board read runs while that larger script downloads; pipeline.js takes over this client and its read.
function startBoardRead() {
  const client = createLiveClient();
  const board = client.getBoard({ workspace: "team" });
  // pipeline.js reports a failed read once it takes it over.
  board.catch(() => {});
  return { client, board };
}

export const boardPreload = resolveDealroomBoot(globalThis.location).mode === "live" ? startBoardRead() : null;
