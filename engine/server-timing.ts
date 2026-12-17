import { AsyncLocalStorage } from "node:async_hooks";

type ServerTimingStore = {
	startedAt: number;
	dbMs: number | undefined;
	suppressed: boolean;
};

const serverTimingContext = new AsyncLocalStorage<ServerTimingStore>();

const DB_METRIC = /(?:^|,)\s*db(?:\s*;|\s*,|\s*$)/i;
const TOTAL_METRIC = /(?:^|,)\s*total(?:\s*;|\s*,|\s*$)/i;

const roundMs = (ms: number) => Math.round(Math.max(0, ms) * 10) / 10;

export function runWithServerTiming<T>(
	fn: (store: ServerTimingStore) => T,
	now: () => number = () => performance.now(),
): T {
	const store: ServerTimingStore = {
		startedAt: now(),
		dbMs: undefined,
		suppressed: false,
	};
	return serverTimingContext.run(store, () => fn(store));
}

export function getServerTimingStore(): ServerTimingStore | undefined {
	return serverTimingContext.getStore();
}

export function recordDbTiming(ms: number): void {
	const store = serverTimingContext.getStore();
	if (!store) return;
	const duration = Number.isFinite(ms) && ms > 0 ? ms : 0;
	store.dbMs = (store.dbMs ?? 0) + duration;
}

export function suppressServerTiming(): void {
	const store = serverTimingContext.getStore();
	if (store) store.suppressed = true;
}

export function formatServerTiming(
	store: Pick<ServerTimingStore, "startedAt" | "dbMs">,
	now: number = performance.now(),
	existing?: string | null,
): string {
	const trimmed = existing?.trim() ?? "";
	const parts: string[] = trimmed ? [trimmed] : [];
	if (store.dbMs !== undefined && !DB_METRIC.test(trimmed))
		parts.push(`db;dur=${roundMs(store.dbMs)}`);
	if (!TOTAL_METRIC.test(trimmed))
		parts.push(`total;dur=${roundMs(now - store.startedAt)}`);
	return parts.join(", ");
}
