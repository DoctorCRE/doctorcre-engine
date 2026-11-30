import pg from "pg";

type PoolKind = "default" | "text";
type PoolEntry = { pool: pg.Pool; database: string };

export type QueryPool = {
	options: pg.Pool["options"];
	connect(): Promise<pg.PoolClient>;
	end(): Promise<void>;
	query<R extends pg.QueryResultRow = pg.QueryResultRow>(
		text: string,
		values?: unknown[],
	): Promise<pg.QueryResult<R>>;
};

const pools = new Map<string, PoolEntry>();

export function useTestPool() {
	return (
		typeof process !== "undefined" && process.env?.TEST_CONNECTION_POOL === "1"
	);
}

function databaseName(connectionString: string) {
	try {
		return new URL(connectionString).pathname.replace(/^\//, "");
	} catch {
		return "";
	}
}

function sharedPool(
	kind: PoolKind,
	connectionString: string,
	types?: pg.CustomTypesConfig,
) {
	const key = `${kind}\0${connectionString}`;
	const existing = pools.get(key);
	if (existing) return existing.pool;
	const pool = new pg.Pool({
		connectionString,
		max: 8,
		idleTimeoutMillis: 2_000,
		allowExitOnIdle: true,
		...(types && { types }),
	});
	// A dropped pooled connection must not crash the process; the caller handles errors.
	pool.on("error", () => {});
	pool.on("connect", (client) => client.on("error", () => {}));
	pools.set(key, { pool, database: databaseName(connectionString) });
	return pool;
}

export function borrowTestPool(
	kind: PoolKind,
	connectionString: string,
	types?: pg.CustomTypesConfig,
): QueryPool {
	const shared = sharedPool(kind, connectionString, types);
	const pending = new Set<Promise<void>>();
	const connect = async (): Promise<pg.PoolClient> => {
		const client = await shared.connect();
		const release = client.release.bind(client);
		let released = false;
		client.release = (err?: Error | boolean) => {
			if (released) return;
			released = true;
			if (err) {
				release(err);
				return;
			}
			// Reset session locks and settings while keeping PostgreSQL's relcache warm.
			const reset = client
				.query("DISCARD ALL")
				.then(
					() => release(),
					() => release(true),
				)
				.finally(() => {
					pending.delete(reset);
				});
			pending.add(reset);
		};
		return client;
	};
	return {
		options: shared.options,
		connect,
		async query<R extends pg.QueryResultRow = pg.QueryResultRow>(
			text: string,
			values?: unknown[],
		) {
			const client = await connect();
			let failed = false;
			try {
				return await client.query<R>(text, values);
			} catch (error) {
				failed = true;
				throw error;
			} finally {
				client.release(failed || undefined);
			}
		},
		async end() {
			await Promise.allSettled([...pending]);
		},
	};
}

export async function withTestClient<T>(
	connectionString: string,
	run: (db: pg.Client) => Promise<T>,
): Promise<T> {
	const shared = sharedPool("default", connectionString);
	const client = await shared.connect();
	let failed = false;
	try {
		return await run(client);
	} catch (error) {
		failed = true;
		throw error;
	} finally {
		if (failed) client.release(true);
		else {
			try {
				await client.query("DISCARD ALL");
				client.release();
			} catch {
				client.release(true);
			}
		}
	}
}

export async function closeTestPools(database?: string) {
	const closing: Promise<void>[] = [];
	for (const [key, entry] of pools) {
		if (database && entry.database !== database) continue;
		pools.delete(key);
		closing.push(entry.pool.end());
	}
	await Promise.allSettled(closing);
}
