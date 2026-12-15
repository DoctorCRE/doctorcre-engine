import type { Browser, LaunchOptions } from "playwright";
export function prove(options: {
  origin?: string;
  fixture?: boolean;
  timeoutMs?: number;
  recordingUrl?: URL | string;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
}): Promise<{ ok: true; mode: "local-fixture"; assertions: number; natural: false }>;
