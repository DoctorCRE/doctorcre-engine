import type { Browser, LaunchOptions } from "playwright";
export function prove(options: {
  origin: string;
  fixture?: boolean;
  timeoutMs?: number;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
}): Promise<{ status: string; exitCode: number }>;
