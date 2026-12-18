type DocTicket = object | null | undefined;
type DocContext = {
  begin(method: string, args?: unknown[]): DocTicket;
  finish(ticket: DocTicket, payload: unknown): boolean;
  fail(ticket: DocTicket, error?: unknown): void;
  release(method: string): void;
  clear(): void;
};
export declare const pageDocContext: DocContext | null;
export declare function publishDocRead(method: string, payload: unknown, args?: unknown[]): boolean | undefined;
export declare function selectDocRecord(kind: string | null, id: string | null): void;
export declare function observeDocRead<T>(method: string, args: unknown[], read: () => Promise<T>): Promise<T>;
export declare function setDocFilters(filters: Record<string, unknown>): void;
