import type { LaunchOptions } from "playwright";

export function prove(options: {
  origin: string;
  fixture?: boolean;
  timeoutMs?: number;
  engine?: {
    launch(options: LaunchOptions): Promise<{
      newPage(): Promise<{
        route(...args: never[]): Promise<void>;
        goto(...args: never[]): Promise<unknown>;
        evaluate(...args: never[]): Promise<unknown>;
      }>;
      close(): Promise<void>;
    }>;
  };
}): Promise<{ status: string }>;
