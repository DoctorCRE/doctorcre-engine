import type { TestContext } from "node:test";
import type { Page } from "playwright";
import type { DraftText } from "../../shared/doc.ts";

type Card = { title: string; source_version: string; base_version: string };
export function useHomeSectionsArtifact(): void;
export function refreshOnReturn(page: Page): Promise<void>;
export function draftCard(): Card;
export function step(number: number, title: string): Card;
export function dashboard(
  t: TestContext,
  width: number,
  theme: "light" | "dark",
): Promise<{
  page: Page;
  open(path: string): Promise<void>;
  state: {
    items: Card[];
    draft: DraftText & { draft_id: string; version: number };
    draftWrites: (DraftText & { idempotency_key: string; version: number })[];
  };
}>;
