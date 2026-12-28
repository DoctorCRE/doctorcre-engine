import { createHash } from "node:crypto";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { type RawBuilder, sql, type Transaction } from "kysely";
import {
	lockEmail,
	parseCapturedEmail,
	recordEmail,
	recordEmailCapture,
} from "../activity/next-record.ts";
import { Refusal, refuse } from "../answer.ts";
import type { JsonObject } from "../database.d.ts";
import { failureKind } from "../failure.ts";
import {
	engageOutreachReply,
	stopOutreachOnReplyOrBounce,
} from "../lead-management/campaigns.ts";
import { setCandidateStatus } from "../lead-management/hub.ts";
import { nextTransaction } from "../next-connection.ts";
import type { DB } from "../next-database.d.ts";
import { answerNextSave, type NextSaveEnv } from "../next-door.ts";
import { ACTING_USER, runNextSave, stampNextSave } from "../next-save.ts";
import { lock, lockAddress } from "../parties/contact.ts";
import {
	clearable,
	fit,
	fitting,
	isBoolean,
	isInstant,
	isStoredText,
	isUuid,
	optional,
} from "../request-shape.ts";
import { SaveRefusal } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { beforeEmailHistory } from "./email-history.ts";

const kinds = new Set([
	"direct_inquiry",
	"lead_source",
	"uncertain",
	"internal",
	"system",
	"existing_relationship",
]);
const prospectShape = fitting({
	kind: optional(
		(v): v is "person" | "company" => v === "person" || v === "company",
	),
	name: optional(
		(v): v is string => typeof v === "string" && !v.includes("\0"),
	),
	email: optional(isStoredText),
	phone: optional(isStoredText),
	street_address: optional(isStoredText),
	city: optional(isStoredText),
});
const shape = {
	idempotency_key: isUuid,
	happened_at: isInstant,
	email: isArguments,
	kind: (v: unknown): v is string => typeof v === "string" && kinds.has(v),
	evidence: optional(isStoredText),
	prospect: optional(prospectShape),
};

function parseIntake(body: JsonObject) {
	const request = fit(body, shape, [
		"idempotency_key",
		"happened_at",
		"email",
		"kind",
	]);
	if (request instanceof Refusal) return request;
	const email = parseCapturedEmail(request.email);
	return email &&
		isStoredText(email.message_id) &&
		email.message_id === email.message_id.trim() &&
		!/[<>]/.test(email.message_id)
		? { ...request, email }
		: new Refusal(400, "invalid_field_value", { fields: ["email"] });
}

type Intake = Exclude<ReturnType<typeof parseIntake>, Refusal>;
type IntakeFacts = Pick<Intake, "kind" | "evidence" | "prospect">;
type StoredIntake = IntakeFacts & {
	activity_id: string;
	message_id: string | null;
	preview: boolean;
};

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function quotesFact(evidence: string, fact: string) {
	const word = "[\\p{L}\\p{M}\\p{N}_]";
	return new RegExp(`(?<!${word})${literal(fact.trim())}(?!${word})`, "u").test(
		evidence,
	);
}

const phoneExtension = String.raw`(?:[ \t]*(?:ext\.?|x)[ \t]*\d+)?`;
const proposedPhonePattern = new RegExp(
	String.raw`^(\+?(?:\d|\(\d+\))(?:[ \t.-]*(?:\d|\(\d+\)))*)${phoneExtension}$`,
	"i",
);

function parseProposedPhone(value: string) {
	const number = proposedPhonePattern.exec(value.trim())?.[1];
	if (!number) return undefined;
	const digits = number.replace(/\D/g, "");
	if (digits.length < 7 || digits.length > 15) return undefined;
	const prefix = digits.length === 10 && !number.startsWith("+") ? "+1" : "+";
	return prefix + digits;
}

function bodyHasPhone(body: string, e164: string) {
	const domestic = /^\+1(\d{10})$/.exec(e164)?.[1];
	const separator = String.raw`(?:[ \t()-]+|\.)?`;
	const digits = (domestic ?? e164.slice(1)).split("").join(separator);
	const prefix = domestic ? String.raw`(?:\+?1${separator})?` : String.raw`\+?`;
	const left = String.raw`(?=[+\d(])(?<![\p{L}\d_+]\(?)(?<!\d(?:[ \t]*-[ \t]*|\.)\(?)`;
	const right = String.raw`(?![\p{L}\d_]|(?:[ \t]*-[ \t]*|\.)\d)`;
	// Skip the entire plus-prefixed run when the proposed phone does not match at its start.
	const phoneOrInternationalRun = new RegExp(
		String.raw`${left}(${prefix}\(?${digits}${phoneExtension}${right})|\+\(?\d(?:${separator}\d)*${phoneExtension}`,
		"giu",
	);
	for (const match of body.matchAll(phoneOrInternationalRun)) {
		if (match[1]) return true;
	}
	return false;
}

