import { type Context, Hono } from "hono";
import {
	CLIENT_SORTS,
	type ClientQuery,
	type Dataset,
	DIRECTORY_CONTRACTS,
	type DirectoryQuery,
	NO_DEAL_YET,
	PAGE_SIZE,
	PARTNERS,
	PIPELINES,
	VENDOR_SORTS,
	type VendorQuery,
} from "../../shared/directory.ts";
import { Refusal, refuse } from "../answer.ts";
import { nextPartnerRead } from "../next-connection.ts";
import { type DatabaseEnv, type Reader, readSnapshot } from "../reader.ts";
import { isOneOf } from "../request-shape.ts";
import { UUID } from "../uuid.ts";
import {
	readNextVendor,
	readNextVendorList,
	readVendor,
	readVendorList,
	VENDOR_DETAIL_CONTRACTS,
} from "../vendors/read.ts";
import {
	BusinessRefusal,
	invalid,
	readClient,
	readClientList,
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
const RECORD_FIELDS = ["viewer", "contract"];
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
const clientQuery = (params: URLSearchParams, viewer: string): ClientQuery => ({
	...listQuery("clients", params, viewer, CLIENT_SORTS),
	...clientFilters(params),
	...nationalAccount(params),
	...(oneOf(params, "tiles", ["true"], null) && { tiles: true }),
});

const vendorQuery = (
	params: URLSearchParams,
	viewer: string,
	defaultSort: VendorQuery["sort"],
): VendorQuery => ({
	...listQuery("vendors", params, viewer, VENDOR_SORTS, defaultSort),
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
function stampOf(c: Context<DirectoryEnv>): Stamp {
	const given = c.req.header("x-correlation-id")?.trim();
	return {
		observedAt: new Date(),
		correlationId:
			given && UUID.test(given) ? given.toLowerCase() : crypto.randomUUID(),
	};
}

type DirectoryEnv = DatabaseEnv & {
	Bindings: { DIRECTORY_READ_SCHEMA?: string };
};
type LegacyRead = (db: Reader, stamp: Stamp) => Promise<object>;
type NextReader = Parameters<typeof readNextClient>[0];
type NextRead = (
	db: NextReader,
	stamp: Stamp,
	viewerId: string | undefined,
) => Promise<object>;

// The old door checked its database, then the query, then the partner.
async function answer(
	c: Context<DirectoryEnv>,
	parse: (
		params: URLSearchParams,
		viewer: string,
	) => LegacyRead | { next: NextRead },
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
		const result =
			typeof read === "function"
				? await readSnapshot(database.connectionString, (db) => read(db, stamp))
				: await nextPartnerRead(database.connectionString, viewer, (db, id) =>
						read.next(db, stamp, id),
					);
		return result instanceof Refusal
			? refuse(c, result, stamp.correlationId)
			: c.json(result);
	} catch (error) {
		const refusal = refusalOf(error);
		return c.json(refusal.body, refusal.status);
	}
}

export const directory = new Hono<DirectoryEnv>();

directory.get("/clients/practice-types", (c) =>
	answer(c, (params, viewer) => {
		checkFields(params, [], viewer);
		return { next: readPracticeTypes };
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
		return {
			next: (db, _stamp, viewerId) =>
				readNextAccountCounts(db, viewer, filters, viewerId),
		};
	}),
);

directory.get("/clients", (c) =>
	answer(c, (params, viewer) => {
		const query = clientQuery(params, viewer);
		if (c.env.DIRECTORY_READ_SCHEMA === "next")
			return {
				next: (db, stamp) => readNextClientList(db, viewer, query, stamp),
			};
		for (const parameter of ["practice_type", "national_account", "tiles"])
			if (parameter in query)
				throw invalid({ parameter, reason: "unsupported" });
		if (query.status === NO_DEAL_YET)
			throw invalid({ parameter: "status", reason: "unsupported" });
		return (db, stamp) => readClientList(db, viewer, query, stamp);
	}),
);
type RecordRead<Db, Version> = (
	db: Db,
	viewer: string,
	id: string,
	contract: Version | null,
	stamp: Stamp,
) => Promise<object>;
type NextRecordRead<Version> = (
	...read: [
		...Parameters<RecordRead<NextReader, Version>>,
		viewerId: string | undefined,
	]
) => Promise<object>;

async function record<Version extends string>(
	c: Context<DirectoryEnv>,
	id: string,
	contracts: readonly Version[],
	read: RecordRead<Reader, Version>,
	readNext: NextRecordRead<Version>,
) {
	const next = c.env.DIRECTORY_READ_SCHEMA === "next" ? readNext : undefined;
	if (!UUID.test(id) && !(next && (id.startsWith("C-") || id.startsWith("V-"))))
		return c.json({ error: "not_found" }, 404);
	return answer(c, (params, viewer) => {
		checkFields(params, RECORD_FIELDS, viewer);
		const contract = oneOf(params, "contract", contracts, null);
		if (next)
			return {
				next: (db, stamp, viewerId) =>
					next(db, viewer, id, contract, stamp, viewerId),
			};
		return (db, stamp) => read(db, viewer, id, contract, stamp);
	});
}

// Values are decoded, so only the pattern keeps an encoded id from passing as a UUID.
const UUID_SEGMENT = "[0-9A-Fa-f-]+";

directory.get(`/clients/:id{(?:${UUID_SEGMENT}|C-[^/]+)}`, (c) =>
	record(c, c.req.param("id"), DIRECTORY_CONTRACTS, readClient, readNextClient),
);
directory.get("/vendors", (c) =>
	answer(c, (params, viewer) => {
		const next = c.env.DIRECTORY_READ_SCHEMA === "next";
		// The old list keeps its old default and echo.
		const query = vendorQuery(params, viewer, next ? "relationship" : "name");
		if (next)
			return {
				next: (db, stamp, viewerId) =>
					readNextVendorList(db, viewer, query, stamp, viewerId),
			};
		if (query.quiet)
			throw invalid({ parameter: "quiet", reason: "unsupported" });
		if (query.no_category)
			throw invalid({ parameter: "no_category", reason: "unsupported" });
		if (query.markets)
			throw invalid({ parameter: "markets", reason: "unsupported" });
		return (db, stamp) => readVendorList(db, viewer, query, stamp);
	}),
);
directory.get(`/vendors/:id{(?:${UUID_SEGMENT}|V-[^/]+)}`, (c) =>
	record(
		c,
		c.req.param("id"),
		VENDOR_DETAIL_CONTRACTS,
		readVendor,
		readNextVendor,
	),
);
