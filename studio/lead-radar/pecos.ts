import { z } from "zod";
import { csvRecords } from "../../shared/csv.ts";
import type {
	LeadPlayCategory,
	LeadRadarItem,
} from "../../shared/lead-management-wire.ts";
import { territory } from "./nppes.ts";

export const PECOS_SOURCE_ID = "pecos-quarterly";
const CMS_ORIGIN = "https://data.cms.gov";
const ENROLLMENT = "Medicare Fee-For-Service Public Provider Enrollment";
const REASSIGNMENT = "Revalidation Reassignment List";
const PAGE_SIZE = 5000;
const PAGE_LIMIT = 400;
const STATES = ["FL", "AL"];

const catalogSchema = z.object({
	dataset: z.array(
		z.object({
			title: z.string(),
			modified: z.string().optional(),
			distribution: z
				.array(
					z.object({
						format: z.string().optional(),
						accessURL: z.string().optional(),
						resourcesAPI: z.string().optional(),
						modified: z.string().optional(),
						description: z.string().optional(),
					}),
				)
				.optional(),
		}),
	),
});
const rowsSchema = z.array(
	z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
);
const resourcesSchema = z.object({
	data: z.array(z.object({ name: z.string(), downloadURL: z.string() })),
});

type Catalog = z.infer<typeof catalogSchema>;
type Row = z.infer<typeof rowsSchema>[number];
type Release = {
	url: string;
	modified: string;
	key: string;
	resources: string | undefined;
	latest: boolean;
};
type Enrollment = {
	id: string;
	npi: string;
	pac: string;
	providerType: "1" | "2";
	name: string;
	state: string;
	location: { zip: string; city: string | null; state: string } | null;
};
type Reassignment = {
	npi: string;
	group: string;
	groupEnrollment: string;
	name: string;
	state: string;
};

function cmsUrl(address: string) {
	const url = URL.parse(address, CMS_ORIGIN);
	if (url?.origin !== CMS_ORIGIN || url.username || url.password)
		throw new Error("pecos_host_refused");
	return url;
}

async function cmsFetch(fetcher: typeof fetch, url: URL) {
	const init = {
		credentials: "omit",
		redirect: "manual",
		signal: AbortSignal.timeout(60_000),
	} satisfies RequestInit & { credentials: "omit" };
	const response = await fetcher(url, init);
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`pecos_download_failed ${response.status}`);
	}
	return response;
}

function releases(catalog: Catalog, title: string) {
	const entries = catalog.dataset.filter(
		(entry) => entry.title === title || entry.title.startsWith(`${title} :`),
	);
	const releases = new Map<string, Release>();
	for (const entry of entries) {
		for (const d of entry.distribution ?? []) {
			const modified = d.modified ?? entry.modified ?? "";
			if (
				d.format?.toUpperCase() !== "API" ||
				!d.accessURL ||
				!Number.isFinite(Date.parse(modified))
			)
				continue;
			const key = /:\s*(\d{4}-\d{2}-\d{2})$/.exec(entry.title)?.[1] ?? modified;
			const release = {
				url: d.accessURL,
				modified,
				key,
				resources: d.resourcesAPI,
				latest: d.description === "latest",
			};
			const other = releases.get(key);
			if (!other || (release.latest && !other.latest))
				releases.set(key, release);
		}
	}
	const [newest, previous] = [...releases.values()].sort(
		(a, b) => Date.parse(b.key) - Date.parse(a.key),
	);
	if (!newest) throw new Error("pecos_dataset_missing");
	return { newest, previous };
}

function field(row: Row, ...columns: string[]) {
	for (const column of columns) {
		if (Object.hasOwn(row, column)) return String(row[column] ?? "").trim();
	}
	throw new Error("pecos_columns_changed");
}

async function readPages(
	fetcher: typeof fetch,
	release: Release,
	stateColumn: string,
	readRow: (row: Row, state: string) => void,
) {
	const url = cmsUrl(release.url);
	if (!/^\/data-api\/v1\/dataset\/[\w-]+\/data$/.test(url.pathname))
		throw new Error("pecos_host_refused");
	let pages = 0;
	for (const state of STATES) {
		for (let offset = 0; ; offset += PAGE_SIZE) {
			if (pages === PAGE_LIMIT) throw new Error("pecos_page_limit");
			pages++;
			url.search = new URLSearchParams({
				[`filter[${stateColumn}]`]: state,
				size: String(PAGE_SIZE),
				offset: String(offset),
			}).toString();
			const parsed = rowsSchema.safeParse(
				await (await cmsFetch(fetcher, url)).json(),
			);
			if (!parsed.success) throw new Error("pecos_columns_changed");
			for (const row of parsed.data) readRow(row, state);
			if (parsed.data.length < PAGE_SIZE) break;
		}
	}
}

