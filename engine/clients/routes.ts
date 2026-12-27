import { type Context, Hono } from "hono";
import {
	CLIENT_CHECK_IN_PARAM,
	CLIENT_CHECK_IN_SORTS,
	CLIENT_DEAL_OWNERS_PARAM,
	CLIENT_SORTS,
	type ClientQuery,
	type Dataset,
	DIRECTORY_CONTRACTS,
	DIRECTORY_DETAIL_CONTRACTS,
	type DirectoryQuery,
	PAGE_SIZE,
	PARTNERS,
	PIPELINES,
	VENDOR_SORTS,
	type VendorQuery,
} from "../../shared/directory.ts";
import { Refusal, refuse } from "../answer.ts";
import { nextPartnerRead } from "../next-connection.ts";
import type { DatabaseEnv } from "../reader.ts";
import { isOneOf } from "../request-shape.ts";
import { UUID } from "../uuid.ts";
import {
	readNextVendor,
	readNextVendorList,
	VENDOR_DETAIL_CONTRACTS,
} from "../vendors/read.ts";
import {
	BusinessRefusal,
	invalid,
	readNextAccountCounts,
	readNextClient,
	readNextClientList,
	readPracticeTypes,
	refusalOf,
	type Stamp,
} from "./read.ts";

const SHARED_FIELDS = [
	"contract",
	"viewer",
	"scope",
	"q",
	"sort",
	"page",
	"owner",
];
const CLIENT_FILTER_FIELDS = ["status", "type", "pipeline", "practice_type"];
const LIST_FIELDS = {
	clients: [
		...SHARED_FIELDS,
		...CLIENT_FILTER_FIELDS,
		"national_account",
		"tiles",
		CLIENT_CHECK_IN_PARAM,
		CLIENT_DEAL_OWNERS_PARAM,
	],
	vendors: [
		...SHARED_FIELDS,
		"category",
		"stage",
		"disposition",
		"territory",
		"quiet",
		"no_category",
		"markets",
	],
};
const RECORD_FIELDS = ["viewer", "contract", "cross_roles"];
const SCOPES = ["team", "mine"] as const;
const OWNERS = ["all", ...PARTNERS] as const;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const PAGE = /^[1-9][0-9]{0,3}$/;
const MAX_PAGE = 200;
const MAX_SEARCH = 80;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the old refusal of control characters
const CONTROL = /[\u0000-\u001f\u007f]/;

function checkFields(
	params: URLSearchParams,
	allowed: string[],
	viewer: string,
) {
	for (const key of params.keys())
		if (!allowed.includes(key))
			throw invalid({ parameter: key, reason: "unsupported" });
	// `viewer` is a label a bookmark may carry, never a selector.
	if (params.has("viewer") && params.get("viewer") !== viewer)
		throw new BusinessRefusal({ error: "AUTHORIZATION_REFUSED" });
}

function oneOf<T extends string, F>(
	params: URLSearchParams,
	key: string,
	allowed: readonly T[],
	fallback: F,
): T | F {
	const given = params.get(key);
	if (!given) return fallback;
	if (!isOneOf(allowed, given))
		throw invalid({ parameter: key, reason: "unsupported_value" });
	return given;
}

function slug(params: URLSearchParams, key: string) {
	const given = params.get(key);
	if (!given || given === "any") return null;
	if (!SLUG.test(given)) throw invalid({ parameter: key, reason: "malformed" });
	return given;
}

function search(params: URLSearchParams) {
	const q = params.get("q")?.trim();
	if (!q) return null;
	if (q.length > MAX_SEARCH)
		throw invalid({ parameter: "q", reason: "too_long", limit: MAX_SEARCH });
	if (CONTROL.test(q)) throw invalid({ parameter: "q", reason: "malformed" });
	return q;
}

function page(params: URLSearchParams) {
	const given = params.get("page");
	if (!given) return 1;
	if (!PAGE.test(given))
		throw invalid({ parameter: "page", reason: "malformed" });
	if (Number(given) > MAX_PAGE)
		throw invalid({
			parameter: "page",
			reason: "out_of_bounds",
			limit: MAX_PAGE,
		});
	return Number(given);
}

