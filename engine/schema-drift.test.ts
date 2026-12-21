import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import net from "node:net";
import { test } from "node:test";
import { promisify } from "node:util";
import { copyTest, readSchema } from "./test-copy.ts";

const run = promisify(execFile);

async function drift(target: string) {
	try {
		const { stdout, stderr } = await run(
			process.execPath,
			["scripts/schema-drift.ts", "--next"],
			{ env: { ...process.env, SCHEMA_DATABASE_URL: target } },
		);
		return { code: 0, stdout, stderr };
	} catch (error) {
		if (
			!(
				error instanceof Error &&
				"stdout" in error &&
				"stderr" in error &&
				"code" in error
			)
		)
			throw error;
		return {
			code: error.code,
			stdout: String(error.stdout),
			stderr: String(error.stderr),
		};
	}
}

function pgErrorResponse(code: string, message: string) {
	const body = Buffer.from(`SERROR\0VERROR\0C${code}\0M${message}\0\0`, "utf8");
	const header = Buffer.alloc(5);
	header[0] = 0x45;
	header.writeInt32BE(body.length + 4, 1);
	return Buffer.concat([header, body]);
}

function startupParams(packet: Buffer): Record<string, string> {
	const length = packet.readInt32BE(0);
	const parts = packet.subarray(8, length).toString("utf8").split("\0");
	const params: Record<string, string> = {};
	for (let i = 0; i + 1 < parts.length; i += 2) {
		const key = parts[i];
		if (!key) break;
		params[key] = parts[i + 1] ?? "";
	}
	return params;
}

async function withTcpServer(
	onClient: (client: net.Socket) => void,
	use: (port: number) => Promise<void>,
) {
	const sockets = new Set<net.Socket>();
	const server = net.createServer((client) => {
		sockets.add(client);
		client.on("close", () => sockets.delete(client));
		onClient(client);
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => resolve());
	});
	const address = server.address();
	assert.ok(address && typeof address === "object");
	try {
		await use(address.port);
	} finally {
		for (const socket of sockets) socket.destroy();
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}

async function onCopy(use: (target: ReturnType<typeof copyTest>) => unknown) {
	const target = copyTest();
	await target.setup();
	try {
		await use(target);
	} finally {
		await target.cleanup();
	}
}

test("a database built from next.sql matches a fresh next.sql catalog", () =>
	onCopy(async ({ connectionString }) => {
		assert.deepEqual(await drift(connectionString), {
			code: 0,
			stdout: "",
			stderr: "",
		});
	}));

test("a dropped table, a changed column or policy and an extra table are each reported", () =>
	onCopy(async ({ db, connectionString }) => {
		await db.query(`
			drop table deal_watch_delivery;
			alter table doc_link_provider alter column unavailable_reason set not null;
			drop policy doc_grant_owner on doc_grant;
			create table example_extra (id integer)`);
		assert.deepEqual(await drift(connectionString), {
			code: 1,
			stdout: [
				"Missing: next.deal_watch_delivery",
				"Changed: next.doc_grant",
				"Changed: next.doc_link_provider",
				"Additional: next.example_extra",
				"",
			].join("\n"),
			stderr: "",
		});
	}));

test("pooled connections that reject startup options still compare cleanly", () =>
	onCopy(async ({ connectionString }) => {
		const upstream = new URL(connectionString);
		const upstreamPort = Number(upstream.port || "5432");
		const wireQueries: string[] = [];
		await withTcpServer(
			(client) => {
				let buffer = Buffer.alloc(0);
				const onData = (chunk: Buffer) => {
					buffer = Buffer.concat([buffer, chunk]);
					if (buffer.length < 8) return;
					const length = buffer.readInt32BE(0);
					if (buffer.length < length) return;
					if (buffer.readInt32BE(4) === 80877103) {
						buffer = buffer.subarray(length);
						client.write("N");
						return;
					}
					client.off("data", onData);
					if ("options" in startupParams(buffer)) {
						client.end(
							pgErrorResponse(
								"08P01",
								"unsupported startup parameter in options: statement_timeout",
							),
						);
						return;
					}
					const backend = net.connect(upstreamPort, upstream.hostname);
					backend.on("error", () => client.destroy());
					client.on("error", () => backend.destroy());
					backend.write(buffer);
					client.on("data", (data) => {
						wireQueries.push(data.toString("latin1"));
					});
					client.pipe(backend);
					backend.pipe(client);
				};
				client.on("data", onData);
			},
			async (port) => {
				const pooledUrl = new URL(connectionString);
				pooledUrl.port = String(port);
				assert.deepEqual(await drift(pooledUrl.href), {
					code: 0,
					stdout: "",
					stderr: "",
				});
				const transcript = wireQueries.join("");
				assert.match(
					transcript,
					/BEGIN READ ONLY[\s\S]*SET LOCAL statement_timeout = '15000'/,
				);
			},
		);
	}));

