import type { SpawnSyncReturns } from "node:child_process";

export interface ProviderRelease {
  (args: string[], options: { capture: true; allowFailure: true }): SpawnSyncReturns<string>;
  (args: string[], options: { capture: true; allowFailure?: false }): string;
}

export function providerRelease(): ProviderRelease;
