import type { TestContext } from "node:test";
import type { Page } from "playwright";
import type { DraftText } from "../../shared/doc.ts";

type Card = {
  item_id: string;
  title: string;
  source_version: string;
  base_version: string;
  snoozed_until: string | null;
  open_url: string | null;
};
export declare const outDir: string;
export declare const mailCard: Card;
export function id(number: number): string;
export function useHomeSectionsArtifact(): void;
export function refreshOnReturn(page: Page): Promise<void>;
export function draftCard(): Card;
export function step<Fields extends Record<string, unknown> = Record<never, never>>(
  number: number,
  title: string,
  fields?: Fields,
): Omit<Card, keyof Fields> & Fields;
export function dashboardOf(items: Card[]): Record<string, unknown>;
export function dashboard(
  t: TestContext,
  width: number,
  theme: "light" | "dark",
  timezone?: string,
): Promise<{
  page: Page;
  open(path: string): Promise<void>;
  state: {
    items: Card[];
    proposals?: Record<string, Record<string, unknown>>;
    draft: DraftText & { draft_id: string; version: number };
    draftWrites: (DraftText & { idempotency_key: string; version: number })[];
  };
}>;