// Unlike the search, a territory is not trimmed and is refused without a reason.
function territory(params: URLSearchParams) {
	const given = params.get("territory") ?? "";
	if (given.length > MAX_SEARCH || CONTROL.test(given))
		throw invalid({ parameter: "territory" });
	return given || null;
}

const directoryFilters = (params: URLSearchParams) => ({
	scope: oneOf(params, "scope", SCOPES, "team"),
	q: search(params),
	owner: oneOf(params, "owner", OWNERS, "all"),
});

function listQuery<D extends Dataset, Sort extends string>(
	dataset: D,
	params: URLSearchParams,
	viewer: string,
	sorts: readonly ("name" | Sort)[],
	defaultSort: "name" | Sort = "name",
): DirectoryQuery<D, "name" | Sort> {
	checkFields(params, LIST_FIELDS[dataset], viewer);
	const contract = oneOf(params, "contract", DIRECTORY_CONTRACTS, null);
	return {
		dataset,
		...(contract ? { contract } : {}),
		...directoryFilters(params),
		territory: territory(params),
		sort: oneOf(params, "sort", sorts, defaultSort),
		page: page(params),
		page_size: PAGE_SIZE,
	};
}

// An empty value asks for clients with no practice type.
function practiceType(params: URLSearchParams) {
	const given = params.get("practice_type");
	if (given === null) return {};
	if (given.length > MAX_SEARCH || CONTROL.test(given))
		throw invalid({ parameter: "practice_type", reason: "malformed" });
	return { practice_type: given.trim() };
}

function nationalAccount(params: URLSearchParams) {
	const given = params.get("national_account");
	if (given === null) return {};
	if (given !== "any" && !UUID.test(given))
		throw invalid({ parameter: "national_account", reason: "malformed" });
	return { national_account: given.toLowerCase() };
}

const clientFilters = (params: URLSearchParams) => ({
	status: slug(params, "status"),
	type: slug(params, "type"),
	pipeline: oneOf(params, "pipeline", PIPELINES, "any"),
	...practiceType(params),
});

// Absent unless asked, so an unfiltered list keeps its old echo.
function clientQuery(params: URLSearchParams, viewer: string): ClientQuery {
	const query = listQuery("clients", params, viewer, CLIENT_SORTS);
	const checkIn = oneOf(params, CLIENT_CHECK_IN_PARAM, ["1"], null);
	if (!checkIn && CLIENT_CHECK_IN_SORTS.some((sort) => sort === query.sort))
		throw invalid({ parameter: "sort", reason: "unsupported_value" });
	return {
		...query,
		...clientFilters(params),
		...nationalAccount(params),
		...(oneOf(params, "tiles", ["true"], null) && { tiles: true }),
		...(checkIn && { check_in: true }),
		...(oneOf(params, CLIENT_DEAL_OWNERS_PARAM, ["1"], null) && {
			deal_owners: true,
		}),
	};
}

const vendorQuery = (params: URLSearchParams, viewer: string): VendorQuery => ({
	...listQuery("vendors", params, viewer, VENDOR_SORTS, "relationship"),
	category: slug(params, "category"),
	stage: slug(params, "stage"),
	disposition: slug(params, "disposition"),
	// Absent unless asked, so an unfiltered list keeps its old echo.
	...(oneOf(params, "quiet", ["true"], null) && { quiet: true }),
	...(noCategory(params) && { no_category: true }),
	...(oneOf(params, "markets", ["true"], null) && { markets: true }),
});

function noCategory(params: URLSearchParams) {
	const asked = oneOf(params, "no_category", ["true"], null) !== null;
	if (asked && params.has("category"))
		throw invalid({ parameter: "no_category", reason: "unsupported" });
	return asked;
}

// The old door's correlation id: the caller's own, if it is a UUID.
function stampOf(c: Context<DatabaseEnv>): Stamp {
	const given = c.req.header("x-correlation-id")?.trim();
	return {
		observedAt: new Date(),
		correlationId:
			given && UUID.test(given) ? given.toLowerCase() : crypto.randomUUID(),
	};
}

type NextReader = Parameters<typeof readNextClient>[0];
type NextRead = (
	db: NextReader,
	stamp: Stamp,
	viewerId: string | undefined,
) => Promise<object>;

