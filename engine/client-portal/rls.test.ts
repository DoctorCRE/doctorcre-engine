import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test } from "node:test";
import { sql } from "kysely";
import pg from "pg";
import { copyTest, readSchema } from "../test-copy.ts";
import { portalTransaction } from "./transaction.ts";

const digest = (value: string) =>
	createHash("sha256").update(value).digest("hex");
const denied = { code: "42501" };

test("the partner-name migration replaces the existing deal view in place", async (t) => {
	const { db, setup, cleanup } = copyTest();
	t.after(cleanup);
	await setup();
	const view = () =>
		db.query(`
		select pg_get_viewdef(oid) as definition, relowner, relacl, reloptions
		from pg_class where oid = 'next.portal_deals'::regclass`);
	const fresh = (await view()).rows;
	await db.query(`
		drop view portal_deals;
		revoke select (owner_user_id) on deal from portal_projection_owner;
		revoke select (id, slug, is_account_partner) on app_user from portal_projection_owner;
		create view portal_deals with (security_barrier = true) as
		select e.deal_id, d.name
		from portal_enrollment e join deal d on d.id = e.deal_id
		where e.revoked_at is null and e.party_id = portal_session_party();
		grant select on portal_deals to client_portal, client_portal_preview;
		alter view portal_deals owner to portal_projection_owner;
		create view dependent_deal_read as select deal_id, name from portal_deals;`);
	const migration = await readSchema("add-portal-partner-name.sql");
	for (let run = 0; run < 2; run++) {
		await db.query(migration);
		assert.deepEqual((await view()).rows, fresh);
		await db.query("select deal_id, name from dependent_deal_read");
	}
});

function loginUrl(connectionString: string) {
	const url = new URL(connectionString);
	url.username = "engine_client_portal";
	url.password = "";
	return url.href;
}

