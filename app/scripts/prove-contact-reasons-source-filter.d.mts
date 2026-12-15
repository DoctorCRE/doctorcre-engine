import type { Browser, LaunchOptions, Page } from "playwright";

export function exerciseSourceFilter(page: Page, moduleUrl: string): Promise<string[]>;
export function prove(options: {
  origin: string;
  timeoutMs?: number;
  engine?: { launch(options: LaunchOptions): Promise<Browser> };
  observe?: typeof exerciseSourceFilter;
}): Promise<{ exit_code: number }>;