function reportCase(text: string) {
	return text === text.toUpperCase()
		? text
				.toLowerCase()
				.replace(/\b(?:pllc|llc|md|od|do)\b|\b\p{L}/gu, (s) => s.toUpperCase())
		: text;
}

const reportNameCase = (name: string) =>
	reportCase(name).replace(/ DO$/, " Do");

function reportName(raw: string, prose: string, hasPhone: boolean) {
	if (raw !== raw.toUpperCase()) return raw;
	const name = raw.replace(/,?\s+(?:M\.?D\.?|D\.?O\.?|O\.?D\.?)$/, "");
	const [first, second, initial] = name.split(/\s+/);
	if (!first || !second) return reportNameCase(raw);
	const spells = (given: string, surname: string) =>
		new RegExp(
			`\\b${literal(given)}\\s+(?:[A-Z]\\.?\\s+)?${literal(surname)}\\b`,
			"i",
		).test(prose);
	// Contacts copied from state filings carry no phone and list the surname first.
	const surnameFirst =
		/^\S+\s+\S+\s+[A-Z]\.?$/.test(name) ||
		(!initial &&
			(spells(second, first) || (!hasPhone && !spells(first, second))));
	return reportNameCase(
		surnameFirst
			? [second, initial && `${initial[0]}.`, first].filter(Boolean).join(" ")
			: name,
	);
}

