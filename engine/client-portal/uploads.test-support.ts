import { createECDH, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { Hono } from "hono";
import { partnerPortalRequests } from "../deals/client-portal/requests.ts";
import { partnerPortalSharing } from "../deals/client-portal/sharing.ts";
import { partnerPortalTours } from "../deals/client-portal/tours.ts";
import type { PartnerSessionEnv } from "../partner-session.ts";
import { copyTest, readSchema } from "../test-copy.ts";
import { type PortalBindings, routePortal } from "./router.ts";
import {
	cookieNames,
	keyedDigest,
	randomToken,
	tokenDigest,
} from "./session.ts";

export function padVapidPrivateKey(raw: Buffer) {
	const padded = Buffer.alloc(32);
	raw.copy(padded, 32 - raw.length);
	return padded.toString("base64url");
}

function pngChunk(type: string, content: Buffer) {
	const chunk = Buffer.alloc(12 + content.length);
	chunk.writeUInt32BE(content.length);
	chunk.write(type, 4);
	content.copy(chunk, 8);
	chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
	return chunk;
}

export function pngFixture(
	width = 1,
	height = 1,
	pixels = Buffer.from([0, 255, 255, 255]),
) {
	const header = Buffer.alloc(13);
	header.writeUInt32BE(width, 0);
	header.writeUInt32BE(height, 4);
	header[8] = 8;
	header[9] = 2;
	return Buffer.concat([
		Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
		pngChunk("IHDR", header),
		pngChunk("IDAT", deflateSync(pixels)),
		pngChunk("IEND", Buffer.alloc(0)),
	]);
}
export const samplePng = pngFixture();
export const sampleJpeg = Buffer.from(
	"/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAqADAAQAAAABAAAAAgAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAgACAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICAgICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PDw8PD//bAEMBAgICBAQEBwQEBxALCQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEP/dAAQAAf/aAAwDAQACEQMRAD8A/Luiiiv6APyc/9k=",
	"base64",
);

export function samplePdf(extra = "") {
	const head = "%PDF-1.4\n";
	const object = "1 0 obj\n<< /Type /Catalog >>\nendobj\n";
	const entry = String(head.length).padStart(10, "0");
	const xref = `xref\n0 2\n0000000000 65535 f \n${entry} 00000 n \n`;
	return Buffer.from(
		`${head}${object}${xref}trailer\n<< /Size 2 /Root 1 0 R ${extra} >>\nstartxref\n${head.length + object.length}\n%%EOF\n`,
	);
}

export function memoryBucket() {
	const objects = new Map<string, { data: Buffer; mime?: string }>();
	const calls = { opened: 0, aborted: 0, deleted: 0, reads: 0 };
	function metadata(key: string) {
		const value = objects.get(key);
		if (!value) return null;
		return {
			key,
			size: value.data.length,
			etag: "fixture",
			httpEtag: '"fixture"',
			version: "fixture",
			checksums: { toJSON: () => ({}) },
			uploaded: new Date(0),
			storageClass: "Standard",
			...(value.mime ? { httpMetadata: { contentType: value.mime } } : {}),
			writeHttpMetadata() {},
		} satisfies R2Object;
	}
	const unavailable = () => {
		throw new Error("Unexpected R2 method");
	};
	type PutValue = Parameters<R2Bucket["put"]>[1];
	function put(
		key: string,
		value: PutValue,
		options: R2PutOptions & { onlyIf: R2Conditional | Headers },
	): Promise<R2Object | null>;
	function put(
		key: string,
		value: PutValue,
		options?: R2PutOptions,
	): Promise<R2Object>;
	async function put(
		key: string,
		value: PutValue,
		options?: R2PutOptions,
	): Promise<R2Object | null> {
		if (!(value instanceof Uint8Array)) return unavailable();
		const condition = options?.onlyIf;
		if (
			condition instanceof Headers ||
			(condition && condition.etagDoesNotMatch !== "*")
		)
			return unavailable();
		if (condition && objects.has(key)) return null;
		const http = options?.httpMetadata;
		const mime =
			http instanceof Headers ? http.get("Content-Type") : http?.contentType;
		objects.set(key, { data: Buffer.from(value), ...(mime ? { mime } : {}) });
		const object = metadata(key);
		if (!object) throw new Error("Fixture write failed");
		return object;
	}
	const bucket: R2Bucket = {
		async head(key) {
			return metadata(key);
		},
		async get(key, options) {
			calls.reads++;
			const value = objects.get(key);
			const object = metadata(key);
			if (!value || !object) return null;
			const range = options?.range;
			const start = range && "offset" in range ? (range.offset ?? 0) : 0;
			const length =
				range && "length" in range
					? (range.length ?? value.data.length)
					: value.data.length;
			const body = new Response(
				Uint8Array.from(value.data.subarray(start, start + length)),
			);
			return {
				...object,
				get body() {
					return body.body ?? new ReadableStream();
				},
				get bodyUsed() {
					return body.bodyUsed;
				},
				arrayBuffer: () => body.arrayBuffer(),
				bytes: () => body.bytes(),
				text: () => body.text(),
				json: <T>() => body.json() as Promise<T>,
				blob: () => body.blob(),
			};
		},
		put,
		resumeMultipartUpload: unavailable,
		list: unavailable,
		async delete(keys) {
			calls.deleted++;
			for (const key of [keys].flat()) objects.delete(key);
		},
		async createMultipartUpload(key, options) {
			calls.opened++;
			const parts = new Map<number, Buffer>();
			const contentType =
				options?.httpMetadata instanceof Headers
					? options.httpMetadata.get("Content-Type")
					: options?.httpMetadata?.contentType;
			return {
				key,
				uploadId: randomUUID(),
				async uploadPart(partNumber, value) {
					if (!(value instanceof Uint8Array))
						throw new Error("Expected a byte array");
					parts.set(partNumber, Buffer.from(value));
					return { partNumber, etag: String(partNumber) };
				},
				async complete(uploaded) {
					const data = Buffer.concat(
						uploaded.map(
							({ partNumber }) => parts.get(partNumber) ?? Buffer.alloc(0),
						),
					);
					objects.set(key, {
						data,
						...(contentType ? { mime: contentType } : {}),
					});
					const object = metadata(key);
					if (!object) throw new Error("Fixture write failed");
					return object;
				},
				async abort() {
					calls.aborted++;
					parts.clear();
				},
			};
		},
	};
	return { bucket, objects, calls };
}

export async function laneCFixture(t: TestContext) {
	const { db, setup, cleanup, connectionString } = copyTest();
	await setup();
	t.after(cleanup);
	const owner = randomUUID();
	const member = randomUUID();
	const other = randomUUID();
	const deal = randomUUID();
	const siblingDeal = randomUUID();
	const email = randomUUID();
	const otherEmail = randomUUID();
	const property = randomUUID();
	const plan = randomUUID();
	const request = randomUUID();
	const propertyRelease = randomUUID();
	const file = randomUUID();
	const fileRelease = randomUUID();
	const secret = randomToken(32);
	const tokens = { member: randomToken(32), other: randomToken(32) };
	const digests = {
		member: await tokenDigest(tokens.member),
		other: await tokenDigest(tokens.other),
	};
	const origin = "https://client.example.test";
	const partnerOrigin = "https://app.example.test";
	const portalLogin = new URL(connectionString);
	portalLogin.username = "engine_client_portal";
	const work: Promise<void>[] = [];
	const waitUntil = (task: Promise<void>) => {
		work.push(task);
	};
	const r2 = memoryBucket();
	const notices: unknown[] = [];
	const mail: EmailMessageBuilder[] = [];
	await db.query(await readSchema("partner-auth.sql"));
	await db.query(`
		begin; set local engine.job = 'old_system';
		insert into party (id, kind, name) values ('${owner}', 'person', 'Example broker'),
			('${member}', 'person', 'Example client'), ('${other}', 'person', 'Example co-contact');
		insert into app_user (id, slug, is_account_partner) values ('${owner}', 'partner_a', true);
		insert into role (slug, label) values ('client_contact', 'Client contact');
		insert into document_kind (slug, label) values ('other', 'Other'), ('lease', 'Lease'), ('loi', 'LOI');
		insert into deal (id, name, owner_user_id) values ('${deal}', 'Example deal', '${owner}'),
			('${siblingDeal}', 'Another example deal', '${owner}');
		insert into deal_party (deal_id, party_id, role) values ('${deal}', '${member}', 'client_contact'),
			('${deal}', '${other}', 'client_contact');
		insert into party_email (id, party_id, address, label) values
			('${email}', '${member}', 'member@example.test', 'work'),
			('${otherEmail}', '${other}', 'other@example.test', 'work');
		insert into portal_contact (party_id, email_id) values ('${member}', '${email}'), ('${other}', '${otherEmail}');
		insert into portal_enrollment (deal_id, party_id, deal_party_role, enrolled_by)
			select deal_id, party_id, role, '${owner}' from deal_party;
		insert into portal_session (digest, kind, party_id, email_id, expires_at) values
			('${digests.member}', 'client', '${member}', '${email}', now() + interval '6 days'),
			('${digests.other}', 'client', '${other}', '${otherEmail}', now() + interval '6 days');
		insert into portal_document_request (id, deal_id, party_id, label, requested_by) values
			('${request}', '${deal}', '${member}', 'Requested example file', '${owner}');
		insert into document (id, deal_id, kind, name, r2_key, r2_bucket, content_type, bytes, sha256) values
			('${file}', '${deal}', 'other', 'Exämple report.pdf', 'example/shared', 'deal_documents', 'application/pdf',
			 6, repeat('a', 64));
		insert into property (id, name, address) values ('${property}', 'Example property', '1 Example Way');
		insert into deal_property (deal_id, property_id) values ('${deal}', '${property}');
		insert into portal_release (id, deal_id, kind, subject_id, released_by, base_rent_psf_year, estimated_opex_psf_year,
			rentable_sq_ft, cost_as_of_on, suite_label, photo_object_key) values
			('${propertyRelease}', '${deal}', 'property', '${property}', '${owner}', 30, 8, 2500, '2026-12-01', 'Suite 3', 'example/photo');
		insert into portal_release (id, deal_id, kind, subject_id, released_by) values
			('${fileRelease}', '${deal}', 'document_version', '${file}', '${owner}');
		insert into tour_plan (id, deal_id, planned_on, planned_start_time, notes) values
			('${plan}', '${deal}', '2030-01-01', '08:30', 'Private itinerary text');
		insert into tour_stop (tour_plan_id, property_id, position, planned_start_time) values
			('${plan}', '${property}', 1, '09:30');
		commit;
	`);
	r2.objects.set("example/shared", {
		data: Buffer.from("abcdef"),
		mime: "application/pdf",
	});
	r2.objects.set("example/photo", { data: samplePng, mime: "image/png" });

	const env = {
		CLIENT_PORTAL_ORIGIN: origin,
		CLIENT_PORTAL_DATABASE: { connectionString: portalLogin.href },
		PORTAL_SESSION_SECRET: secret,
		PORTAL_TURNSTILE_SITE_KEY: "fixture",
		PORTAL_TURNSTILE_SECRET: "fixture",
		PARTNER_APP_ORIGIN: partnerOrigin,
		PORTAL_SIGN_IN_LIMIT: { limit: async () => ({ success: false }) },
		PORTAL_MAIL: {
			async send(message: EmailMessage | EmailMessageBuilder) {
				if (!("subject" in message)) throw new Error("Unexpected raw mail");
				mail.push(message);
				return { messageId: randomUUID() };
			},
		},
		DEAL_DOCUMENTS: r2.bucket,
		DATABASE_WRITER: { connectionString },
		LIVE_CHANNEL: {
			getByName() {
				return {
					async fetch(input: Request) {
						const { rows } = await db.query(
							"select what from home_update where deal_id = $1",
							[deal],
						);
						notices.push({ event: await input.json(), rows });
						return new Response(null, { status: 204 });
					},
				};
			},
		},
	} satisfies PortalBindings & {
		LIVE_CHANNEL: import("../live/session.ts").LiveChannelBinding;
	};

	async function enablePush() {
		const pair = createECDH("prime256v1");
		const key = pair.generateKeys().toString("base64url");
		Object.assign(env, {
			PHONE_PUSH_VAPID_PUBLIC_KEY: key,
			PHONE_PUSH_VAPID_PRIVATE_KEY: padVapidPrivateKey(pair.getPrivateKey()),
			PHONE_PUSH_VAPID_SUBJECT: "mailto:alerts@example.test",
		});
		await db.query(await readSchema("add-partner-push-devices.sql"));
		await db.query(`
			begin; set local engine.job = 'old_system';
			insert into doctorcre_auth."user" (id, partner_user_id, name, email, "emailVerified", "createdAt", "updatedAt")
				values ('fixture-push-user', '${owner}', 'Example broker', 'broker@example.test', true, now(), now());
			insert into doctorcre_auth.account (id, "userId", "providerId", "accountId", "createdAt", "updatedAt")
				values ('fixture-push-account', 'fixture-push-user', 'google', 'fixture-google-push', now(), now());
			insert into doctorcre_auth.session (id, "userId", token, origin, "csrfToken", "googleAuthenticatedAt",
				"createdAt", "updatedAt", "expiresAt")
				values ('fixture-push-session', 'fixture-push-user', '${randomUUID()}', '${partnerOrigin}',
					'${randomUUID()}', now(), now(), now(), now() + interval '3 days');
			insert into user_preference (user_id, time_zone, quiet_from, quiet_until, push_to_device)
				values ('${owner}', 'UTC', ((now() at time zone 'UTC') - interval '1 hour')::time,
					((now() at time zone 'UTC') + interval '1 hour')::time, true)
				on conflict (user_id) do update set time_zone = excluded.time_zone, quiet_from = excluded.quiet_from,
				quiet_until = excluded.quiet_until, push_to_device = excluded.push_to_device;
			insert into partner_push_device (user_id, session_id, auth_user_id, origin, installation_id, generation, state,
				endpoint, p256dh, auth, key_version)
				values ('${owner}', 'fixture-push-session', 'fixture-push-user', '${partnerOrigin}', gen_random_uuid(), 1, 'active',
					'https://push.example.test/example', '${key}', '${"A".repeat(22)}', 'v1');
			commit;
		`);
		return {
			writer: connectionString,
			origin: partnerOrigin,
			keyVersion: "v1",
		};
	}

	type Who = keyof typeof tokens;
	const csrf = (who: Who) => keyedDigest(secret, "csrf", tokens[who]);
	const headersFor = async (who: Who, headers?: HeadersInit) => {
		const result = new Headers(headers);
		result.set("Cookie", `${cookieNames.client}=${tokens[who]}`);
		result.set("Origin", origin);
		result.set("Sec-Fetch-Site", "same-origin");
		if (!result.has("X-Portal-CSRF"))
			result.set("X-Portal-CSRF", await csrf(who));
		return result;
	};
	const client = async (
		path: string,
		init?: RequestInit,
		who: Who = "member",
	) =>
		routePortal(
			new Request(`${origin}${path}`, {
				...init,
				headers: await headersFor(who, init?.headers),
			}),
			env,
			waitUntil,
		);
	const context = async (path: string, init: RequestInit) => {
		const url = new URL(path, origin);
		return {
			request: new Request(url, init),
			url,
			env,
			session: {
				kind: "client" as const,
				digest: digests.member,
				csrf: await csrf("member"),
			},
			deal,
			id: request,
			waitUntil,
		};
	};
	const app = new Hono<
		PartnerSessionEnv & {
			Bindings: {
				DATABASE_WRITER: { connectionString: string };
				DEAL_DOCUMENTS: R2Bucket;
			};
		}
	>();
	app.use("*", async (c, next) => {
		c.set("partner", { slug: "partner_a", display: "Example broker" });
		c.set("partnerSession", {
			id: "fixture-session",
			appUserId: owner,
		} as PartnerSessionEnv["Variables"]["partnerSession"]);
		await next();
	});
	app.all(
		"/api/engine/deals/:deal/client-portal/requests/*",
		partnerPortalRequests,
	);
	app.all("/api/engine/deals/:deal/client-portal/tours/*", partnerPortalTours);
	app.all(
		"/api/engine/deals/:deal/client-portal/sharing/*",
		partnerPortalSharing,
	);
	const partner = (path: string, init?: RequestInit, scope = deal) =>
		app.request(
			`${partnerOrigin}/api/engine/deals/${scope}/client-portal/${path}`,
			init,
			env,
			{ waitUntil, passThroughOnException() {}, props: {} },
		);

	return {
		db,
		connectionString,
		owner,
		deal,
		siblingDeal,
		request,
		property,
		propertyRelease,
		fileRelease,
		member,
		other,
		plan,
		r2,
		client,
		context,
		partner,
		notices,
		mail,
		env,
		enablePush,
		pending: () => Promise.all(work.splice(0)),
	};
}
