import type { ConnectOverCDPOptions, Page } from "playwright";

type ProofPage = {
  setDefaultTimeout(timeout: number): void;
  route(...args: never[]): Promise<void>;
  goto(...args: never[]): Promise<unknown>;
  evaluate(...args: never[]): Promise<unknown>;
  close(): Promise<unknown>;
};

export function prove(options: {
  origin: string;
  expectedCommit: string;
  cdpUrl?: string;
  timeoutMs?: number;
  ancestryCwd?: string;
  engine?: {
    connectOverCDP(
      endpoint: string,
      options: ConnectOverCDPOptions,
    ): Promise<{
      contexts(): { newPage(): Promise<Page | ProofPage> }[];
      close(): Promise<unknown>;
    }>;
  };
}): Promise<{ status: string }>;
