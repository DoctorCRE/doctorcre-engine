import type { Browser, ConnectOverCDPOptions, LaunchOptions } from "playwright";

export function prove(options: {
  origin: string;
  expectedCommit: string;
  cdpUrl?: string;
  timeoutMs?: number;
  fixture?: boolean;
  engine?: {
    launch?(options: LaunchOptions): Promise<
      | Browser
      | {
          newPage(): Promise<{
            route(...args: never[]): Promise<void>;
            goto(...args: never[]): Promise<unknown>;
          }>;
          close(): Promise<void>;
        }
    >;
    connectOverCDP?(
      endpoint: string,
      options: ConnectOverCDPOptions,
    ): Promise<{ contexts(): { newPage(): Promise<unknown> }[]; close(): Promise<void> }>;
  };
}): Promise<{ status: string; observation: { date: string; groups: number; evidence: number } }>;
