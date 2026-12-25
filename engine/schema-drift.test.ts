import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import net from "node:net";
import { test } from "node:test";
import { promisify } from "node:util";
import pg from "pg";
import { loadNextSection, withSnapshot } from "../scripts/test-database.ts";
import {
	beforeDealTeam,
	beforeIntroductions,
	beforePartyReferrals,
	beforeReferrals,
	readSchema,
} from "./test-copy.ts";

const run = promisify(execFile);

async function drift(target: string, env: Record<string, string> = {}) {
	try {
		const { stdout, stderr } = await run(
			process.execPath,
			["scripts/schema-drift.ts", "--next"],
			{ env: { ...process.env, ...env, SCHEMA_DATABASE_URL: target } },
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

async function onCopy(
	use: (target: { db: pg.Client; connectionString: string }) => unknown,
) {
	await withSnapshot(async (connectionString) => {
		await loadNextSection(connectionString);
		const db = new pg.Client({
			connectionString,
			options: "-c search_path=next -c TimeZone=UTC",
		});
		await db.connect();
		try {
			await use({ db, connectionString });
		} finally {
			await db.end();
		}
	});
}

test("a database built from next.sql matches a fresh next.sql catalog", () =>
	onCopy(async ({ connectionString }) => {
		assert.deepEqual(await drift(connectionString), {
			code: 0,
			stdout: "",
			stderr: "",
		});
	}));

test("the party referral migration upgrades an old catalog twice with zero drift", () =>
	onCopy(async ({ db, connectionString }) => {
		await beforePartyReferrals(db);
		await db.query(`
			create or replace function merge_party(duplicate uuid, survivor uuid) returns void
			language plpgsql security definer as $$ begin null; end $$;
		`);
		for (const _ of [1, 2]) {
			await run("psql", [
				"-X",
				"-d",
				connectionString,
				"-f",
				"schema/add-party-referred-by.sql",
				"-f",
				"schema/add-relationships-deal-team.sql",
				"-f",
				"schema/add-relationships-introductions.sql",
				"-f",
				"schema/add-relationships-referrals.sql",
				"-f",
				"schema/fix-merge-party-territory-reviews.sql",
			]);
			assert.deepEqual(await drift(connectionString), {
				code: 0,
				stdout: "",
				stderr: "",
			});
		}
	}));

test("the deal team migration upgrades an old catalog twice with zero drift", () =>
	onCopy(async ({ db, connectionString }) => {
		await beforeDealTeam(db);
		const before = await drift(connectionString);
		assert.equal(before.code, 1);
		assert.match(before.stdout, /Missing: next\.deal_origin/);
		assert.match(before.stdout, /Changed: next\.vendor_track_record/);
		for (const _ of [1, 2]) {
			await run("psql", [
				"-X",
				"-d",
				connectionString,
				"-f",
				"schema/add-relationships-deal-team.sql",
				"-f",
				"schema/add-relationships-introductions.sql",
				"-f",
				"schema/add-relationships-referrals.sql",
			]);
			assert.deepEqual(await drift(connectionString), {
				code: 0,
				stdout: "",
				stderr: "",
			});
		}
	}));

test("the introductions migration upgrades an old catalog twice with zero drift", () =>
	onCopy(async ({ db, connectionString }) => {
		await beforeIntroductions(db);
		const before = await drift(connectionString);
		assert.equal(before.code, 1);
		assert.match(before.stdout, /Missing: next\.connector_ask/);
		assert.match(before.stdout, /Changed: next\.party_link/);
		assert.match(before.stdout, /Changed: next\.doc_judgment_job/);
		for (const _ of [1, 2]) {
			await run("psql", [
				"-X",
				"-d",
				connectionString,
				"-f",
				"schema/add-relationships-introductions.sql",
				"-f",
				"schema/add-relationships-referrals.sql",
			]);
			assert.deepEqual(await drift(connectionString), {
				code: 0,
				stdout: "",
				stderr: "",
			});
		}
	}));

test("the referrals migration upgrades an old catalog twice with zero drift", () =>
	onCopy(async ({ db, connectionString }) => {
		await beforeReferrals(db);
		const before = await drift(connectionString);
		assert.equal(before.code, 1);
		assert.match(before.stdout, /Missing: next\.referral_outcome/);
		assert.match(before.stdout, /Changed: next\.party_role/);
		for (const _ of [1, 2]) {
			await run("psql", [
				"-X",
				"-d",
				connectionString,
				"-f",
				"schema/add-relationships-referrals.sql",
			]);
			assert.deepEqual(await drift(connectionString), {
				code: 0,
				stdout: "",
				stderr: "",
			});
		}
	}));

test("the territory review merge migration upgrades an old catalog twice with zero drift", () =>
	onCopy(async ({ db, connectionString }) => {
		await db.query(`
			create or replace function merge_party(duplicate uuid, survivor uuid) returns void
			language plpgsql security definer as $$ begin null; end $$;
			alter function merge_party(uuid, uuid) set search_path = next, pg_temp;
		`);
		const before = await drift(connectionString);
		assert.equal(before.code, 1);
		assert.match(before.stdout, /Changed: next\.merge_party\(uuid, uuid\)/);
		for (const _ of [1, 2]) {
			await run("psql", [
				"-X",
				"-d",
				connectionString,
				"-f",
				"schema/fix-merge-party-territory-reviews.sql",
			]);
			assert.deepEqual(await drift(connectionString), {
				code: 0,
				stdout: "",
				stderr: "",
			});
		}
		const { rows } = await db.query(
			`select
				has_function_privilege('public', 'next.merge_party(uuid, uuid)', 'execute') as anyone,
				has_function_privilege('engine', 'next.merge_party(uuid, uuid)', 'execute') as engine`,
		);
		assert.deepEqual(rows, [{ anyone: false, engine: true }]);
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

test("system roots reach SSL negotiation", async () => {
	const requests: Buffer[] = [];
	await withTcpServer(
		(client) => {
			const onReadable = () => {
				const request = client.read(8);
				if (!request) return;
				client.off("readable", onReadable);
				requests.push(request);
				client.end("N");
			};
			client.on("readable", onReadable);
		},
		async (port) => {
			const target = `postgres://example_user:example_password@127.0.0.1:${port}/example_db`;
			for (const query of [
				"sslmode=verify-full&sslrootcert=system",
				"sslmode=verify-full&sslrootcert=%20SyStEm%20",
				"sslrootcert=system",
				"sslmode=verify-full",
			]) {
				assert.deepEqual(
					await drift(`${target}?${query}`, { PGSSLROOTCERT: "SyStEm" }),
					{
						code: 2,
						stdout: "",
						stderr: "Catalog comparison failed (target, Error)\n",
					},
					query,
				);
				assert.deepEqual(
					requests.pop(),
					Buffer.from("0000000804d2162f", "hex"),
					query,
				);
			}
		},
	);
});

test("missing custom roots report the Node code without exposing the path", () =>
	withTcpServer(
		(client) => client.end("N"),
		async (port) => {
			const target = `postgres://example_user:example_password@127.0.0.1:${port}/example_db?sslmode=verify-full&sslrootcert=/nonexistent/path.crt`;
			for (const url of [target, `${target}&sslrootcert=system`]) {
				assert.deepEqual(await drift(url, { PGSSLROOTCERT: "system" }), {
					code: 2,
					stdout: "",
					stderr: "Catalog comparison failed (target, Error, code ENOENT)\n",
				});
			}
		},
	));

for (const [code, diagnostic] of [
	["08P01", "DatabaseError, SQLSTATE 08P01"],
	["PRIVATE_DETAIL", "DatabaseError"],
] as const) {
	test(`exit 2 sanitizes target database errors with code ${code}`, () =>
		withTcpServer(
			(client) => {
				client.once("data", () => {
					client.end(
						pgErrorResponse(
							code,
							"sensitive-detail postgres://example_user:example_password@example.invalid/example_db",
						),
					);
				});
			},
			async (port) => {
				assert.deepEqual(
					await drift(
						`postgres://example_user:example_password@127.0.0.1:${port}/example_db`,
					),
					{
						code: 2,
						stdout: "",
						stderr: `Catalog comparison failed (target, ${diagnostic})\n`,
					},
				);
			},
		));
}

test("exit 2 identifies a snapshot failure without exposing the connection URL", async () => {
	assert.deepEqual(
		await drift("postgres://example_user@127.0.0.1/example_db", {
			TEST_DATABASE_URL:
				"postgres://example_user:example_password@127.0.0.1:invalid/example_db",
		}),
		{
			code: 2,
			stdout: "",
			stderr:
				"Catalog comparison failed (snapshot, TypeError, code ERR_INVALID_URL)\n",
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
