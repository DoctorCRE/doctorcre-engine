export declare const PAGE_SIZE: number;
export type ViewQuery = {
  dataset: "clients" | "vendors";
  scope: string;
  owner: string;
  territory: string;
  q: string;
  sort: string;
  page: number;
  [filter: string]: string | number;
};
export function parseViewState(pathname: string, search: string): { query: ViewQuery } | null;
export function validRecordPayload(
  payload: unknown,
  dataset: "clients" | "vendors",
  id?: string | null,
  options?: { people?: boolean },
): boolean;
export function clientNoteText(value: unknown): string;
export function recordSections(
  dataset: "clients" | "vendors",
  record: Record<string, unknown> | null,
): {
  title: string;
  fields: { key: string; label: string; text: string; known: boolean; resolved: boolean; code: string | null }[];
}[];