async function seed(db: pg.Client) {
	const owner = randomUUID();
	const dell = randomUUID();
	const staff = randomUUID();
	const [contactA, contactB, contactC] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [emailA, emailB, emailC] = [randomUUID(), randomUUID(), randomUUID()];
	const [dealA, dealB, dealC, dealD] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [fileA, fileB, privateFile, fileC, fileD] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [requestA, requestB, tourA, tourB, revisionA, revisionB, property] = [
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
		randomUUID(),
	];
	const [sessionA, sessionB, sessionC, sessionPreview, revokedSession] = [
		digest(randomUUID()),
		digest(randomUUID()),
		digest(randomUUID()),
		digest(randomUUID()),
		digest(randomUUID()),
	];
	const [grant, pendingLink] = [digest(randomUUID()), digest(randomUUID())];
	const releaseA = randomUUID();

	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin;
		set local engine.job = 'old_system';
		insert into party (id, kind, name) values
			('${owner}', 'person', 'Example Broker'),
			('${dell}', 'person', 'Example Second Partner'),
			('${staff}', 'person', 'Example Staff'),
			('${contactA}', 'person', 'Example Contact A'),
			('${contactB}', 'person', 'Example Contact B'),
			('${contactC}', 'person', 'Example Contact C');
		insert into app_user (id, slug, is_account_partner) values
			('${owner}', 'joe', true), ('${dell}', 'dell', true), ('${staff}', 'staff', false);
		insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
			values ('fixture-auth-user', '${owner}', 'Example Broker', 'broker@example.test', true, now(), now());
		insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
			values ('fixture-account', 'fixture-auth-user', 'google', 'fixture-provider-user', now(), now());
		insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
			"createdAt", "updatedAt", "expiresAt")
			values ('fixture-partner-session', 'fixture-auth-user', '${randomUUID()}', 'https://app.example.test',
				'${randomUUID()}', now(), now(), now(), now() + interval '30 minutes');
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into phase (slug, label) values ('closed', 'Closed');
		insert into document_kind (slug, label) values ('fixture', 'Example file');

		insert into deal (id, name, owner_user_id) values
			('${dealA}', 'Example Deal A', '${owner}'), ('${dealB}', 'Example Deal B', '${dell}'),
			('${dealC}', 'Example Deal C', '${staff}'), ('${dealD}', 'Example Deal D', '${owner}');
		insert into deal_phase_change (deal_id, happened_at, phase) values
			('${dealC}', now() - interval '30 days', 'closed'),
			('${dealD}', now() - interval '120 days', 'closed');
		insert into deal_party (deal_id, party_id, role) values
			('${dealA}', '${contactA}', 'client_contact'), ('${dealA}', '${contactB}', 'client_contact'),
			('${dealB}', '${contactC}', 'client_contact'), ('${dealC}', '${contactA}', 'client_contact'),
			('${dealD}', '${contactA}', 'client_contact');
		insert into party_email (id, party_id, address, label) values
			('${emailA}', '${contactA}', 'contact-a@example.test', 'work'),
			('${emailB}', '${contactB}', 'contact-b@example.test', 'work'),
			('${emailC}', '${contactC}', 'contact-c@example.test', 'work');
		insert into portal_contact (party_id, email_id) values
			('${contactA}', '${emailA}'), ('${contactB}', '${emailB}'), ('${contactC}', '${emailC}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			select deal_id, party_id, role, '${owner}' from deal_party;
		insert into portal_session (digest, kind, party_id, email_id, expires_at) values
			('${sessionA}', 'client', '${contactA}', '${emailA}', now() + interval '6 days'),
			('${sessionB}', 'client', '${contactB}', '${emailB}', now() + interval '6 days'),
			('${sessionC}', 'client', '${contactC}', '${emailC}', now() + interval '6 days'),
			('${revokedSession}', 'client', '${contactA}', '${emailA}', now() + interval '6 days');
		update portal_session set revoked_at = now() where digest = '${revokedSession}';
		insert into portal_session (digest, kind, party_id, deal_id, partner_user_id, partner_session_ref, expires_at)
		values ('${sessionPreview}', 'preview', '${contactA}', '${dealA}', '${owner}',
			'fixture-partner-session', now() + interval '30 minutes');
		insert into portal_preview_grant (digest, partner_user_id, partner_session_ref, party_id, deal_id)
		values ('${grant}', '${owner}', 'fixture-partner-session', '${contactA}', '${dealA}');

		insert into document (id, deal_id, name, r2_key, r2_bucket, kind, content_type, sha256, bytes) values
			('${fileA}', '${dealA}', 'Shared A', 'fixture-file-a', 'deal_documents', 'fixture', 'application/pdf', '${digest(fileA)}', 100),
			('${fileB}', '${dealB}', 'Shared B', 'fixture-file-b', 'deal_documents', 'fixture', 'application/pdf', '${digest(fileB)}', 100),
			('${privateFile}', '${dealA}', 'Private A', 'fixture-file-private', 'deal_documents', 'fixture', 'application/pdf', '${digest(privateFile)}', 100),
			('${fileC}', '${dealC}', 'Shared C', 'fixture-file-c', 'deal_documents', 'fixture', 'application/pdf', '${digest(fileC)}', 100),
			('${fileD}', '${dealD}', 'Shared D', 'fixture-file-d', 'deal_documents', 'fixture', 'application/pdf', '${digest(fileD)}', 100);
		insert into property (id, name, address) values ('${property}', 'Example property', '1 Example Way');
		insert into deal_property (deal_id, property_id) values ('${dealA}', '${property}'), ('${dealB}', '${property}');
		insert into tour_plan (id, deal_id, planned_on, notes) values
			('${tourA}', '${dealA}', current_date, 'Private tour note'), ('${tourB}', '${dealB}', current_date, 'Private tour note');
		insert into tour_stop (tour_plan_id, property_id, position) values ('${tourA}', '${property}', 1), ('${tourB}', '${property}', 1);
		insert into portal_tour_revision (id, tour_plan_id, plan_revision, itinerary) values
			('${revisionA}', '${tourA}', 1, '{"date":"2030-01-01","time_zone":"UTC","stops":[]}'),
			('${revisionB}', '${tourB}', 1, '{"date":"2030-01-01","time_zone":"UTC","stops":[]}');
		insert into portal_tour_response (tour_revision_id, party_id, response) values
			('${revisionA}', '${contactA}', 'confirmed'), ('${revisionB}', '${contactC}', 'confirmed');
		insert into portal_property_reaction (deal_id, property_id, party_id, reaction) values
			('${dealA}', '${property}', '${contactA}', 'love'), ('${dealB}', '${property}', '${contactC}', 'maybe');
		insert into portal_release (id, deal_id, kind, subject_id, released_by) values
			('${releaseA}', '${dealA}', 'document_version', '${fileA}', '${owner}'),
			(gen_random_uuid(), '${dealB}', 'document_version', '${fileB}', '${owner}'),
			(gen_random_uuid(), '${dealC}', 'document_version', '${fileC}', '${owner}'),
			(gen_random_uuid(), '${dealD}', 'document_version', '${fileD}', '${owner}'),
			(gen_random_uuid(), '${dealA}', 'property', '${property}', '${owner}'),
			(gen_random_uuid(), '${dealB}', 'property', '${property}', '${owner}'),
			(gen_random_uuid(), '${dealA}', 'tour_revision', '${revisionA}', '${owner}'),
			(gen_random_uuid(), '${dealB}', 'tour_revision', '${revisionB}', '${owner}');
		insert into portal_document_request (id, deal_id, party_id, label, requested_by) values
			('${requestA}', '${dealA}', '${contactA}', 'Example request A', '${owner}'),
			('${requestB}', '${dealB}', '${contactC}', 'Example request B', '${owner}');
		insert into portal_sign_in_challenge (challenge_digest, address_digest, ip_digest)
			values ('${digest("seed challenge")}', '${digest("seed address")}', '${digest("seed ip")}');
		insert into portal_sign_in_link (token_digest, challenge_digest, party_id, email_id, destination)
			values ('${pendingLink}', '${digest("seed challenge")}', '${contactA}', '${emailA}', '${releaseA}');
		commit;
	`);
	return {
		contactA,
		contactB,
		contactC,
		dealA,
		dealB,
		dealC,
		dealD,
		fileA,
		privateFile,
		requestA,
		requestB,
		sessionA,
		sessionB,
		sessionC,
		sessionPreview,
		revokedSession,
		grant,
		pendingLink,
		releaseA,
		property,
		revisionA,
	};
}

test("the portal database boundary isolates deals, sessions, and writes", async (t) => {
	const { db, setup, cleanup, connectionString } = copyTest();
	const url = loginUrl(connectionString);
	const client = new pg.Client(url);
	t.after(async () => {
		await client.end();
		await cleanup();
	});
	await setup();
	const f = await seed(db);
	await client.connect();

	const projections = await db.query<{ relname: string }>(`
		select relname from pg_class
		where relnamespace = 'next'::regnamespace and relkind = 'v' and starts_with(relname, 'portal_')
		order by relname
	`);

	async function asPortal<T>(
		session: string | null,
		run: () => Promise<T>,
		role = "client_portal",
	) {
		await client.query(
			`begin; set local role ${role}; set local search_path = next, pg_temp`,
		);
		try {
			if (session !== null)
				await client.query("select set_config('portal.session', $1, true)", [
					session,
				]);
			return await run();
		} finally {
			await client.query("rollback");
		}
	}

	function issue(
		token: string,
		{
			contact = "contact-a@example.test",
			challenge = randomUUID(),
			destination = f.releaseA,
		} = {},
	) {
		return client.query(
			"select * from portal_issue_sign_in($1, $2, $3, $4, $5, $6)",
			[
				contact,
				digest(contact),
				digest(challenge),
				digest("fixture network"),
				token,
				destination,
			],
		);
	}

	function upload(session: string, request: string, attempt: string) {
		return client.query(
			"select * from portal_record_upload($1, $2, $3, $4, 100, $5, 'application/pdf')",
			[
				session,
				request,
				attempt,
				`portal-quarantine/${attempt}`,
				digest(attempt),
			],
		);
	}

	function send(session: string, deal: string, key: string, body: string) {
		return client.query("select * from portal_send_message($1, $2, $3, $4)", [
			session,
			deal,
			body,
			key,
		]);
	}

	await t.test(
		"V-DB-01 all tables force RLS and views use security barriers owned by a non-superuser",
		async () => {
			const { rows } = await db.query(`
			select c.relname from pg_class c join pg_roles r on r.oid = c.relowner
			where c.relnamespace = 'next'::regnamespace and starts_with(c.relname, 'portal_')
				and (c.relkind = 'r' and not (c.relrowsecurity and c.relforcerowsecurity)
					or c.relkind = 'v' and (r.rolsuper or not coalesce(c.reloptions @> array['security_barrier=true'], false)))
		`);
			assert.ok(projections.rows.length > 0);
			assert.deepEqual(rows, []);
		},
	);

	await t.test(
		"V-DB-02 rejects inherited partner roles and BYPASSRLS",
		async () => {
			await db.query("select portal_check_roles()");
			for (const change of [
				"grant engine to engine_client_portal",
				"grant engine_reader to engine_client_portal",
				"grant engine_partner_auth to engine_client_portal",
				"grant engine_reader to client_portal_preview",
				"alter role engine_client_portal bypassrls",
			]) {
				await db.query("begin");
				try {
					await db.query(change);
					await assert.rejects(db.query("select portal_check_roles()"), {
						message: "portal roles hold rights beyond their grants",
					});
				} finally {
					await db.query("rollback");
				}
			}
		},
	);

	await t.test(
		"V-DB-03 no context, empty context, revoked session and the wrong session kind read zero projections",
		async () => {
			for (const session of [null, "", f.revokedSession, f.sessionPreview]) {
				await asPortal(session, async () => {
					for (const { relname } of projections.rows) {
						assert.equal(
							(
								await client.query(
									`select * from ${pg.escapeIdentifier(relname)}`,
								)
							).rowCount,
							0,
							relname,
						);
					}
				});
			}
		},
	);

	await t.test(
		"V-DB-04 sessions read only their deal and released files with unfiltered SQL",
		async () => {
			const dealA = {
				deal_id: f.dealA,
				name: "Example Deal A",
				partner_first_name: "Joe",
			};
			const dealB = {
				deal_id: f.dealB,
				name: "Example Deal B",
				partner_first_name: "Dell",
			};
			const dealC = {
				deal_id: f.dealC,
				name: "Example Deal C",
				partner_first_name: null,
			};
			for (const [session, deals, shared] of [
				[f.sessionA, [dealA, dealC], ["Shared A", "Shared C"]],
				[f.sessionC, [dealB], ["Shared B"]],
			] as const) {
				await asPortal(session, async () => {
					assert.deepEqual(
						(await client.query("select * from portal_deals order by name"))
							.rows,
						deals,
					);
					assert.deepEqual(
						(await client.query("select * from portal_documents")).rows
							.map((row) => row.label)
							.sort(),
						shared,
					);
					for (const { relname } of projections.rows) {
						const { rows } = await client.query(
							`select * from ${pg.escapeIdentifier(relname)}`,
						);
						for (const row of rows) {
							if ("deal_id" in row)
								assert.ok(
									deals.some(({ deal_id }) => deal_id === row.deal_id),
									relname,
								);
						}
					}
				});
			}
			await asPortal(
				f.sessionPreview,
				async () => {
					assert.deepEqual(
						(await client.query("select * from portal_deals")).rows,
						[dealA],
					);
				},
				"client_portal_preview",
			);
		},
	);

	await t.test(
		"V-DB-05 the login and both portal roles have no canonical table access",
		async () => {
			const { rows } = await db.query(`
			select r.rolname, c.relname from pg_class c cross join pg_roles r
			where c.relnamespace in ('next'::regnamespace, 'next_partner'::regnamespace, 'doctorcre_auth'::regnamespace)
				and c.relkind in ('r', 'v') and not starts_with(c.relname, 'portal_')
				and r.rolname in ('engine_client_portal', 'client_portal', 'client_portal_preview')
				and (has_table_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE')
					or has_any_column_privilege(r.oid, c.oid, 'SELECT, INSERT, UPDATE'))
		`);
			assert.deepEqual(rows, []);
			for (const table of [
				"deal",
				"activity",
				"document",
				"tour_plan",
				"party",
			])
				await asPortal(f.sessionA, () =>
					assert.rejects(client.query(`select * from ${table}`), denied),
				);
		},
	);

	await t.test(
		"mail delivery and sign-in timestamps keep the portal roles isolated",
		async () => {
			const { rows } = await db.query(`
			select rolname from pg_roles where rolname in ('client_portal', 'client_portal_preview', 'engine_client_portal')
				and (has_table_privilege(oid, 'portal_mail_delivery', 'SELECT, INSERT, UPDATE, DELETE')
					or has_any_column_privilege(oid, 'portal_mail_delivery', 'SELECT, INSERT, UPDATE'))
		`);
			assert.deepEqual(rows, []);
			await db.query("begin; set local role engine");
			try {
				await db.query("select kind, status from portal_mail_delivery");
				await db.query(
					"select max(created_at) from portal_session where kind = 'client'",
				);
			} finally {
				await db.query("rollback");
			}
			for (const query of [
				"select digest from portal_session",
				"select token_digest from portal_sign_in_link",
			]) {
				await db.query("begin; set local role engine");
				try {
					await assert.rejects(db.query(query), denied);
				} finally {
					await db.query("rollback");
				}
			}
		},
	);

	await t.test(
		"V-DB-06 only the uploader sees the request and upload, while co-contacts see the shared thread and responses",
		async () => {
			const attempt = randomUUID();
			const key = randomUUID();
			const body = "Example client message";
			const added = await portalTransaction(
				url,
				"client",
				f.sessionA,
				async (tx) => {
					const recorded =
						await sql`select * from portal_record_upload(${f.sessionA}, ${f.requestA}::uuid,
				${attempt}::uuid, ${`portal-quarantine/${attempt}`}, 100, ${digest(attempt)}, 'application/pdf')`.execute(
							tx,
						);
					const message =
						await sql`select * from portal_send_message(${f.sessionA}, ${f.dealA}::uuid, ${body}, ${key}::uuid)`.execute(
							tx,
						);
					return {
						recorded: recorded.rows.length,
						message: message.rows.length,
					};
				},
			);
			try {
				assert.deepEqual(added, { recorded: 1, message: 1 });
				await asPortal(f.sessionA, async () => {
					assert.equal(
						(await client.query("select * from portal_uploads")).rowCount,
						1,
					);
					assert.deepEqual(
						(await upload(f.sessionA, f.requestA, attempt)).rows.map(
							(row) => row.created,
						),
						[false],
					);
					assert.deepEqual(
						(await send(f.sessionA, f.dealA, key, body)).rows.map(
							(row) => row.created,
						),
						[false],
					);
				});
				await asPortal(f.sessionB, async () => {
					assert.equal(
						(await client.query("select * from portal_requests")).rowCount,
						0,
					);
					assert.equal(
						(await client.query("select * from portal_uploads")).rowCount,
						0,
					);
					assert.equal(
						(await client.query("select * from portal_reactions")).rowCount,
						1,
					);
					assert.equal(
						(await client.query("select * from portal_tour_responses"))
							.rowCount,
						1,
					);
					assert.deepEqual(
						(await client.query("select * from portal_messages")).rows.map(
							(row) => row.body,
						),
						[body],
					);
					assert.equal(
						(await upload(f.sessionB, f.requestA, randomUUID())).rowCount,
						0,
					);
					assert.equal(
						(await upload(f.sessionA, f.requestA, randomUUID())).rowCount,
						0,
					);
				});
				const { rows } = await db.query(
					`
				select (select count(*)::int from portal_message where idempotency_key = $1) as messages,
					(select count(*)::int from home_update where deal_id = $2) as updates,
					(select count(*)::int from change where table_name = 'activity' and new_value->>'summary' = $3) as audit_bodies
			`,
					[key, f.dealA, body],
				);
				assert.deepEqual(rows, [{ messages: 1, updates: 4, audit_bodies: 0 }]);

				await db.query(
					"update portal_upload set state = 'accepted', document_id = $1 where attempt = $2",
					[f.privateFile, attempt],
				);
				await asPortal(f.sessionB, async () => {
					assert.deepEqual(
						(await client.query("select * from portal_documents")).rows.map(
							(row) => row.label,
						),
						["Shared A"],
					);
				});
				await db.query(
					`insert into portal_release (deal_id, kind, subject_id, released_by)
				select d.id, 'document_version', $1, d.owner_user_id from deal d where id = $2`,
					[f.privateFile, f.dealA],
				);
				await asPortal(f.sessionB, async () => {
					assert.deepEqual(
						(
							await client.query(
								"select * from portal_documents order by label",
							)
						).rows.map((row) => row.label),
						["Private A", "Shared A"],
					);
					assert.equal(
						(await client.query("select * from portal_uploads")).rowCount,
						0,
					);
				});
			} finally {
				await db.query("delete from portal_release where subject_id = $1", [
					f.privateFile,
				]);
				await db.query("delete from portal_upload where attempt = $1", [
					attempt,
				]);
				await db.query(
					"delete from portal_message where idempotency_key = $1",
					[key],
				);
				await db.query(
					"update portal_document_request set state = 'requested' where id = $1",
					[f.requestA],
				);
			}
		},
	);

	await t.test("feedback tables grant no direct portal writes", async () => {
		const { rows } = await db.query(`
			select c.relname from pg_class c
			where c.oid in ('portal_property_reaction'::regclass, 'portal_tour_response'::regclass)
				and (has_table_privilege('client_portal', c.oid, 'INSERT, UPDATE')
					or has_any_column_privilege('client_portal', c.oid, 'INSERT, UPDATE'))
		`);
		assert.deepEqual(rows, []);
		const policies = await db.query(`
			select policyname from pg_policies
			where schemaname = 'next' and tablename in ('portal_property_reaction', 'portal_tour_response')
				and 'client_portal' = any(roles) and cmd in ('INSERT', 'UPDATE')
		`);
		assert.deepEqual(policies.rows, []);
	});

	await t.test(
		"direct feedback writes fail with permission denied",
		async (t) => {
			for (const [name, statement, params, session] of [
				[
					"insert a property reaction",
					"insert into portal_property_reaction (deal_id, property_id, party_id, reaction) values ($1, $2, $3, 'love')",
					[f.dealA, f.property, f.contactB],
					f.sessionB,
				],
				[
					"update a property reaction",
					"update portal_property_reaction set reaction = 'pass' where (deal_id, property_id, party_id) = ($1, $2, $3)",
					[f.dealA, f.property, f.contactA],
					f.sessionA,
				],
				[
					"insert a tour response",
					"insert into portal_tour_response (tour_revision_id, party_id, response) values ($1, $2, 'confirmed')",
					[f.revisionA, f.contactB],
					f.sessionB,
				],
				[
					"update a tour response",
					"update portal_tour_response set response = 'needs_reschedule' where (tour_revision_id, party_id) = ($1, $2)",
					[f.revisionA, f.contactA],
					f.sessionA,
				],
			] satisfies [string, string, string[], string][]) {
				await t.test(name, () =>
					asPortal(session, () =>
						assert.rejects(client.query(statement, params), {
							...denied,
							message: /^permission denied for table /,
						}),
					),
				);
			}
		},
	);

	await t.test(
		"V-DB-07 feedback functions can only save for the signed-in contact",
		async () => {
			await asPortal(f.sessionB, async () => {
				const react = (session: string, reaction: string) =>
					client.query(
						"select * from portal_record_reaction($1, $2, $3, $4, null, false, null, false)",
						[session, f.dealA, f.property, reaction],
					);
				const respond = (session: string, response: string) =>
					client.query(
						"select * from portal_record_tour_response($1, $2, $3, null, null)",
						[session, f.revisionA, response],
					);

				assert.equal((await react(f.sessionA, "pass")).rowCount, 0);
				assert.equal(
					(await respond(f.sessionA, "needs_reschedule")).rowCount,
					0,
				);
				assert.equal((await react(f.sessionB, "maybe")).rowCount, 1);
				assert.equal((await respond(f.sessionB, "confirmed")).rowCount, 1);
				assert.equal((await react(f.sessionB, "pass")).rowCount, 1);
				assert.equal(
					(await respond(f.sessionB, "needs_reschedule")).rowCount,
					1,
				);

				assert.deepEqual(
					(
						await client.query(
							"select party_id, reaction from portal_property_reaction where deal_id = $1 order by party_id = $2 desc",
							[f.dealA, f.contactA],
						)
					).rows,
					[
						{ party_id: f.contactA, reaction: "love" },
						{ party_id: f.contactB, reaction: "pass" },
					],
				);
				assert.deepEqual(
					(
						await client.query(
							"select party_id, response from portal_tour_response where tour_revision_id = $1 order by party_id = $2 desc",
							[f.revisionA, f.contactA],
						)
					).rows,
					[
						{ party_id: f.contactA, response: "confirmed" },
						{ party_id: f.contactB, response: "needs_reschedule" },
					],
				);
			});
		},
	);

	await t.test(
		"V-DB-08 preview reads only its selected deal and has no writes or mutation functions",
		async () => {
			const { rows } = await db.query(`
			select c.relname from pg_class c
			where c.relnamespace = 'next'::regnamespace and starts_with(c.relname, 'portal_') and c.relkind in ('r', 'v')
				and (has_table_privilege('client_portal_preview', c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE')
					or has_any_column_privilege('client_portal_preview', c.oid, 'INSERT, UPDATE'))
		`);
			assert.deepEqual(rows, []);
			await asPortal(
				f.sessionPreview,
				async () => {
					assert.deepEqual(
						(await client.query("select deal_id from portal_deals")).rows,
						[{ deal_id: f.dealA }],
					);
					const { rows } = await client.query(`
				select proname from pg_proc where pronamespace = 'next'::regnamespace and prosecdef
					and starts_with(proname, 'portal_')
					and has_function_privilege(current_user, oid, 'EXECUTE') order by proname
			`);
					assert.deepEqual(
						rows.map((row) => row.proname),
						[
							"portal_can_read",
							"portal_can_write",
							"portal_is_released",
							"portal_session_kind",
							"portal_session_party",
							"portal_tour_allowed",
						],
					);
					await assert.rejects(
						client.query(
							"update portal_property_reaction set reaction = 'pass'",
						),
						denied,
					);
				},
				"client_portal_preview",
			);
		},
	);

	await t.test(
		"V-DB-09 rolling back leaves no role or session on the same connection",
		async () => {
			await asPortal(f.sessionA, async () => {
				assert.deepEqual(
					(await client.query("select portal_session_party() as party")).rows,
					[{ party: f.contactA }],
				);
			});
			assert.deepEqual(
				(
					await client.query(
						"select current_user, nullif(current_setting('portal.session', true), '') as context",
					)
				).rows,
				[{ current_user: "engine_client_portal", context: null }],
			);
			await asPortal(f.sessionC, async () => {
				assert.deepEqual(
					(await client.query("select deal_id from portal_deals")).rows,
					[{ deal_id: f.dealB }],
				);
			});
		},
	);

	await t.test(
		"V-DB-10 withdrawal removes the list item, the count, and file lookup",
		async () => {
			await asPortal(f.sessionA, async () => {
				assert.equal(
					(await client.query("select * from portal_documents")).rowCount,
					2,
				);
				await db.query(
					"update portal_release set withdrawn_at = now() where id = $1",
					[f.releaseA],
				);
				try {
					assert.deepEqual(
						(
							await client.query(
								"select count(*)::int as total from portal_documents",
							)
						).rows,
						[{ total: 1 }],
					);
					assert.deepEqual(
						(await client.query("select label from portal_files")).rows,
						[{ label: "Shared C" }],
					);
				} finally {
					await db.query(
						"update portal_release set withdrawn_at = null where id = $1",
						[f.releaseA],
					);
				}
			});
		},
	);

	await t.test(
		"V-DB-11 recent closed deals are read-only and older closed deals disappear",
		async () => {
			await asPortal(f.sessionA, async () => {
				assert.deepEqual(
					(
						await client.query(
							"select label from portal_documents order by label",
						)
					).rows,
					[{ label: "Shared A" }, { label: "Shared C" }],
				);
				assert.equal(
					(
						await send(
							f.sessionA,
							f.dealC,
							randomUUID(),
							"Example closed message",
						)
					).rowCount,
					0,
				);
				assert.equal(
					(
						await send(
							f.sessionA,
							f.dealD,
							randomUUID(),
							"Example closed message",
						)
					).rowCount,
					0,
				);
			});
		},
	);

	await t.test(
		"V-DB-12 public callers cannot execute the five functions, which recheck active enrollment in SQL",
		async () => {
			const { rows } = await db.query(`
			select p.proname from pg_proc p
			where p.pronamespace = 'next'::regnamespace
				and p.proname in ('portal_issue_sign_in', 'portal_redeem_sign_in', 'portal_redeem_preview',
					'portal_record_upload', 'portal_send_message')
				and p.prosecdef and p.proconfig @> array['search_path=next, pg_temp']
				and has_function_privilege('client_portal', p.oid, 'EXECUTE')
				and not has_function_privilege('engine_client_portal', p.oid, 'EXECUTE')
			order by p.proname
		`);
			assert.equal(rows.length, 5);

			await db.query(
				"update portal_enrollment set revoked_at = now() where party_id = $1",
				[f.contactA],
			);
			try {
				await asPortal(f.sessionA, async () => {
					assert.equal((await issue(digest(randomUUID()))).rowCount, 0);
					assert.equal(
						(
							await client.query(
								"select * from portal_redeem_sign_in($1, $2)",
								[f.pendingLink, digest(randomUUID())],
							)
						).rowCount,
						0,
					);
					assert.equal(
						(
							await client.query(
								"select * from portal_redeem_preview($1, $2, null)",
								[f.grant, digest(randomUUID())],
							)
						).rowCount,
						0,
					);
					assert.equal(
						(await upload(f.sessionA, f.requestA, randomUUID())).rowCount,
						0,
					);
					assert.equal(
						(
							await send(
								f.sessionA,
								f.dealA,
								randomUUID(),
								"Example denied message",
							)
						).rowCount,
						0,
					);
				});
				assert.deepEqual(
					(
						await db.query(
							`
				select (select count(*)::int from portal_sign_in_link where party_id = $1) as links,
					(select count(*)::int from portal_session where party_id = $1) as sessions,
					(select count(*)::int from portal_upload where uploaded_by = $1) as uploads,
					(select count(*)::int from portal_message where author_party_id = $1) as messages
			`,
							[f.contactA],
						)
					).rows,
					[{ links: 1, sessions: 3, uploads: 0, messages: 0 }],
				);
			} finally {
				await db.query(
					"update portal_enrollment set revoked_at = null where party_id = $1",
					[f.contactA],
				);
			}
		},
	);

	await t.test(
		"sign-in checks an explicit release again at redemption and retires sibling links",
		async () => {
			await asPortal(null, async () => {
				const token = digest(randomUUID());
				const challenge = randomUUID();
				assert.deepEqual((await issue(token, { challenge })).rows, [
					{ delivery_address: "contact-a@example.test", party_id: f.contactA },
				]);
				assert.equal(
					(await issue(digest(randomUUID()), { challenge })).rowCount,
					0,
				);
				await db.query(
					"update portal_release set withdrawn_at = now() where id = $1",
					[f.releaseA],
				);
				try {
					const session = digest(randomUUID());
					const { rows } = await client.query(
						"select party_id, destination from portal_redeem_sign_in($1, $2)",
						[token, session],
					);
					assert.deepEqual(rows, [{ party_id: f.contactA, destination: null }]);
					assert.equal(
						(
							await client.query(
								"select * from portal_redeem_sign_in($1, $2)",
								[f.pendingLink, digest(randomUUID())],
							)
						).rowCount,
						0,
					);
				} finally {
					await db.query(
						"update portal_release set withdrawn_at = null where id = $1",
						[f.releaseA],
					);
				}
			});
		},
	);

	await t.test(
		"preview redeems on an empty portal, caps expiry, and revokes the prior preview",
		async () => {
			const { rows: withdrawn } = await db.query<{ id: string }>(
				"update portal_release set withdrawn_at = now() where deal_id = $1 and withdrawn_at is null returning id",
				[f.dealA],
			);
			try {
				const { rows: partner } = await db.query(
					`select "expiresAt" as expires_at from doctorcre_auth.session where id = 'fixture-partner-session'`,
				);
				await asPortal(null, async () => {
					const session = digest(randomUUID());
					const redeem = () =>
						client.query("select * from portal_redeem_preview($1, $2, $3)", [
							f.grant,
							session,
							f.sessionPreview,
						]);
					assert.deepEqual((await redeem()).rows, [
						{
							party_id: f.contactA,
							deal_id: f.dealA,
							expires_at: partner[0]?.expires_at,
						},
					]);
					assert.equal((await redeem()).rowCount, 0);
					assert.deepEqual(
						(
							await client.query(
								"select portal_touch_session('preview', $1) as old, portal_touch_session('preview', $2) as current",
								[f.sessionPreview, session],
							)
						).rows,
						[{ old: false, current: true }],
					);
					assert.deepEqual(
						(
							await client.query(
								"select portal_revoke_session('preview', $1) as revoked",
								[session],
							)
						).rows,
						[{ revoked: true }],
					);
				});
			} finally {
				await db.query(
					"update portal_release set withdrawn_at = null where id = any($1::uuid[])",
					[withdrawn.map(({ id }) => id)],
				);
			}
		},
	);

	await t.test(
		"the database enforces mailbox identity and a deal-party enrollment",
		async () => {
			await db.query("begin; set local engine.job = 'old_system'");
			try {
				await db.query("savepoint check_identity");
				await assert.rejects(
					db.query(
						"update portal_contact set email_id = (select email_id from portal_contact where party_id = $1) where party_id = $2",
						[f.contactA, f.contactC],
					),
					{ code: "23502" },
				);
				await db.query("rollback to check_identity");
				await assert.rejects(
					db.query(
						`
				insert into portal_enrollment (party_id, deal_id, deal_party_role, enrolled_by)
				select $1, id, 'client_contact', owner_user_id from deal where id = $2
			`,
						[f.contactC, f.dealA],
					),
					{ code: "23503" },
				);
				await db.query("rollback to check_identity");
				await assert.rejects(
					db.query(
						`
				update party_email set address = 'contact-a@example.test'
				where party_id = $1
			`,
						[f.contactC],
					),
					{ code: "23505" },
				);
			} finally {
				await db.query("rollback");
			}
		},
	);
});
