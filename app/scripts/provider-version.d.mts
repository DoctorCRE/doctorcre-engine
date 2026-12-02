import type { ProviderRelease } from "./provider-release.mjs";

export function uploadedVersionId(output: string): string;
export function promoteVersion(
  provider: ProviderRelease,
  args: string[],
  options?: { wait?: (milliseconds: number) => Promise<unknown> },
): Promise<void>;