async function addressFile(fetcher: typeof fetch, address: string) {
	const metadata = resourcesSchema.safeParse(
		await (await cmsFetch(fetcher, cmsUrl(address))).json(),
	);
	const download = metadata.data?.data.find(({ name }) =>
		/\b(?:address|practice location) sub-file\b/i.test(name),
	)?.downloadURL;
	if (!download) throw new Error("pecos_columns_changed");
	const response = await cmsFetch(fetcher, cmsUrl(download));
	const addresses = new Map<string, NonNullable<Enrollment["location"]>>();
	for (const f of csvRecords(await response.text(), [
		["ENRLMT_ID"],
		["STATE_CD"],
		["ZIP_CD"],
		["CITY_NAME"],
	])) {
		const id = f("ENRLMT_ID");
		const state = f("STATE_CD");
		const zip = f("ZIP_CD")?.slice(0, 5);
		if (id && state && zip && territory(state, zip) && !addresses.has(id))
			addresses.set(id, { city: f("CITY_NAME"), state, zip });
	}
	return addresses;
}

async function readEnrollments(fetcher: typeof fetch, release: Release) {
	const enrollments = new Map<string, Enrollment>();
	let needsAddresses = false;
	await readPages(fetcher, release, "STATE_CD", (row) => {
		const id = field(row, "ENRLMT_ID", "Enrollment ID");
		const npi = field(row, "NPI");
		const organization = field(row, "ORG_NAME", "Organization Name");
		const state = field(row, "STATE_CD", "State Code");
		const name =
			organization ||
			[
				field(row, "FIRST_NAME", "First Name"),
				field(row, "LAST_NAME", "Last Name"),
			]
				.filter(Boolean)
				.join(" ");
		const zip = (row.ZIP_CD ?? row["Practice Location ZIP"])
			?.toString()
			.trim()
			.slice(0, 5);
		needsAddresses ||= zip === undefined;
		const location =
			zip && territory(state, zip)
				? { zip, state, city: String(row.CITY_NAME ?? "").trim() || null }
				: null;
		const pac = String(row.PECOS_ASCT_CNTL_ID ?? "").trim();
		if (
			id &&
			/^\d{10}$/.test(npi) &&
			name &&
			STATES.includes(state) &&
			(!enrollments.has(id) || location)
		) {
			enrollments.set(id, {
				id,
				npi,
				pac,
				name,
				state,
				providerType: organization ? "2" : "1",
				location,
			});
		}
	});
	if (needsAddresses) {
		if (!release.resources) throw new Error("pecos_columns_changed");
		const addresses = await addressFile(fetcher, release.resources).catch(
			(error: unknown) => {
				if (error instanceof Error && error.message === "invalid_csv")
					throw new Error("pecos_columns_changed");
				throw error;
			},
		);
		for (const enrollment of enrollments.values())
			enrollment.location ??= addresses.get(enrollment.id) ?? null;
	}
	return enrollments;
}

function reassignmentKey({ npi, group }: Reassignment) {
	return `${npi}:${group}`;
}

async function readReassignments(fetcher: typeof fetch, release: Release) {
	const reassignments = new Map<string, Reassignment>();
	await readPages(fetcher, release, "Individual State Code", (row) => {
		const npi = field(row, "Individual NPI", "NPI");
		const group = field(row, "Group PAC ID", "Group ID");
		const state = field(row, "Individual State Code", "STATE_CD");
		const name = [
			field(row, "Individual First Name", "FIRST_NAME"),
			field(row, "Individual Last Name", "LAST_NAME"),
		]
			.filter(Boolean)
			.join(" ");
		const groupEnrollment = String(row["Group Enrollment ID"] ?? "").trim();
		if (!/^\d{10}$/.test(npi) || !group || !name || !STATES.includes(state))
			return;
		const rowData = { npi, group, groupEnrollment, name, state };
		reassignments.set(reassignmentKey(rowData), rowData);
	});
	return reassignments;
}

function pecosItem(input: {
	sourceKey: string;
	kind: "medicare_enrollment" | "group_reassignment";
	release: Release;
	name: string;
	npi: string;
	providerType: "1" | "2";
	play: LeadPlayCategory;
	matchOnly: boolean;
	state: string;
	location: Enrollment["location"];
	groupNpi?: string | undefined;
}): LeadRadarItem {
	const {
		sourceKey,
		kind,
		release,
		name,
		npi,
		providerType,
		play,
		matchOnly,
		state,
		location,
		groupNpi,
	} = input;
	const qualification =
		kind === "medicare_enrollment"
			? "New Medicare enrollment"
			: "New Medicare group reassignment";
	return {
		source_key: sourceKey,
		source_row: {
			source: PECOS_SOURCE_ID,
			npi,
			name,
			entity_type: providerType === "2" ? "organization" : "individual",
			play_category: play,
			state: location?.state ?? state,
			city: location?.city ?? null,
			zip: location?.zip ?? null,
		},
		match_only: matchOnly,
		name,
		qualification,
		estimated_lease_on: null,
		lease_estimate_source: null,
		signals: [
			{
				signal_kind: kind,
				signal_date: new Date(release.key).toISOString().slice(0, 10),
				summary: qualification,
				source_url: cmsUrl(release.url).href,
				payload: {
					npi,
					provider_type: providerType,
					release: release.key,
					...(groupNpi ? { group_npi: groupNpi } : {}),
				},
			},
		],
	};
}

