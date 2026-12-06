import type { TestContext } from "node:test";
import pg from "pg";

// Counts the statements one database login sends while `run` is in flight.
export async function countDriverCalls<T>(
	t: TestContext,
	connectionString: string,
	run: () => Promise<T>,
) {
	const login = new URL(connectionString).username;
	const query = pg.Client.prototype.query;
	let calls = 0;
	const counter = t.mock.method(
		pg.Client.prototype,
		"query",
		function (this: pg.Client, ...args: unknown[]) {
			if (this.user === login) calls += 1;
			return Reflect.apply(query, this, args);
		},
	);
	try {
		const result = await run();
		return { result, calls };
	} finally {
		counter.mock.restore();
	}
}