test("exit 2 logs error class and SQLSTATE without leaking error text or credentials", async () => {
	await withTcpServer(
		(client) => {
			client.once("data", () => {
				client.end(
					pgErrorResponse(
						"08P01",
						"sensitive-detail postgres://leaked:pw@example.invalid/prod",
					),
				);
			});
		},
		async (port) => {
			const result = await drift(
				`postgres://example_user:top-secret-password@127.0.0.1:${port}/example_db`,
			);
			assert.equal(result.code, 2);
			assert.equal(result.stdout, "");
			assert.match(
				result.stderr,
				/^Catalog comparison failed \(DatabaseError, SQLSTATE 08P01\)\n$/,
			);
			for (const leaked of [
				"top-secret-password",
				"sensitive-detail",
				"leaked",
				"example.invalid",
				"127.0.0.1",
				"example_db",
			]) {
				assert.ok(!result.stderr.includes(leaked), `leaked ${leaked}`);
			}
		},
	);
});

test("reconcile-prod-drift eliminates all three drifted definitions and is idempotent", () =>
	onCopy(async ({ db, connectionString }) => {
		const reconcile = await readSchema("reconcile-prod-drift.sql");
		await db.query(`
			create or replace function current_and_future_observation_markets(wanted_item uuid default null) returns setof uuid
			language sql stable set search_path = pg_catalog, next, pg_temp
			begin atomic
				select null::uuid where false;
			end;
			drop policy snapshot_pin_prepare on playbook_snapshot_revision;
			create policy snapshot_pin_prepare on playbook_snapshot_revision for insert to engine with check (false);
			create or replace function workflow_steps_for_deal(wanted_deal uuid)
			returns table (workflow_id uuid, version integer, selector text, template_state text,
				phase text, "position" integer, todo_key text, label text)
			language sql stable security definer set search_path = pg_catalog, next, pg_temp
			begin atomic
				with subject as (
					select d.id, w.id as workflow_id, w.selector, client.party_id as client_id,
						pt.slug as practice_type, role.practice_stage
					from deal d
					cross join lateral workflow_for_deal(d.id) w
					left join deal_party client on client.deal_id = d.id and client.role = 'client'
					left join party_role role on role.party_id = client.party_id and role.role = 'client'
					left join client_vertical cv on cv.party_id = client.party_id
					left join practice_type pt on pt.label = cv.vertical
					where d.id = wanted_deal
				)
				select s.workflow_id, r.version, s.selector,
					case when s.selector = 'fallback' then 'deal_type_unknown' else 'current' end,
					p.phase, p.position, p.todo_key, p.label
				from subject s
				cross join lateral current_knowledge_revision(s.workflow_id) r
				join playbook_step p on (p.workflow_id, p.version) = (s.workflow_id, r.version)
				where p.track in ('main', 'alongside') and (p.common or exists (select from knowledge_scope scope
					where (scope.item_id, scope.version, scope.todo_key) = (p.workflow_id, p.version, p.todo_key)
						and (scope.client_party_id is null or scope.client_party_id = s.client_id)
						and (scope.deal_id is null or scope.deal_id = s.id)
						and (scope.practice_type is null or scope.practice_type = s.practice_type)
						and (scope.practice_stage is null or scope.practice_stage = s.practice_stage)))
				order by array_position(array['pending', 'research', 'site_selection', 'negotiation', 'legal',
					'due_diligence', 'closing', 'closed'], p.phase), p.position;
			end;
		`);
		assert.deepEqual(await drift(connectionString), {
			code: 1,
			stdout: [
				"Changed: next.current_and_future_observation_markets(uuid)",
				"Changed: next.playbook_snapshot_revision",
				"Changed: next.workflow_steps_for_deal(uuid)",
				"",
			].join("\n"),
			stderr: "",
		});

		await db.query(reconcile);
		assert.deepEqual(await drift(connectionString), {
			code: 0,
			stdout: "",
			stderr: "",
		});

		await db.query(reconcile);
		assert.deepEqual(await drift(connectionString), {
			code: 0,
			stdout: "",
			stderr: "",
		});

		const { rows } = await db.query(
			`select
				has_function_privilege('public', 'next.current_and_future_observation_markets(uuid)', 'execute') as obs_public,
				has_function_privilege('public', 'next.workflow_steps_for_deal(uuid)', 'execute') as steps_public,
				has_function_privilege('engine', 'next.workflow_steps_for_deal(uuid)', 'execute') as steps_engine,
				has_function_privilege('engine_reader', 'next.workflow_steps_for_deal(uuid)', 'execute') as steps_reader`,
		);
		assert.deepEqual(rows, [
			{
				obs_public: false,
				steps_public: false,
				steps_engine: true,
				steps_reader: true,
			},
		]);
	}));
