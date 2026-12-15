import type { Browser, LaunchOptions } from "playwright";
export function prove(options: {
  origin: string;
  fixture?: boolean;
  timeoutMs?: number;
  commit?: string;
  cdpUrl?: string;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
}): Promise<{ status: string; exitCode: number }>;