function leadReport(body: string, name: string) {
	const recent = beforeEmailHistory(body);
	const [header, contact, another] = recent.split("Contact:");
	if (!header || !contact || another !== undefined) return;
	const [contactLine = ""] = contact.split(/[\r\n]/, 1);
	const [printedName = "", phoneSlot = ""] = contactLine.split(slotSeparator);
	if (printedName.trim() !== name) return;
	const report = header.match(
		/Lead Report(?: · \d+ Needs Space)?\s+([^·]+) · ([\p{L} .’'-]+), [A-Z]{2}\s*$/u,
	);
	const [, description, location] = report ?? [];
	if (!description || !location) return;
	// The mail export flattens the practice, status badge and commentary onto one line.
	const [practice, specialty] = description
		.trim()
		.split(
			/NEEDS SPACE.*\.\s+|EXPANDING\s+|\r?\n|(?<=\b(?:LLC|PLLC))\s+(?!NEEDS SPACE)/,
			2,
		);
	if (!practice?.trim() || !specialty?.trim() || !/\p{L}+\s+\p{L}+/u.test(name))
		return;
	return {
		practice: reportCase(practice.trim()),
		reported_specialty: specialty.trim(),
		city: /^(?:suite|ste|unit)\b/i.test(location)
			? undefined
			: reportCase(location.trim()),
		name: reportName(
			name,
			header + contact.slice(printedName.length),
			noticePhone(phoneSlot.trimStart().match(phonePrefix)?.[0]) !== undefined,
		),
		evidence: `${header}Contact:${contactLine}`,
	};
}

function identified(
	{ kind, evidence, prospect }: IntakeFacts,
	source: Pick<Intake["email"], "sender" | "sender_name" | "body">,
) {
	const name = prospect?.name?.trim();
	if (!prospect?.kind || !name || !evidence || !source.body.includes(evidence))
		return;
	const { phone, street_address, city } = prospect;
	const email = prospect.email?.trim().toLowerCase();
	const body = source.body.toLowerCase();
	const has = (value: string) => body.includes(value.trim().toLowerCase());
	if (kind === "direct_inquiry") {
		if (
			email !== source.sender ||
			(name !== source.sender_name?.trim() && !has(name))
		)
			return;
	} else if (kind !== "lead_source" || !has(name) || email === source.sender)
		return;
	if (email && kind === "lead_source") {
		const tokens = body.match(/[\p{L}\p{M}\p{N}.!#$%&'*+/=?^_`{|}~@-]+/gu);
		if (!tokens?.some((token) => token.replace(/\.+$/, "") === email)) return;
	}
	let normalizedPhone: string | undefined;
	if (phone !== undefined) {
		normalizedPhone = parseProposedPhone(phone);
		if (!normalizedPhone || !bodyHasPhone(body, normalizedPhone)) return;
	}
	const report =
		kind === "lead_source" && prospect.kind === "person"
			? leadReport(source.body, name)
			: undefined;
	if (street_address) {
		if (
			!city ||
			!quotesFact(evidence, street_address) ||
			!quotesFact(evidence, city)
		)
			return;
	} else if (
		city &&
		!quotesFact(evidence, city) &&
		contactText(city) !== contactText(report?.city ?? "")
	) {
		return;
	}
	if (!email && !normalizedPhone && !street_address && !report) return;
	return {
		...prospect,
		kind: prospect.kind,
		name: report?.name ?? name,
		email,
		...(normalizedPhone ? { phone: normalizedPhone } : {}),
		street_address: street_address?.trim(),
		city: report ? report.city : city?.trim(),
		practice: report?.practice,
		reported_specialty: report?.reported_specialty,
		evidence: report?.evidence ?? evidence,
	};
}

async function saveIntake(tx: Transaction<DB>, request: Intake | StoredIntake) {
	const capture = "email" in request;
	const message_id = capture ? request.email.message_id : request.message_id;
	const preview = !capture && request.preview;
	const {
		rows: [sponsor],
	} = await sql<{ id: string }>`
		select id from app_user where id = ${ACTING_USER} and is_account_partner
	`.execute(tx);
	if (!sponsor)
		throw new SaveRefusal(new Refusal(422, "actor_not_provisioned"));
	const reject = async (reason: string) => {
		if (capture)
			await sql`insert into lead_email_evidence (message_id, mailbox_user_id, source, reason)
			values (${message_id}, ${sponsor.id}, ${JSON.stringify(request)}::jsonb, ${reason})
			on conflict do nothing`.execute(tx);
		return { error: "lead_email_not_eligible", hint: reason };
	};
	if (message_id && !preview) await lockEmail(tx, message_id);
	const {
		rows: [stored],
	} = await sql<{
		activity_id: string;
		sender: string;
		sender_name: string | null;
		body: string;
		party_id: string | null;
		about_deal: boolean;
	}>`
		select e.activity_id, e.sender, e.sender_name, e.body, s.party_id,
			exists(select from activity_about a where a.activity_id = e.activity_id and a.deal_id is not null) as about_deal
		from email e left join lead_email_source s using (activity_id)
		where ${capture ? sql`e.message_id = ${message_id}` : sql`e.activity_id = ${request.activity_id}`}
	`.execute(tx);
	const source = stored ?? (capture ? request.email : undefined);
	if (!source) return reject("The source email is unavailable.");
	if (capture && request.kind !== "internal") {
		const outreach = await captureOutreachResponse(
			tx,
			request.email,
			request.happened_at,
		);
		if (outreach) return outreach;
	}

	const internal = await sql`
		select from party_email e join app_user u on u.id = e.party_id where e.address = ${source.sender} limit 1
	`.execute(tx);
	if (
		internal.rows.length ||
		request.kind === "internal" ||
		request.kind === "system"
	)
		return reject("Internal and system email cannot create a lead.");
	const prospect = identified(request, source);
	if (!prospect)
		return reject(
			"The email needs a clear inquiry and recorded prospect details.",
		);
	const {
		rows: [valid],
	} = await sql<{ contacts: boolean }>`
		select (${prospect.email ?? null}::text is null or pg_input_is_valid(${prospect.email ?? null}, 'email_address'))
			and (${prospect.phone ?? null}::text is null or pg_input_is_valid(${prospect.phone ?? null}, 'phone_number')) as contacts
	`.execute(tx);
	if (!valid?.contacts)
		return reject("The prospect's email or phone is invalid.");
	if (stored?.party_id) {
		if (capture)
			await recordEmailCapture(tx, {
				activity_id: stored.activity_id,
				split: request.email.split,
			});
		return {
			party_id: stored.party_id,
			activity_id: stored.activity_id,
			created_lead: false,
		};
	}
	if (stored?.about_deal) return reject("This email is already about a deal.");

	if (!preview) {
		if (prospect.email) await lockAddress(tx, prospect.email);
		if (prospect.phone) await lock(tx, `lead intake ${prospect.phone}`);
		if (prospect.practice)
			await lock(tx, `lead practice ${prospect.practice.toLowerCase()}`);
	}
	const practice =
		prospect.email || prospect.phone ? null : (prospect.practice ?? null);
	const {
		rows: [match, another],
	} = await sql<{
		party_id: string;
		is_lead: boolean;
		is_internal: boolean;
		same_name: boolean;
	}>`
		select m.party_id, exists(select from party_role r where r.party_id = m.party_id and r.role = 'lead') as is_lead,
			exists(select from app_user u where u.id = m.party_id) as is_internal,
			${withoutInitials(sql.ref("p.name"))} = ${withoutInitials(sql`${prospect.name}::text`)} as same_name
		from (select party_id from party_email where address = ${prospect.email ?? null}
			union select party_id from party_phone where number = ${prospect.phone ?? null}
			union select pc.person_id from party_company pc
				join party person on person.id = pc.person_id
				join party company on company.id = pc.company_id
				where pc.ended_on is null and lower(company.name) = lower(${practice})
				and lower(person.name) = lower(${prospect.name})) m
			join party p on p.id = m.party_id
		limit 2
	`.execute(tx);
	if (another)
		return reject("The prospect details match more than one record.");
	if (match && (!match.is_lead || match.is_internal))
		return reject("The prospect details belong to an existing relationship.");
	if (preview) return { party_id: match?.party_id ?? null };
	const party_id = match?.party_id ?? (await createLead(tx, prospect));
	const { evidence, ...facts } = prospect;
	// A shared phone can reach another person's lead, which must not gain this contact's address.
	if (facts.email && (capture || !match || match.same_name))
		await sql`insert into party_email (party_id, address, label, is_primary)
		values (${party_id}, ${facts.email}, 'work', ${!match}) on conflict do nothing`.execute(
			tx,
		);
	if (facts.phone)
		await sql`insert into party_phone (party_id, number, label, is_primary)
		select ${party_id}::uuid, ${facts.phone}, 'work', ${!match}
		where not exists (select from party_phone where party_id = ${party_id} and number = ${facts.phone})
		on conflict do nothing`.execute(tx);
	let activity_id: string;
	if (capture) {
		({ activity_id } = await recordEmail(
			tx,
			{
				kind: "email",
				happened_at: request.happened_at,
				from_party_id: null,
				reached: null,
				summary: null,
			},
			[{ party_id }],
			{ ...request.email, ...stored },
		));
	} else {
		activity_id = request.activity_id;
		await sql`insert into activity_about (activity_id, party_id)
			values (${activity_id}, ${party_id}) on conflict do nothing`.execute(tx);
	}
	await sql`insert into lead_email_source (activity_id, party_id, mailbox_user_id, prospect, evidence)
		values (${activity_id}, ${party_id}, ${sponsor.id}, ${JSON.stringify(facts)}::jsonb, ${evidence})`.execute(
		tx,
	);
	if (!match)
		await sql`insert into lead_email_attention (party_id, activity_id)
		values (${party_id}, ${activity_id})`.execute(tx);
	return { party_id, activity_id, created_lead: !match };
}

async function createLead(
	tx: Transaction<DB>,
	prospect: NonNullable<ReturnType<typeof identified>>,
) {
	const {
		rows: [party],
	} = await sql<{ id: string }>`
		insert into party (kind, name, city, how_found)
		values (${prospect.kind}, ${prospect.name}, ${prospect.city ?? null}, 'inbound') returning id
	`.execute(tx);
	if (!party) throw new Error("Lead insert returned no party");
	await sql`insert into party_role (party_id, role, stage) values (${party.id}, 'lead', 'new')`.execute(
		tx,
	);
	if (prospect.practice && prospect.reported_specialty) {
		await linkPractice(
			tx,
			party.id,
			prospect.practice,
			prospect.reported_specialty,
		);
	}
	return party.id;
}

async function linkPractice(
	tx: Transaction<DB>,
	person: string,
	practice: string,
	specialty: string,
) {
	await sql`
		with existing as (
			select id from party where kind = 'company' and lower(name) = lower(${practice}) limit 2
		), added as (
			insert into party (kind, name) select 'company', ${practice} where not exists (select from existing)
			returning id
		)
		insert into party_company (person_id, company_id)
		select ${person}::uuid, id from existing where (select count(*) from existing) = 1
		union all select ${person}::uuid, id from added
	`.execute(tx);
	const slug = /direct primary care/i.test(practice)
		? "direct_primary_care"
		: /^psychiatr(?:y|ist)?\b/i.test(specialty)
			? "psychiatry"
			: /\bprimary care\b/i.test(specialty)
				? "primary_care_family_med"
				: specialty.toLowerCase().replaceAll(" ", "_");
	await sql`insert into party_specialty (person_id, specialty)
		select ${person}, slug from specialty where slug = ${slug}`.execute(tx);
}

export const leadEmailIntake = new Hono<NextSaveEnv>().post(
	"/leads/email-intake",
	async (c) => {
		if (c.get("stamp").job !== "mail_capture")
			return refuse(c, new Refusal(403, "unknown_job"));
		return answerNextSave(
			c,
			"lead-email-intake",
			(body): StoredReport | Intake | Refusal =>
				"activity_id" in body ? parseStoredReport(body) : parseIntake(body),
			(tx, request) =>
				"email" in request
					? saveIntake(tx, request)
					: takeStoredReport(tx, request),
			(result) => (result.error ? 422 : result.created_lead ? 201 : 200),
		);
	},
);

async function captureOutreachResponse(
	tx: Transaction<DB>,
	email: NonNullable<ReturnType<typeof parseCapturedEmail>>,
	happened_at: string,
) {
	const stopped = await stopOutreachOnReplyOrBounce(tx, {
		sender: email.sender,
		subject: email.subject,
		authored: email.split?.authored ?? email.body,
		happened_at,
	});
	if (!stopped) return null;
	const activity = {
		kind: "email",
		happened_at,
		from_party_id: null,
		summary: null,
		reached: null,
	} as const;
	if (!stopped.party_id) {
		// Whoever owns the address keeps the reply; no lead is claimed for it.
		const receipt = await recordEmail(tx, activity, [], email).catch(
			(error: unknown) => {
				if (
					error instanceof SaveRefusal &&
					error.refusal.error === "about_nothing"
				)
					return {
						activity_id: null,
						existing: false,
						about: [],
						unmatched: [],
					};
				throw error;
			},
		);
		return {
			...receipt,
			party_id: null,
			created_lead: false,
			outreach_status: stopped.status,
		};
	}

	const receipt = await recordEmail(
		tx,
		activity,
		[{ party_id: stopped.party_id }],
		email,
	);
	if (stopped.status === "stopped_reply")
		await engageOutreachReply(tx, stopped.party_id, receipt.activity_id);
	return {
		...receipt,
		party_id: stopped.party_id,
		created_lead: false,
		outreach_status: stopped.status,
	};
}

class UnmatchedOutreach extends Error {}

// Studio sends ordinary inbox captures to the activity door.
export const leadOutreachMail = createMiddleware<NextSaveEnv>(
	async (c, next) => {
		const stamp = c.get("stamp");
		if (stamp?.job !== "mail_capture" || !stamp.for_user) return next();
		const raw = await c.req.text();
		const body: unknown = await c.req.json().catch(() => undefined);
		if (
			!isArguments(body) ||
			body.kind !== "email" ||
			Object.keys(body).some(
				(key) =>
					!["kind", "email", "happened_at", "idempotency_key"].includes(key),
			)
		)
			return next();
		const { happened_at, idempotency_key } = body;
		const email = parseCapturedEmail(body.email);
		const writer = c.env.DATABASE_WRITER?.connectionString;
		if (
			!writer ||
			!email ||
			!isUuid(idempotency_key) ||
			!isInstant(happened_at) ||
			!isStoredText(email.message_id) ||
			/[<>]/.test(email.message_id) ||
			email.message_id.trim() !== email.message_id
		)
			return next();

		try {
			const receipt = await runNextSave(
				writer,
				{
					stamp,
					verb: "lead-outreach-inbound",
					args: {
						idempotency_key,
						request_hash: createHash("sha256").update(raw).digest("hex"),
					},
				},
				async (tx) => {
					await lockEmail(tx, email.message_id);
					const result = await captureOutreachResponse(tx, email, happened_at);
					if (!result) throw new UnmatchedOutreach();
					return result;
				},
			);
			return c.json(receipt, 201, { "Cache-Control": "no-store" });
		} catch (error) {
			if (
				error instanceof UnmatchedOutreach ||
				(error instanceof SaveRefusal && error.refusal.error === "key_reuse")
			)
				return next();
			if (error instanceof SaveRefusal) return refuse(c, error.refusal);
			console.warn("Lead outreach inbox save failed:", failureKind(error));
			return refuse(c, new Refusal(503, "database_unavailable"));
		}
	},
);

const defaultLabels = {
	name: "Name",
	email: "Email",
	phone: "Phone",
	street_address: "Street Address",
	city: "City",
	request: "Request",
};

const contactText = (value: string) =>
	value.trim().toLowerCase().replace(/\s+/g, " ");

const slotSeparator = / ·(?: |$)/;
const phonePrefix = /^\+?[(\d][\d ().-]*\d/;
const bareEmailSlot =
	/^\s*[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z](?=\s|$)/i;

function noticePhone(value: string | undefined) {
	const digits = value?.replace(/[ ().-]/g, "");
	const phone = digits?.replace(/^1?(\d{10})$/, "+1$1");
	if (phone && /^\+(?:1[2-9]\d{2}[2-9]\d{6}|[2-9]\d{6,14})$/.test(phone))
		return phone;
}

const streetTypes: ReadonlyArray<
	[names: string, routeNumber?: "optional" | "required"]
> = [
	["alley|aly"],
	["avenue|ave"],
	["boulevard|blvd"],
	["circle|cir"],
	["court|ct"],
	["crescent|cres"],
	["drive|dr"],
	["expressway|expy"],
	[String.raw`farm\s+to\s+market|fm`, "required"],
	["freeway|fwy"],
	["highway|hwy", "optional"],
	["lane|ln"],
	["loop", "optional"],
	["parkway|pkwy"],
	["pike"],
	["place|pl"],
	["plaza|plz"],
	["road|rd"],
	[String.raw`(?:u\.?s\.?|state|county)\s+(?:road|rd)`, "required"],
	["route|rte|sh", "required"],
	["row"],
	["run"],
	["square|sq"],
	["street|st"],
	["terrace|ter"],
	["trail|trl"],
	["turnpike|tpke"],
	["way"],
];

const namedStreetTypes = streetTypes
	.filter(([, routeNumber]) => routeNumber !== "required")
	.map(([names]) => names)
	.join("|");
const numberedRouteTypes = streetTypes
	.filter(([, routeNumber]) => routeNumber)
	.map(([names]) => names)
	.join("|");
const streetWord = String.raw`(?:[\p{L}\d][\p{L}\p{M}\d'’/-]*\s+)`;

const streetPattern = new RegExp(
	String.raw`^\d+\p{L}?\s+(?:${streetWord}+(?:${namedStreetTypes})\.?|${streetWord}*(?:${numberedRouteTypes})\.?\s+\d+[a-z]?)` +
		String.raw`(?:\s+(?:n|ne|e|se|s|sw|w|nw|north(?:east|west)?|south(?:east|west)?|east|west)\.?)?` +
		String.raw`(?:\s+(?:(?:suite|ste|unit|bldg|apt)\.?\s+(?:#\s*)?|#\s*)(?:[a-z]|[a-z]*\d[a-z\d]*)(?:-[a-z\d]+)?)?$`,
	"iu",
);

function recognizableStreet(street: string, name: string) {
	return (
		street.length <= 80 &&
		streetPattern.test(street) &&
		contactText(street) !== contactText(name)
	);
}

function noticeFacts(
	storedBody: string,
	fields: Record<string, string> | null,
) {
	const [own = ""] = beforeEmailHistory(storedBody).split(/(?<!\S)>/u, 1);
	const start = fields || !/[\r\n]/.test(own) ? "(?<!\\S)" : "^[ \\t]*";
	const nameLabel = literal((fields?.name ?? defaultLabels.name).trim());
	const nameStart = own.search(
		new RegExp(`${start}${nameLabel}[ \\t]*:`, "imu"),
	);
	if (nameStart < 0) return;
	const [contactBlock = ""] = own
		.slice(nameStart)
		.split(/(?<!\S)Received[ \t]*:/iu, 1);
	const [contactLine = ""] = contactBlock.split(/[\r\n]/, 1);
	const [namePart, firstSlot, secondSlot] = contactLine.split(" · ", 3);
	const copied = firstSlot !== undefined;
	const phoneSlot = firstSlot?.trim();
	const emailSlot =
		phoneSlot === "—" || noticePhone(phoneSlot)
			? secondSlot?.match(bareEmailSlot)?.[0]
			: undefined;
	const body = copied
		? [namePart, firstSlot, ...(emailSlot ? [emailSlot] : [])].join(" · ")
		: own.slice(0, nameStart) + contactBlock;
	const labels = new Map(
		Object.entries(fields ?? defaultLabels).map(([key, label]) => [
			label.trim().toLowerCase(),
			key,
		]),
	);
	const alternatives = [...labels.keys()]
		.sort((a, b) => b.length - a.length)
		.map(literal)
		.join("|");
	const matches = [
		...body.matchAll(
			new RegExp(
				`${copied ? "(?<!\\S)" : start}(${alternatives})[ \\t]*:`,
				"gimu",
			),
		),
	];
	const facts = new Map<string, string>();
	let combinedAddress: { street_address: string; city: string } | undefined;
	let end = 0;
	for (const [i, match] of matches.entries()) {
		const key = labels.get(match[1]?.toLowerCase() ?? "");
		if (!key || facts.has(key)) return;
		const offset = match.index + match[0].length;
		const [line = ""] = body
			.slice(offset, matches[i + 1]?.index)
			.split(/[\r\n]/, 1);
		const [value = "", extraPart] = line.split(slotSeparator, 2);
		facts.set(key, value.trim());
		end = offset + line.length;
		if (key === "name" && extraPart !== undefined) {
			const extra = extraPart.trimStart();
			const email = extra.match(/^([^\s@]+@[^\s@]+)(?=\s|$)/)?.[1];
			const phone = extra.match(phonePrefix)?.[0];
			const contact = email ? "email" : phone ? "phone" : undefined;
			const contactValue = email ?? phone ?? "";
			if (contact) {
				if (facts.has(contact)) return;
				facts.set(contact, contactValue);
			}
			const [, streetAddress, city] =
				extra
					.slice(contactValue.length)
					.match(
						/^\s*(?:—\s*)?Address[ \t]*:\s*(\d[^,\r\n]+),\s*(\p{L}[\p{L}\p{M} .’'-]*),\s*[a-z]{2}\s+\d{5}(?:-\d{4})?(?=\s|$)/iu,
					) ?? [];
			if (streetAddress && city) {
				combinedAddress = {
					street_address: streetAddress.trim(),
					city: city.trim(),
				};
			}
		}
	}
	const name = facts.get("name");
	if (!name || (fields?.request && !facts.get("request"))) return;
	const email = (facts.get("email") ?? emailSlot?.trim())?.toLowerCase();
	const phone = noticePhone(facts.get("phone"));
	const labeledStreet = facts.get("street_address");
	const labeledCity = facts.get("city");
	const street_address = combinedAddress?.street_address ?? labeledStreet;
	const city = combinedAddress?.city ?? labeledCity;
	const address =
		street_address &&
		city &&
		recognizableStreet(street_address, name) &&
		(!labeledStreet ||
			contactText(labeledStreet) === contactText(street_address)) &&
		(!labeledCity || contactText(labeledCity) === contactText(city))
			? { street_address, city }
			: undefined;
	return {
		prospect: {
			kind: "person" as const,
			name,
			...(email && { email }),
			...(phone && { phone }),
			...address,
		},
		evidence: body.slice(matches[0]?.index, end).trim(),
	};
}

const parseReconcile = (body: JsonObject) =>
	fit(
		body,
		{
			idempotency_key: isUuid,
			activity_id: isUuid,
			dry_run: optional(isBoolean),
		},
		["idempotency_key", "activity_id"],
	);
type Reconcile = Exclude<ReturnType<typeof parseReconcile>, Refusal>;

async function storedNotice(tx: Transaction<DB>, activity_id: string) {
	const {
		rows: [stored],
	} = await sql<{
		message_id: string | null;
		body: string;
		fields: Record<string, string> | null;
	}>`
		select e.message_id, e.body, source.fields
		from email e
		join email_mailbox m on m.activity_id = e.activity_id
		join app_user u on u.id = m.user_id and u.is_account_partner
		cross join lateral (
			select fields from lead_source_sender
			where lower(address) = e.sender or domain = split_part(e.sender, '@', 2)
			order by (address is not null) desc limit 1
		) source
		where e.activity_id = ${activity_id} and u.id = ${ACTING_USER}
	`.execute(tx);
	return stored;
}

async function pendingFilings(
	tx: Transaction<DB>,
	activity_id: string,
	lockRows: boolean,
) {
	const { rows } = await sql<{ id: string }>`
		select id from proposal where activity_id = ${activity_id} and status = 'pending'
		and kind in ('file_to_deal', 'possible_new_deal') order by id ${lockRows ? sql`for update` : sql``}
	`.execute(tx);
	return rows.map(({ id }) => id);
}

const supersedeFilings = (tx: Transaction<DB>, filings: string[]) =>
	sql`update proposal set status = 'superseded'
		where id = any(${filings}::uuid[])`.execute(tx);

const priorIntake = (tx: Transaction<DB>, activity_id: string) =>
	tx
		.selectFrom("lead_email_source")
		.select("party_id")
		.where("activity_id", "=", activity_id)
		.executeTakeFirst();

async function reconcileEmail(tx: Transaction<DB>, request: Reconcile) {
	const { activity_id, dry_run } = request;
	const none = { eligible_emails: 0, filing_decisions: 0 };
	const stored = await storedNotice(tx, activity_id);
	if (!stored) return none;
	// Before the filing rows, as every writer that settles them does.
	if (!dry_run)
		await lockEmail(tx, stored.message_id ?? activity_id.toLowerCase());
	const filings = await pendingFilings(tx, activity_id, !dry_run);
	if (!filings.length) {
		const prior = await priorIntake(tx, activity_id);
		if (!prior || dry_run) return none;
		return { ...none, ...prior, eligible_emails: 1 };
	}
	const facts = noticeFacts(stored.body, stored.fields);
	if (!facts) return none;
	const result = await saveIntake(tx, {
		activity_id,
		message_id: stored.message_id,
		kind: "lead_source",
		preview: dry_run === true,
		...facts,
	});
	if ("error" in result) return none;
	const counts = { eligible_emails: 1, filing_decisions: filings.length };
	if (dry_run) return counts;
	await supersedeFilings(tx, filings);
	return { ...counts, party_id: result.party_id };
}

const parseStoredReport = (body: JsonObject) =>
	fit(
		body,
		{
			idempotency_key: isUuid,
			activity_id: isUuid,
			// Names the prospect this contact is; null says it is none of them.
			candidate_id: clearable(isUuid),
		},
		["idempotency_key", "activity_id"],
	);
type StoredReport = Exclude<ReturnType<typeof parseStoredReport>, Refusal>;

async function takeStoredReport(
	tx: Transaction<DB>,
	{ activity_id, candidate_id }: StoredReport,
) {
	const stored = await storedNotice(tx, activity_id);
	const facts = stored && noticeFacts(stored.body, stored.fields);
	const report = facts && leadReport(stored.body, facts.prospect.name);
	if (!report)
		throw new SaveRefusal(
			new Refusal(404, "not_found", {
				hint: "Choose a stored lead report from this partner's mailbox.",
			}),
		);
	await lockEmail(tx, stored.message_id ?? activity_id.toLowerCase());
	const prior = await priorIntake(tx, activity_id);
	const filings = await pendingFilings(tx, activity_id, true);
	const result = await saveIntake(tx, {
		activity_id,
		message_id: stored.message_id,
		kind: "lead_source",
		preview: false,
		...facts,
	});
	if ("error" in result) return result;
	if (candidate_id || (candidate_id === undefined && !prior))
		await settleCandidate(tx, report.name, result.party_id, candidate_id);
	await supersedeFilings(tx, filings);
	return result;
}

const withoutInitials = (name: RawBuilder<unknown>) =>
	sql`lower(regexp_replace(${name}, '\\s+\\S\\.?(?=\\s)', '', 'g'))`;

// Refusing here rolls the intake back, so an unreviewed prospect never gains a silent twin.
// A shared phone can reach someone else's lead, so only a lead of the same name takes the prospect.
async function settleCandidate(
	tx: Transaction<DB>,
	name: string,
	party_id: string | null,
	candidate_id: string | undefined,
) {
	const { rows } = await sql<{
		id: string;
		linked: boolean;
		same_name: boolean;
	}>`
		select c.id, c.name, c.city, c.state, c.status = 'promoted' as linked,
			${withoutInitials(sql.ref("p.name"))} = ${withoutInitials(sql.ref("c.name"))} as same_name
		from candidate c join party p on p.id = ${party_id}
		where ${withoutInitials(sql.ref("c.name"))} = ${withoutInitials(sql`${name}::text`)}
			and (c.status = 'unreviewed' or c.promoted_party_id = p.id)
		order by c.id limit 20 for update of c
	`.execute(tx);
	const chosen = rows.find(({ id }) => id === candidate_id?.toLowerCase());
	if (chosen?.linked || (!candidate_id && rows.every(({ linked }) => linked)))
		return;
	if (!chosen?.same_name)
		throw new SaveRefusal(
			new Refusal(409, "needs_disambiguation", {
				candidates: rows.map(
					({ linked, same_name, ...candidate }) => candidate,
				),
			}),
		);
	await setCandidateStatus(tx, {
		id: chosen.id,
		status: "promoted",
		promotedPartyId: party_id,
	});
}

leadEmailIntake.post("/leads/email-reconcile", async (c) => {
	const stamp = c.get("stamp");
	if (stamp.job !== "mail_capture" || !stamp.for_user)
		return refuse(c, new Refusal(403, "unknown_job"));
	const body: unknown = await c.req.json().catch(() => undefined);
	if (!isArguments(body)) return refuse(c, new Refusal(400, "invalid_json"));
	const request = parseReconcile(body);
	if (request instanceof Refusal) return refuse(c, request);
	if (!request.dry_run)
		return answerNextSave(
			c,
			"lead-email-reconcile",
			() => request,
			reconcileEmail,
		);
	const database = c.env.DATABASE;
	if (!database) return refuse(c, new Refusal(503, "database_unavailable"));
	try {
		return c.json(
			await nextTransaction(database.connectionString, "read", async (tx) => {
				await stampNextSave(tx, stamp);
				return reconcileEmail(tx, request);
			}),
		);
	} catch (error) {
		return refuse(
			c,
			error instanceof SaveRefusal
				? error.refusal
				: new Refusal(503, "database_unavailable"),
		);
	}
});
