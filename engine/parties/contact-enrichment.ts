import { Hono } from "hono";
import { type Expression, sql, type Transaction } from "kysely";
import { z } from "zod";
import { answerNextRead, checkFields, Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { sourceInMailbox } from "../home-email-thread.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER } from "../next-save.ts";
import {
	fit,
	isBoolean,
	isOneOf,
	isStoredText,
	isUuid,
	optional,
	orNull,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { lock, lockAddress, phoneNumber } from "./contact.ts";

const uuid = z.string().refine(isUuid).toLowerCase();
const contactText = z.string().trim().refine(isStoredText);
const enrichment = z
	.strictObject({
		idempotency_key: uuid,
		activity_id: uuid,
		email: contactText.toLowerCase().optional(),
		phone: contactText.optional(),
		email_label: z.enum(["work", "personal"]).default("work"),
		phone_label: z.enum(["work", "mobile", "home"]).default("work"),
	})
	.refine(({ email, phone }) => email !== undefined || phone !== undefined);

function parseEnrichment(party_id: string, body: JsonObject) {
	const parsed = enrichment.safeParse(body);
	if (!parsed.success)
		return new Refusal(400, "invalid_field_value", {
			fields: parsed.error.issues.flatMap((issue) => issue.path.map(String)),
		});
	const { phone: typedPhone, ...request } = parsed.data;
	const phone = typedPhone === undefined ? null : phoneNumber(typedPhone);
	if (phone === undefined)
		return new Refusal(400, "invalid_field_value", { fields: ["phone"] });
	return { ...request, party_id, phone };
}

type Enrichment = Exclude<ReturnType<typeof parseEnrichment>, Refusal>;
type Status = "added" | "already_present" | "unchanged";
type EmailChannel = { channel: "email"; value: string; extension: null };
type PhoneChannel = {
	channel: "phone";
	value: string;
	extension: string | null;
};
type Candidate = EmailChannel | PhoneChannel;
type Labelled =
	| (EmailChannel & { label: "work" | "personal" })
	| (PhoneChannel & { label: "work" | "mobile" | "home" });
type Evidence = "header" | "body" | "none";
type Verdict =
	| "invalid"
	| "internal_or_automated"
	| "not_in_email"
	| "held_by_other_party"
	| "already_present"
	| "new";
type ContactState = {
	valid: boolean;
	internal: boolean;
	other_party: boolean;
	personal_elsewhere: boolean;
	already_present: boolean;
	has_primary: boolean;
};
type Source = { body: string; header_matches: boolean | null };

function rejectContact(
	error:
		| "party_not_on_activity"
		| "internal_or_automated_address"
		| "contact_not_in_email"
		| "contact_belongs_to_other_party"
		| "primary_changed",
	detail: JsonObject = {},
) {
	const status =
		error === "contact_belongs_to_other_party" || error === "primary_changed"
			? 409
			: 422;
	throw new SaveRefusal(
		new Refusal(status, "invalid_field_value", { error, ...detail }),
	);
}

// A partner reads only mail in their own mailbox. A job reads any, as mail capture filed it.
async function readSource(
	tx: Transaction<DB>,
	activity_id: string,
	party_id: string,
	email: string | undefined,
	viewer?: string | Expression<string>,
) {
	const {
		rows: [source],
	} = await sql<
		Source & {
			associated: boolean;
		}
	>`
		select e.body, (e.sender = ${email ?? null} or exists (
			select from email_recipient r where r.activity_id = e.activity_id and r.address = ${email ?? null}
		)) as header_matches, exists (
			select from activity_about a where a.activity_id = e.activity_id and (
				a.party_id = ${party_id} or exists (
					select from deal_party dp where dp.deal_id = a.deal_id and (
						dp.party_id = ${party_id} or exists (
							select from party_company pc where pc.ended_on is null and (
								(pc.person_id = ${party_id} and pc.company_id = dp.party_id)
								or (pc.company_id = ${party_id} and pc.person_id = dp.party_id)
							)
						)
					)
				)
			)
		) as associated
		from email e where e.activity_id = ${activity_id}
			and ${viewer === undefined ? sql`true` : sourceInMailbox(sql.ref("e.activity_id"), viewer, { requireMailbox: true })}
		limit 1
	`.execute(tx);
	return source;
}

async function sourceMail(
	tx: Transaction<DB>,
	{
		activity_id,
		party_id,
		email,
		viewer,
	}: {
		activity_id: string;
		party_id: string;
		email?: string | undefined;
		viewer?: Expression<string>;
	},
) {
	const source = await readSource(tx, activity_id, party_id, email, viewer);
	if (!source) throw new SaveRefusal(new Refusal(404, "not_found"));
	if (!source.associated) rejectContact("party_not_on_activity");
	return source;
}

const automatedSender =
	/^(?:no-reply|noreply|do-not-reply|donotreply|postmaster|mailer-daemon|bounce)(?:[+._-]|@)/;
const bodyAddress =
	/(?<![a-z0-9.!#$%&'*+/=?^_`{|}~-])[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/g;

async function emailState(
	tx: Transaction<DB>,
	party_id: string,
	email: string,
) {
	const {
		rows: [state],
	} = await sql<ContactState>`
		select pg_input_is_valid(${email}, 'email_address') as valid,
			exists (select from party_email pe join app_user u on u.id = pe.party_id
				where pe.label = 'work' and split_part(pe.address, '@', 2) = split_part(${email}, '@', 2)) as internal,
			exists (select from party_email where address = ${email} and party_id <> ${party_id}) as other_party,
			exists (select from party_email where address = ${email} and party_id <> ${party_id}) as personal_elsewhere,
			exists (select from party_email where address = ${email} and party_id = ${party_id}) as already_present,
			exists (select from party_email where party_id = ${party_id} and is_primary) as has_primary
		limit 1
	`.execute(tx);
	return state;
}

async function phoneState(
	tx: Transaction<DB>,
	party_id: string,
	{ value, extension }: Candidate,
) {
	const {
		rows: [state],
	} = await sql<ContactState>`
		select pg_input_is_valid(${value}, 'phone_number') as valid,
			exists (select from party_phone p join app_user u on u.id = p.party_id
				where p.number = ${value}) as internal,
			exists (select from party_phone where number = ${value} and party_id <> ${party_id}) as other_party,
			exists (select from party_phone where number = ${value} and party_id <> ${party_id}
				and label <> 'work') as personal_elsewhere,
			exists (select from party_phone where number = ${value} and party_id = ${party_id}
				and extension is not distinct from ${extension}) as already_present,
			exists (select from party_phone where party_id = ${party_id} and is_primary) as has_primary
		limit 1
	`.execute(tx);
	return state;
}

export function phoneInBody(body: string, number: string) {
	const digits = number.slice(1);
	// Consume whole digit groups so a reference number cannot ground a shorter phone.
	return (body.match(/[0-9](?:[ \t\u00a0().-]*[0-9])*/g) ?? []).some(
		(group) => {
			const found = group.replace(/[^0-9]/g, "");
			return (
				found === digits ||
				(number.startsWith("+1") && found === digits.slice(1))
			);
		},
	);
}

function evidenceOf(candidate: Candidate, { body, header_matches }: Source) {
	if (candidate.channel === "phone")
		return phoneInBody(body, candidate.value) ? "body" : "none";
	if (header_matches) return "header";
	return body.toLowerCase().match(bodyAddress)?.includes(candidate.value)
		? "body"
		: "none";
}

function verdictOf(
	candidate: Candidate,
	state: ContactState | undefined,
	evidence: Evidence,
): Verdict {
	if (!state?.valid) return "invalid";
	if (
		state.internal ||
		(candidate.channel === "email" && automatedSender.test(candidate.value))
	)
		return "internal_or_automated";
	if (evidence === "none") return "not_in_email";
	if (state.other_party) return "held_by_other_party";
	return state.already_present ? "already_present" : "new";
}

// What the mail says about a channel and what the records already hold, with nothing changed.
async function assess(
	tx: Transaction<DB>,
	party_id: string,
	candidate: Candidate,
	source: Source,
) {
	const state =
		candidate.channel === "email"
			? await emailState(tx, party_id, candidate.value)
			: await phoneState(tx, party_id, candidate);
	const evidence = evidenceOf(candidate, source);
	return {
		verdict: verdictOf(candidate, state, evidence),
		evidence,
		has_primary: state?.has_primary ?? false,
		personal_elsewhere: state?.personal_elsewhere ?? false,
		present: state?.already_present ?? false,
	};
}

// A number is held one save at a time, as an address is.
const lockChannel = (tx: Transaction<DB>, { channel, value }: Candidate) =>
	channel === "phone" ? lock(tx, `phone:${value}`) : Promise.resolve();

function refuseVerdict({ channel }: Candidate, verdict: Verdict) {
	if (verdict === "invalid")
		throw new SaveRefusal(
			new Refusal(400, "invalid_field_value", { fields: [channel] }),
		);
	if (verdict === "internal_or_automated")
		rejectContact("internal_or_automated_address");
	if (verdict === "not_in_email") rejectContact("contact_not_in_email");
	if (verdict === "held_by_other_party")
		rejectContact("contact_belongs_to_other_party");
}

function addChannel(
	tx: Transaction<DB>,
	party_id: string,
	channel: Labelled,
	is_primary: boolean,
) {
	const stamped = { party_id, is_primary, changed_at: sql<string>`now()` };
	return channel.channel === "email"
		? tx
				.insertInto("party_email")
				.values({ ...stamped, address: channel.value, label: channel.label })
				.execute()
		: tx
				.insertInto("party_phone")
				.values({
					...stamped,
					number: channel.value,
					extension: channel.extension,
					label: channel.label,
				})
				.execute();
}

async function enrichChannel(
	tx: Transaction<DB>,
	party_id: string,
	channel: Labelled,
	source: Source,
): Promise<Status> {
	await lockChannel(tx, channel);
	const { verdict, has_primary } = await assess(tx, party_id, channel, source);
	refuseVerdict(channel, verdict);
	if (verdict === "already_present") return "already_present";
	// A signature adds a channel beside the verified ones. Only a partner's confirmation changes which is primary.
	await addChannel(tx, party_id, channel, !has_primary);
	return "added";
}

async function lockedParty(tx: Transaction<DB>, party_id: string) {
	const party = await tx
		.selectFrom("party")
		.select("id")
		.where("id", "=", party_id)
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (!party) throw new SaveRefusal(new Refusal(404, "not_found"));
}

async function saveEnrichment(tx: Transaction<DB>, request: Enrichment) {
	const { party_id, email, phone } = request;
	// Lead promotion and partner edits take the address before the party row.
	if (email) await lockAddress(tx, email);
	await lockedParty(tx, party_id);
	const source = await sourceMail(tx, request);
	const email_status = email
		? await enrichChannel(
				tx,
				party_id,
				{
					channel: "email",
					value: email,
					extension: null,
					label: request.email_label,
				},
				source,
			)
		: "unchanged";
	const phone_status = phone
		? await enrichChannel(
				tx,
				party_id,
				{
					channel: "phone",
					value: phone.number,
					extension: phone.extension,
					label: request.phone_label,
				},
				source,
			)
		: "unchanged";
	return { party_id, email_status, phone_status, email: email ?? null, phone };
}

export const contactEnrichment = new Hono<NextSaveEnv>().post(
	"/parties/:party/contact-enrichment",
	async (c): Promise<Response> => {
		const stamp = c.get("stamp");
		if (stamp?.job !== "mail_capture" || !stamp.for_user)
			return refuse(c, new Refusal(403, "unknown_job"));
		const party = c.req.param("party");
		if (!isUuid(party)) return refuse(c, new Refusal(404, "not_found"));
		// The same email can be routed independently from two mailboxes.
		c.set("stamp", { job: "mail_capture" });
		return answerNextSave(
			c,
			"enrich-party-contact",
			(body) => parseEnrichment(party.toLowerCase(), body),
			saveEnrichment,
		);
	},
);

const EMAIL_LABELS = ["work", "personal"] as const;
const PHONE_LABELS = ["work", "mobile", "home"] as const;
const CONFIRMATION = {
	idempotency_key: isUuid,
	activity_id: isUuid,
	person_id: isUuid,
	email: optional(isStoredText),
	phone: optional(isStoredText),
	label: isStoredText,
	make_primary: isBoolean,
	replaces: orNull(isStoredText),
};

const invalid = (...fields: string[]) =>
	new Refusal(400, "invalid_field_value", { fields });

function parseChannel(
	{ email, phone }: { email?: string | undefined; phone?: string | undefined },
	label: string,
): Refusal | Labelled {
	if (email !== undefined && phone !== undefined) return invalid("phone");
	if (email !== undefined) {
		const address = email.trim().toLowerCase();
		return isOneOf(EMAIL_LABELS, label)
			? { channel: "email", value: address, extension: null, label }
			: invalid("label");
	}
	const typed = phone === undefined ? undefined : phoneNumber(phone.trim());
	if (!typed) return invalid("phone");
	return isOneOf(PHONE_LABELS, label)
		? {
				channel: "phone",
				value: typed.number,
				extension: typed.extension,
				label,
			}
		: invalid("label");
}

// The partner names the person, the label and whether it becomes primary, so nothing is inferred.
function parseConfirmation(party_id: string, body: JsonObject) {
	if (!isUuid(party_id)) return new Refusal(404, "not_found");
	const request = fit(
		body,
		CONFIRMATION,
		[
			"idempotency_key",
			"activity_id",
			"person_id",
			"label",
			"make_primary",
			"replaces",
		],
		["email", "phone"],
	);
	if (request instanceof Refusal) return request;
	if (request.person_id.toLowerCase() !== party_id) return invalid("person_id");
	const channel = parseChannel(request, request.label);
	if (channel instanceof Refusal) return channel;
	return {
		idempotency_key: request.idempotency_key,
		activity_id: request.activity_id.toLowerCase(),
		party_id,
		channel,
		make_primary: request.make_primary,
		replaces: request.replaces,
	};
}
type Confirmation = Exclude<ReturnType<typeof parseConfirmation>, Refusal>;

const shown = (value: string, extension: string | null) =>
	extension === null ? value : `${value} x${extension}`;

// One channel's rows, whichever table holds them.
function channelRows(
	{ channel, value, extension }: Candidate,
	party_id: string,
) {
	const email = channel === "email";
	const table = sql.table(email ? "party_email" : "party_phone");
	const key = email
		? sql`address = ${value}`
		: sql`number = ${value} and extension is not distinct from ${extension}`;
	return {
		table,
		own: sql`${table}.party_id = ${party_id}`,
		key,
		current: sql<{ value: string; extension: string | null }>`
			select ${email ? sql`address` : sql`number`} as value,
				${email ? sql`null::text` : sql`extension`} as extension
			from ${table} where party_id = ${party_id} and is_primary`,
	};
}

async function confirmChannel(tx: Transaction<DB>, request: Confirmation) {
	const { party_id, channel, make_primary, replaces } = request;
	if (channel.channel === "email") await lockAddress(tx, channel.value);
	await lockedParty(tx, party_id);
	const source = await sourceMail(tx, {
		activity_id: request.activity_id,
		party_id,
		email: channel.channel === "email" ? channel.value : undefined,
		viewer: ACTING_USER,
	});
	await lockChannel(tx, channel);
	const { verdict, present, personal_elsewhere } = await assess(
		tx,
		party_id,
		channel,
		source,
	);
	// An office line serves several people. A personal address or number identifies one.
	const sharedOffice =
		channel.channel === "phone" &&
		channel.label === "work" &&
		!personal_elsewhere;
	if (verdict !== "held_by_other_party" || !sharedOffice)
		refuseVerdict(channel, verdict);
	const rows = channelRows(channel, party_id);
	const {
		rows: [primary],
	} = await rows.current.execute(tx);
	const isPrimary =
		primary?.value === channel.value && primary.extension === channel.extension;
	const was = primary && shown(primary.value, primary.extension);
	if (make_primary && !isPrimary && (was ?? null) !== replaces)
		rejectContact("primary_changed", { current: was ?? null });
	if (make_primary && primary && !isPrimary)
		await sql`update ${rows.table} set is_primary = false
			where party_id = ${party_id} and is_primary`.execute(tx);
	let status: "added" | "updated" | "unchanged" = "added";
	if (present) {
		const {
			rows: [updated],
		} = await sql<{ changed: boolean }>`
			with held as (select label, is_primary from ${rows.table} where ${rows.own} and ${rows.key}),
			saved as (
				update ${rows.table} set label = ${channel.label}, is_primary = is_primary or ${make_primary}
				where ${rows.own} and ${rows.key} returning 1)
			select exists (select from held, saved where label <> ${channel.label}
				or (${make_primary} and not is_primary)) as changed`.execute(tx);
		status = updated?.changed ? "updated" : "unchanged";
	} else await addChannel(tx, party_id, channel, make_primary);
	return {
		party_id,
		channel: channel.channel,
		value: channel.value,
		extension: channel.extension,
		label: channel.label,
		is_primary: make_primary || isPrimary,
		status,
	};
}

const REVIEW_FIELDS = ["activity_id", "email", "phone"];

const holders = (
	tx: Transaction<DB>,
	{ channel, value }: Candidate,
	party_id: string,
) =>
	tx
		.selectFrom("party")
		.select(["id as party_id", "name"])
		.where("id", "<>", party_id)
		.where((eb) =>
			eb(
				"id",
				"in",
				channel === "email"
					? eb
							.selectFrom("party_email")
							.select("party_id")
							.where("address", "=", value)
					: eb
							.selectFrom("party_phone")
							.select("party_id")
							.where("number", "=", value),
			),
		)
		.orderBy("name")
		.orderBy("id")
		.limit(10)
		.execute();

async function reviewChannels(
	tx: Transaction<DB>,
	party_id: string,
	activity_id: string,
	candidates: Candidate[],
	userId: string,
) {
	const emails = await tx
		.selectFrom("party_email")
		.select(["address", "label", "is_primary"])
		.where("party_id", "=", party_id)
		.orderBy("is_primary", "desc")
		.orderBy("address")
		.execute();
	const phones = await tx
		.selectFrom("party_phone")
		.select(["number", "extension", "label", "is_primary"])
		.where("party_id", "=", party_id)
		.orderBy("is_primary", "desc")
		.orderBy("number")
		.orderBy("extension")
		.execute();
	const reviewed = [];
	for (const candidate of candidates) {
		const source = await readSource(
			tx,
			activity_id,
			party_id,
			candidate.channel === "email" ? candidate.value : undefined,
			userId,
		);
		if (!source) return new Refusal(404, "not_found");
		if (!source.associated)
			return new Refusal(422, "invalid_field_value", {
				error: "party_not_on_activity",
			});
		const { verdict, evidence } = await assess(tx, party_id, candidate, source);
		reviewed.push({
			...candidate,
			evidence,
			status: verdict,
			held_by:
				verdict === "held_by_other_party"
					? await holders(tx, candidate, party_id)
					: [],
		});
	}
	return { party_id, current: { emails, phones }, candidates: reviewed };
}

export const partyContactChannels = new Hono<NextSaveEnv>()
	.get("/parties/:party/contact-review", async (c): Promise<Response> => {
		const params = new URL(c.req.url).searchParams;
		const refused = checkFields(params, REVIEW_FIELDS);
		if (refused) return refuse(c, refused);
		const party = c.req.param("party").toLowerCase();
		const activity_id = params.get("activity_id")?.toLowerCase();
		const email = params.get("email")?.trim().toLowerCase();
		const typed = params.get("phone")?.trim();
		const phone = typed === undefined ? null : phoneNumber(typed);
		if (!isUuid(party)) return refuse(c, new Refusal(404, "not_found"));
		if (activity_id === undefined || !isUuid(activity_id))
			return refuse(c, invalid("activity_id"));
		if (email === undefined && typed === undefined)
			return refuse(
				c,
				new Refusal(400, "missing_required", { fields: ["email", "phone"] }),
			);
		if (phone === undefined) return refuse(c, invalid("phone"));
		const candidates: Candidate[] = [
			...(email === undefined
				? []
				: [{ channel: "email" as const, value: email, extension: null }]),
			...(phone === null
				? []
				: [
						{
							channel: "phone" as const,
							value: phone.number,
							extension: phone.extension,
						},
					]),
		];
		return answerNextRead(c, "read-contact-review", async (db, userId) => {
			const exists = await db
				.selectFrom("party")
				.select("id")
				.where("id", "=", party)
				.executeTakeFirst();
			return exists
				? reviewChannels(db, party, activity_id, candidates, userId)
				: new Refusal(404, "not_found");
		});
	})
	.post("/parties/:party/contact-channels", (c) =>
		answerNextSave(
			c,
			"confirm-party-contact",
			(body) => parseConfirmation(c.req.param("party").toLowerCase(), body),
			confirmChannel,
		),
	);