// The old door checked its database, then the query, then the partner.
async function answer(
	c: Context<DatabaseEnv>,
	parse: (params: URLSearchParams, viewer: string) => NextRead,
) {
	const viewer = c.get("partner").slug;
	const database = c.env.DATABASE;
	try {
		if (!database)
			throw new BusinessRefusal({ error: "DEPENDENCY_UNAVAILABLE" });
		const read = parse(new URL(c.req.url).searchParams, viewer);
		if (!isOneOf(PARTNERS, viewer))
			throw new BusinessRefusal({ error: "AUTHORIZATION_REFUSED" });
		const stamp = stampOf(c);
		const result = await nextPartnerRead(
			database.connectionString,
			viewer,
			(db, id) => read(db, stamp, id),
		);
		return result instanceof Refusal
			? refuse(c, result, stamp.correlationId)
			: c.json(result);
	} catch (error) {
		const refusal = refusalOf(error);
		return c.json(refusal.body, refusal.status);
	}
}

export const directory = new Hono<DatabaseEnv>();

directory.get("/clients/practice-types", (c) =>
	answer(c, (params, viewer) => {
		checkFields(params, [], viewer);
		return readPracticeTypes;
	}),
);

directory.get("/clients/account-counts", (c) =>
	answer(c, (params, viewer) => {
		checkFields(
			params,
			["viewer", "scope", "q", "owner", ...CLIENT_FILTER_FIELDS],
			viewer,
		);
		const filters = { ...directoryFilters(params), ...clientFilters(params) };
		return (db, _stamp, viewerId) =>
			readNextAccountCounts(db, viewer, filters, viewerId);
	}),
);

directory.get("/clients", (c) =>
	answer(c, (params, viewer) => {
		const query = clientQuery(params, viewer);
		return (db, stamp) => readNextClientList(db, viewer, query, stamp);
	}),
);
type RecordRead<Version> = (
	db: NextReader,
	viewer: string,
	id: string,
	contract: Version | null,
	stamp: Stamp,
	viewerId: string | undefined,
	crossRoles: boolean,
	historyPage: number | null,
) => Promise<object>;

async function record<Version extends string>(
	c: Context<DatabaseEnv>,
	id: string,
	contracts: readonly Version[],
	read: RecordRead<Version>,
	vendor = false,
) {
	if (!UUID.test(id) && !id.startsWith("C-") && !id.startsWith("V-"))
		return c.json({ error: "not_found" }, 404);
	return answer(c, (params, viewer) => {
		checkFields(
			params,
			vendor ? [...RECORD_FIELDS, "history_page"] : RECORD_FIELDS,
			viewer,
		);
		const contract = oneOf(params, "contract", contracts, null);
		const crossRoles = oneOf(params, "cross_roles", ["true"], null) !== null;
		const history = params.get("history_page");
		const historyPage = history === null ? null : Number(history);
		if (
			history !== null &&
			(!/^[1-9][0-9]*$/.test(history) || !Number.isSafeInteger(historyPage))
		)
			throw invalid({ parameter: "history_page", reason: "malformed" });
		return (db, stamp, viewerId) =>
			read(db, viewer, id, contract, stamp, viewerId, crossRoles, historyPage);
	});
}

// Values are decoded, so only the pattern keeps an encoded id from passing as a UUID.
const UUID_SEGMENT = "[0-9A-Fa-f-]+";

directory.get(`/clients/:id{(?:${UUID_SEGMENT}|C-[^/]+)}`, (c) =>
	record(c, c.req.param("id"), DIRECTORY_DETAIL_CONTRACTS, readNextClient),
);
directory.get("/vendors", (c) =>
	answer(c, (params, viewer) => {
		const query = vendorQuery(params, viewer);
		return (db, stamp, viewerId) =>
			readNextVendorList(db, viewer, query, stamp, viewerId);
	}),
);
directory.get(`/vendors/:id{(?:${UUID_SEGMENT}|V-[^/]+)}`, (c) =>
	record(c, c.req.param("id"), VENDOR_DETAIL_CONTRACTS, readNextVendor, true),
);
