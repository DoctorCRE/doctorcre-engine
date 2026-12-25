import { z } from "zod";
import {
	commandBase,
	commandReceipt,
	contexts,
	day,
	fact,
	named,
	partner,
	recordId,
	version,
} from "./relationships-core.ts";
import {
	type ActiveAsk,
	type ActivePermission,
	type AskCommand,
	type AskReceipt,
	type AskResponseCommand,
	type AskResponseReceipt,
	askAnswers,
	askBases,
	askResponses,
	type Connector,
	type FirmSummary,
	type Handoff,
	type IntroBody,
	type IntroBook,
	type IntroBookQuery,
	type IntroBookRow,
	introStates,
	type NamePermissionEndCommand,
	permissionChannels,
	permissionEnds,
	type RouteOption,
} from "./relationships-intro-wire.ts";

export * from "./relationships-intro-wire.ts";

const count = z.int().nonnegative();
const basis = z.enum(askBases);
export const routeBasis = basis.exclude(["roster"]);
const channel = z.enum(permissionChannels);
const targetKind = z.enum(contexts).exclude(["deal"]);
const firmSummary = z.object({
	people: count,
	known_firms: count,
	uncertain: count,
}) satisfies z.ZodType<FirmSummary>;

export const introBookQuery = z.strictObject({
	view: z.literal("intro"),
	mode: z.literal("targets"),
	q: z.string().trim().min(1).optional(),
	kind: targetKind.optional(),
	owner: partner.optional(),
	cursor: z.string().min(1).optional(),
}) satisfies z.ZodType<IntroBookQuery>;

const introBookRow = z.object({
	target: named,
	kind: targetKind,
	owner: partner.nullable(),
	state: z.enum(introStates),
	sentence: z.string(),
	firms: firmSummary,
}) satisfies z.ZodType<IntroBookRow>;
export const introBook = z.object({
	view: z.literal("intro"),
	mode: z.literal("targets"),
	groups: z.array(
		z.object({
			state: z.enum(introStates),
			count,
			rows: z.array(introBookRow),
		}),
	),
	total: count,
	next_cursor: z.string().nullable(),
}) satisfies z.ZodType<IntroBook>;

const activeAsk = z.object({
	id: recordId,
	connector: named,
	target: named,
	basis,
	requested_by: partner,
	assigned_to: partner,
	asked_on: day,
	next_step_id: recordId,
	can_answer: z.boolean(),
	version,
}) satisfies z.ZodType<ActiveAsk>;

const activePermission = z.object({
	id: recordId,
	connector: named,
	target: named,
	granted_to: partner,
	channel,
	granted_on: day,
	expires_on: day,
	can_end: z.boolean(),
	version,
}) satisfies z.ZodType<ActivePermission>;

const handoff = z.object({
	assigned_to: z.object({ user_id: recordId, partner }),
	basis,
	party_link_id: recordId.nullable(),
	label: z.string(),
	blocked: z.string().nullable(),
	version,
}) satisfies z.ZodType<Handoff>;

const connector = z.object({
	connector: named,
	firms: z.array(named),
	facts: z.array(fact),
	limit: z.string().nullable(),
	handoff,
	open_ask: activeAsk.nullable(),
	last_answer: z
		.object({
			ask_id: recordId,
			response: z.enum(askResponses),
			on: day,
			partner,
		})
		.nullable(),
}) satisfies z.ZodType<Connector>;

const routeOption = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("direct"),
		partner,
		facts: z.array(fact),
		limit: z.string().nullable(),
		first_sentence: z.string(),
	}),
	connector.extend({
		kind: z.literal("connector"),
		offered_to: partner.nullable(),
		permission: activePermission.nullable(),
		first_sentence: z.string(),
	}),
]) satisfies z.ZodType<RouteOption>;

export const introBody = z.object({
	target: named.extend({
		firms: z.array(named),
		owner: partner.nullable(),
	}),
	firms: firmSummary,
	shown: z.array(routeOption).max(3),
	rest: z.array(routeOption),
	someone_to_ask: z.array(connector),
	open_asks: z.array(activeAsk),
	permissions: z.array(activePermission),
}) satisfies z.ZodType<IntroBody>;

export const askCommand = z
	.strictObject({
		...commandBase,
		connector_party_id: recordId,
		target_party_id: recordId,
		assigned_to_user_id: recordId,
		basis,
		party_link_id: recordId.optional(),
	})
	.refine(
		({ connector_party_id, target_party_id }) =>
			connector_party_id.toLowerCase() !== target_party_id.toLowerCase(),
		"A connector introduces someone else.",
	) satisfies z.ZodType<AskCommand>;
export const askReceipt = commandReceipt.extend({
	ask_id: recordId,
	next_step_id: recordId,
}) satisfies z.ZodType<AskReceipt>;

export const askResponseCommand = z.discriminatedUnion("response", [
	z.strictObject({
		...commandBase,
		response: z.literal("use_my_name"),
		channel,
		expires_on: day.optional(),
	}),
	z.strictObject({
		...commandBase,
		response: z.enum(askAnswers).exclude(["use_my_name"]),
	}),
]) satisfies z.ZodType<AskResponseCommand>;
export const askResponseReceipt = commandReceipt.extend({
	permission_id: recordId.optional(),
}) satisfies z.ZodType<AskResponseReceipt>;

export const namePermissionEndCommand = z.strictObject({
	...commandBase,
	as: z.enum(permissionEnds),
}) satisfies z.ZodType<NamePermissionEndCommand>;
