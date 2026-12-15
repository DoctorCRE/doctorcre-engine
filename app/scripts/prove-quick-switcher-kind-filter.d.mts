import type { Browser, LaunchOptions } from "playwright";

export function prove(options: {
  origin: URL;
  timeout?: number;
  engine?: {
    launch(options: LaunchOptions): Promise<
      | Browser
      | {
          close(): Promise<void>;
          newContext(): Promise<{
            setDefaultTimeout(timeout: number): void;
            route(...args: never[]): Promise<void>;
            newPage(): Promise<{
              goto(...args: never[]): Promise<unknown>;
              evaluate(...args: never[]): Promise<unknown>;
            }>;
          }>;
        }
    >;
  };
}): Promise<{ code: number; receipt: { deployed_module: unknown } }>;
