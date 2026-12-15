import type { Browser, LaunchOptions } from "playwright";
export function prove(options: {
  origin: string;
  timeoutMs?: number;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
}): Promise<{ ok: boolean }>;
