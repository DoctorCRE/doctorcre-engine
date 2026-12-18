export type SessionFetch = (path: string, init?: RequestInit) => Promise<Response>;
export declare function sessionFetch(path: string, init?: RequestInit): Promise<Response>;
export declare function fetchPartnerIdentity(init?: RequestInit, fetchImpl?: SessionFetch): Promise<Response>;
