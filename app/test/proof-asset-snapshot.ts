import { appAssetSnapshot } from "../scripts/fixture-app-assets.ts";

export async function proofAssetSnapshot() {
  const snapshot = await appAssetSnapshot();
  return new Map([...snapshot].filter(([key]) => key.startsWith("/js/")));
}
