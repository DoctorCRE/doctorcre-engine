import type { Browser, ConnectOverCDPOptions, LaunchOptions, Page } from "playwright";
export function prove(options: {
  origin: string;
  expectedCommit: string;
  cdpUrl?: string | undefined;
  timeoutMs?: number;
  contains?: (commit: string, observed: string, options: { signal: AbortSignal }) => Promise<void>;
  readRelease?: () => Promise<{ source_commit: string }>;
  engine?: {
    launch(options: LaunchOptions): Promise<{ newPage?(): Promise<unknown>; close(): Promise<void> }>;
    connectOverCDP?(endpoint: string, options: ConnectOverCDPOptions): Promise<Browser>;
  };
  observe?: (page: Page, origin: string) => Promise<unknown>;
}): Promise<{ status: string; exitCode: number; error?: string }>;
