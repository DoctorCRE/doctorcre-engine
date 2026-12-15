export function prove(options: {
  origin: string;
  expectedCommit: string;
  cdpUrl?: string;
  timeoutMs?: number;
}): Promise<{ status: string }>;