function enrollmentItems({
	current,
	previous,
	release,
	baselineOnly,
}: {
	current: Iterable<Enrollment>;
	previous: ReadonlyMap<string, Enrollment> | null;
	release: Release;
	baselineOnly: boolean;
}) {
	const items: LeadRadarItem[] = [];
	for (const record of current) {
		if (!record.location || previous?.has(record.id)) continue;
		items.push(
			pecosItem({
				sourceKey: `pecos:${record.id}`,
				kind: "medicare_enrollment",
				release,
				name: record.name,
				npi: record.npi,
				providerType: record.providerType,
				play: record.providerType === "2" ? "startup" : "associate",
				matchOnly: baselineOnly,
				state: record.state,
				location: record.location,
			}),
		);
	}
	return items;
}

function reassignmentItems({
	current,
	groups,
	priorGroups,
	release,
	baselineOnly,
}: {
	current: ReadonlyMap<string, Enrollment>;
	groups: ReadonlyMap<string, Reassignment>;
	priorGroups: ReadonlyMap<string, Reassignment> | null;
	release: Release;
	baselineOnly: boolean;
}) {
	const kept = new Map<string, NonNullable<Enrollment["location"]>>();
	const groupByPac = new Map<string, Enrollment>();
	for (const record of current.values()) {
		if (record.pac && record.providerType === "2")
			groupByPac.set(record.pac, record);
		if (record.location) kept.set(record.npi, record.location);
	}
	const items: LeadRadarItem[] = [];
	const previouslyGrouped = new Set(
		[...(priorGroups?.values() ?? [])].map(({ npi }) => npi),
	);
	for (const [key, record] of groups) {
		if (priorGroups?.has(key)) continue;
		const group =
			current.get(record.groupEnrollment) ?? groupByPac.get(record.group);
		const location = kept.get(record.npi) ?? kept.get(group?.npi ?? "") ?? null;
		items.push(
			pecosItem({
				sourceKey: `pecos-reassign:${key}`,
				kind: "group_reassignment",
				release,
				name: record.name,
				npi: record.npi,
				providerType: "1",
				play: previouslyGrouped.has(record.npi) ? "transition" : "associate",
				matchOnly: baselineOnly || !location,
				state: record.state,
				location,
				groupNpi: group?.npi,
			}),
		);
	}
	return items;
}

export async function runPecosQuarterly({
	fetcher,
	lastOkAt,
	ingest,
}: {
	fetcher: typeof fetch;
	lastOkAt: string | null;
	ingest: (items: LeadRadarItem[]) => Promise<unknown>;
}) {
	const catalog = catalogSchema.safeParse(
		await (await cmsFetch(fetcher, cmsUrl("/data.json"))).json(),
	);
	if (!catalog.success) throw new Error("pecos_dataset_missing");
	const enrollment = releases(catalog.data, ENROLLMENT);
	const reassignment = releases(catalog.data, REASSIGNMENT);
	const afterLastOk = (release: Release) =>
		!lastOkAt || Date.parse(release.modified) > Date.parse(lastOkAt);
	const newEnrollment = afterLastOk(enrollment.newest);
	const newReassignment = afterLastOk(reassignment.newest);
	if (!newEnrollment && !newReassignment) return { skipped: "no_new_release" };

	const current = await readEnrollments(fetcher, enrollment.newest);
	const previous =
		enrollment.previous && newEnrollment
			? await readEnrollments(fetcher, enrollment.previous)
			: null;
	const priorGroups =
		reassignment.previous && newReassignment
			? await readReassignments(fetcher, reassignment.previous)
			: null;
	const groups = newReassignment
		? await readReassignments(fetcher, reassignment.newest)
		: null;
	const baselineOnly = !enrollment.previous || !reassignment.previous;
	const items = [
		...(newEnrollment
			? enrollmentItems({
					current: current.values(),
					previous,
					release: enrollment.newest,
					baselineOnly,
				})
			: []),
		...(groups
			? reassignmentItems({
					current,
					groups,
					priorGroups,
					release: reassignment.newest,
					baselineOnly,
				})
			: []),
	];
	return { items: items.length, runs: await ingest(items) };
}
