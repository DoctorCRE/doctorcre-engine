import { renderOverviewMapSvg, renderStopLocatorSvg } from "./map-svg.ts";
import {
	escapeHtml,
	h,
	type MarkupChild,
	type MarkupNode,
	renderHtmlDocument,
	trustedStylesheet,
} from "./markup.ts";
import type {
	FrozenTourPacketProjection,
	PacketFontFace,
	PacketStop,
	PacketStopMedia,
} from "./model.ts";
import {
	type FormattedFactRow,
	formatPacketClock,
	formatPacketDate,
	formatPacketOffering,
	formatPacketRouteStatus,
	formatPacketTimeZone,
	formatStopFactRows,
	formatStopHeadline,
} from "./projection.ts";
import { assertSelfContainedPacketHtml } from "./render.ts";

export type PacketPage =
	| { kind: "cover" }
	| {
			kind: "glance";
			stopStartIndex: number;
			stopEndIndex: number;
			continued: boolean;
	  }
	| {
			kind: "stop";
			stopIndex: number;
			factRows: readonly FormattedFactRow[];
			hasMoreFacts: boolean;
	  }
	| {
			kind: "stop_continuation";
			stopIndex: number;
			factRows: readonly FormattedFactRow[];
			continuationIndex: number;
	  }
	| {
			kind: "stop_photos";
			stopIndex: number;
			photos: readonly PacketStopMedia[];
			batchIndex: number;
	  }
	| {
			kind: "stop_floor_plan";
			stopIndex: number;
			floorPlan: PacketStopMedia;
			planIndex: number;
			totalPlans: number;
	  }
	| {
			kind: "sources";
			sources: readonly string[];
			continued: boolean;
			hasMoreSources: boolean;
			includeAttribution: boolean;
	  };

function truncateLabel(value: string, maxChars: number): string {
	if (value.length <= maxChars) return value;
	const slice = value.slice(0, maxChars - 1);
	const boundary = slice.lastIndexOf(" ");
	return `${(boundary > maxChars * 0.5 ? slice.slice(0, boundary) : slice).trimEnd()}…`;
}

function splitFactsByBudget(
	rows: readonly FormattedFactRow[],
	firstBudget: number,
	continuationBudget: number,
): FormattedFactRow[][] {
	if (rows.length === 0) return [[]];
	const chunks: FormattedFactRow[][] = [];
	let current: FormattedFactRow[] = [];
	let used = 0;
	let limit = firstBudget;
	for (const row of rows) {
		if (current.length > 0 && used + row.weight > limit) {
			chunks.push(current);
			current = [];
			used = 0;
			limit = continuationBudget;
		}
		current.push(row);
		used += row.weight;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

function planGlancePages(projection: FrozenTourPacketProjection): PacketPage[] {
	const stopCount = projection.stops.length;
	if (stopCount === 0) {
		return [
			{ kind: "glance", stopStartIndex: 0, stopEndIndex: 0, continued: false },
		];
	}
	const hasIssues =
		!projection.itinerary.can_finalize &&
		projection.itinerary.issues.length > 0;
	const baseCapacity =
		projection.itinerary.map.mode === "no_pin_fallback" ? 5 : 6;
	const firstCapacity = hasIssues ? 4 : baseCapacity;
	const nextCapacity = 11;

	const pages: PacketPage[] = [];
	let cursor = 0;
	while (cursor < stopCount) {
		const continued = cursor > 0;
		const end = Math.min(
			stopCount,
			cursor + (continued ? nextCapacity : firstCapacity),
		);
		pages.push({
			kind: "glance",
			stopStartIndex: cursor,
			stopEndIndex: end,
			continued,
		});
		cursor = end;
	}
	return pages;
}

function planStopPages(stop: PacketStop, stopIndex: number): PacketPage[] {
	const allFacts = formatStopFactRows(stop);
	const titlePenalty = stop.label.length > 56 ? 2 : 0;
	const accessPenalty = stop.accessNote ? 1 : 0;
	// Reserve fixed vertical room for header, photo/locator strip, and bottom ruled Tour Notes.
	const primaryBudget = Math.max(6, 11 - titlePenalty - accessPenalty);
	const factChunks = splitFactsByBudget(allFacts, primaryBudget, 20);
	const pages: PacketPage[] = [
		{
			kind: "stop",
			stopIndex,
			factRows: factChunks[0] ?? [],
			hasMoreFacts: factChunks.length > 1,
		},
	];
	for (const [offset, rows] of factChunks.slice(1).entries()) {
		if (rows.length > 0) {
			pages.push({
				kind: "stop_continuation",
				stopIndex,
				factRows: rows,
				continuationIndex: offset + 1,
			});
		}
	}
	const extraPhotos = stop.photos.slice(1);
	for (let offset = 0; offset < extraPhotos.length; offset += 2) {
		pages.push({
			kind: "stop_photos",
			stopIndex,
			photos: extraPhotos.slice(offset, offset + 2),
			batchIndex: Math.floor(offset / 2) + 1,
		});
	}
	for (const [planIndex, floorPlan] of stop.floorPlans.entries()) {
		pages.push({
			kind: "stop_floor_plan",
			stopIndex,
			floorPlan,
			planIndex: planIndex + 1,
			totalPlans: stop.floorPlans.length,
		});
	}
	return pages;
}

const SOURCES_PAGE_BUDGET = 38;
const SOURCES_SECTION_OVERHEAD = 3;
const SOURCES_CONTINUATION_NOTE_WEIGHT = 1;

function sourceLineWeight(text: string): number {
	return Math.max(1, Math.ceil(text.length / 80));
}

function sourcesRouteMeta(projection: FrozenTourPacketProjection): string[] {
	return [
		`Route status: ${formatPacketRouteStatus(projection.itinerary.route_status)}`,
		projection.itinerary.route_provider
			? `Routing provider: ${projection.itinerary.route_provider}`
			: null,
		projection.itinerary.route_map_data_version
			? `Map data version: ${projection.itinerary.route_map_data_version}`
			: null,
		`Basemap: ${projection.basemap.attribution}`,
	].filter((line): line is string => line !== null);
}

function sourcesTailWeight(projection: FrozenTourPacketProjection): number {
	const routeMeta = sourcesRouteMeta(projection);
	const routeWeight =
		SOURCES_SECTION_OVERHEAD +
		routeMeta.reduce((sum, line) => sum + sourceLineWeight(line), 0);
	const disclosureWeight = projection.brand.disclosure
		? SOURCES_SECTION_OVERHEAD +
			projection.brand.disclosure
				.split(/\r?\n/)
				.reduce(
					(sum, line) => sum + Math.max(1, Math.ceil(line.length / 85)),
					0,
				) +
			1
		: 0;
	return routeWeight + disclosureWeight + 2;
}

function splitSourcesByBudget(
	sources: readonly string[],
	pageBudget: number,
): string[][] {
	if (sources.length === 0) return [[]];
	const chunks: string[][] = [];
	let current: string[] = [];
	let used = SOURCES_SECTION_OVERHEAD;
	for (const source of sources) {
		const weight = sourceLineWeight(source);
		if (
			current.length > 0 &&
			used + weight + SOURCES_CONTINUATION_NOTE_WEIGHT > pageBudget
		) {
			chunks.push(current);
			current = [];
			used = SOURCES_SECTION_OVERHEAD;
		}
		current.push(source);
		used += weight;
	}
	if (current.length > 0) chunks.push(current);
	return chunks;
}

function planSourcesPages(
	projection: FrozenTourPacketProjection,
): PacketPage[] {
	if (projection.sources.length === 0 && !projection.brand.disclosure) {
		return [];
	}
	if (projection.sources.length === 0) {
		return [
			{
				kind: "sources",
				sources: [],
				continued: false,
				hasMoreSources: false,
				includeAttribution: true,
			},
		];
	}
	const chunks = splitSourcesByBudget(projection.sources, SOURCES_PAGE_BUDGET);
	const lastChunk = chunks[chunks.length - 1] ?? [];
	const lastChunkWeight =
		SOURCES_SECTION_OVERHEAD +
		lastChunk.reduce((sum, source) => sum + sourceLineWeight(source), 0);
	const tailFitsOnLastChunk =
		lastChunkWeight + sourcesTailWeight(projection) <= SOURCES_PAGE_BUDGET;

	const pages: PacketPage[] = chunks.map((chunk, index) => {
		const isLast = index === chunks.length - 1;
		return {
			kind: "sources",
			sources: chunk,
			continued: index > 0,
			hasMoreSources: !isLast,
			includeAttribution: isLast && tailFitsOnLastChunk,
		};
	});

	if (!tailFitsOnLastChunk) {
		pages.push({
			kind: "sources",
			sources: [],
			continued: true,
			hasMoreSources: false,
			includeAttribution: true,
		});
	}
	return pages;
}

export function planTourPacketPages(
	projection: FrozenTourPacketProjection,
): readonly PacketPage[] {
	return [
		{ kind: "cover" },
		...planGlancePages(projection),
		...projection.stops.flatMap((stop, index) => planStopPages(stop, index)),
		...planSourcesPages(projection),
	];
}

function renderFontFaceCss(fonts: readonly PacketFontFace[]): string {
	return fonts
		.map(
			(font) =>
				`@font-face { font-family: "${escapeHtml(font.family)}"; src: url("${font.dataUrl}") format("${font.format}"); font-weight: ${font.weight}; font-style: ${font.style}; font-display: block; }`,
		)
		.join("\n");
}

function renderBrandMark(projection: FrozenTourPacketProjection): MarkupNode {
	const { brand } = projection;
	if (brand.logoDataUrl) {
		return h("img", {
			class: "brand-logo",
			src: brand.logoDataUrl,
			alt: brand.name,
		});
	}
	return h("span", { class: "brand-wordmark" }, brand.name);
}

function formatStopTimeRange(stop: PacketStop): string {
	const start = formatPacketClock(
		stop.scheduledStartLocal ?? stop.appointmentLocal,
	);
	const end = formatPacketClock(stop.scheduledEndLocal);
	if (start && end) return `${start} – ${end}`;
	if (start) return start;
	return `${stop.visitMinutes} min`;
}

function renderHeaderBar(
	projection: FrozenTourPacketProjection,
	sectionTitle: string,
	badgeText?: string,
): MarkupNode {
	return h(
		"header",
		{ class: "sheet-header" },
		h("div", { class: "sheet-header-brand" }, renderBrandMark(projection)),
		h(
			"div",
			{ class: "sheet-header-title" },
			h("span", { class: "sheet-kicker" }, projection.title),
			h("span", { class: "sheet-section" }, sectionTitle),
		),
		badgeText ? h("div", { class: "sheet-header-badge" }, badgeText) : null,
	);
}

function renderFooterBar(
	projection: FrozenTourPacketProjection,
	pageNumber: number,
	totalPages: number,
): MarkupNode {
	return h(
		"footer",
		{ class: "sheet-footer" },
		h(
			"span",
			{ class: "footer-left" },
			`${projection.brand.name} · Hosted on DoctorCRE`,
		),
		h(
			"span",
			{ class: "footer-center" },
			`Prepared ${formatPacketDate(projection.generatedDate)}`,
		),
		h("span", { class: "footer-right" }, `Page ${pageNumber} of ${totalPages}`),
	);
}

function renderCoverPage(
	projection: FrozenTourPacketProjection,
	pageNumber: number,
	totalPages: number,
): MarkupNode {
	const tourDate = formatPacketDate(projection.itinerary.date);
	const timeZone = formatPacketTimeZone(projection.itinerary.time_zone);
	const routeStatus = formatPacketRouteStatus(
		projection.itinerary.route_status,
	);
	const stopSummary = `${projection.stops.length} ${projection.stops.length === 1 ? "Property Stop" : "Property Stops"}`;

	return h(
		"section",
		{ class: "packet-page packet-page--cover", "data-page-kind": "cover" },
		h("div", { class: "cover-accent-strip" }),
		h(
			"div",
			{ class: "cover-body" },
			h(
				"div",
				{ class: "cover-brand-row" },
				renderBrandMark(projection),
				h("span", { class: "cover-doc-type" }, "TOUR PACKET"),
			),
			h(
				"div",
				{ class: "cover-hero" },
				h(
					"p",
					{ class: "cover-eyebrow" },
					timeZone ? `${tourDate} · ${timeZone}` : tourDate,
				),
				h("h1", { class: "cover-title" }, projection.title),
				h(
					"div",
					{ class: "cover-pills" },
					h("span", { class: "pill pill--navy" }, stopSummary),
					h("span", { class: "pill pill--accent" }, routeStatus),
					h(
						"span",
						{ class: "pill pill--muted" },
						`${projection.itinerary.buffer_minutes} min buffer`,
					),
				),
			),
			h(
				"div",
				{ class: "cover-outline" },
				h("h2", { class: "cover-outline-heading" }, "Tour Lineup"),
				h(
					"ol",
					{ class: "cover-stop-list" },
					projection.stops
						.slice(0, 8)
						.map((stop) =>
							h(
								"li",
								null,
								h("span", { class: "cover-stop-num" }, stop.position),
								h("span", { class: "cover-stop-label" }, stop.label),
								h(
									"span",
									{ class: "cover-stop-time" },
									formatStopTimeRange(stop),
								),
							),
						),
				),
				projection.stops.length > 8
					? h(
							"p",
							{ class: "cover-more" },
							`+ ${projection.stops.length - 8} additional stops in full schedule`,
						)
					: null,
			),
			projection.brand.disclosure
				? h("p", { class: "cover-disclosure" }, projection.brand.disclosure)
				: null,
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderGlanceMapBlock(
	projection: FrozenTourPacketProjection,
	routeStatus: string,
): MarkupNode {
	const svg = renderOverviewMapSvg(
		projection.itinerary.map,
		projection.basemap,
		projection.brand,
	);
	if (!svg) {
		return h(
			"div",
			{ class: "map-fallback" },
			h(
				"div",
				{ class: "map-fallback-head" },
				h("strong", null, "Map unavailable — no verified stop destinations"),
				h("span", { class: "pill pill--muted" }, routeStatus),
			),
			h(
				"p",
				{ class: "map-fallback-copy" },
				"All stop pins are withheld until destination coordinates are reviewed. Use the numbered schedule below for tour order and addresses.",
			),
		);
	}
	const unpinned = projection.itinerary.map.pins.filter(
		(pin) => pin.destination_state !== "reviewed" || !pin.point,
	);
	const meta = [
		routeStatus,
		projection.itinerary.route_provider
			? `Provider: ${projection.itinerary.route_provider}`
			: null,
		projection.itinerary.route_map_data_version
			? `Map data: ${projection.itinerary.route_map_data_version}`
			: null,
		projection.basemap.attribution,
	]
		.filter((part): part is string => part !== null)
		.join(" · ");

	return h(
		"figure",
		{ class: "glance-map" },
		svg,
		unpinned.length > 0
			? h(
					"p",
					{ class: "map-unpinned" },
					`Unpinned stops: ${unpinned.map((pin) => `Stop ${pin.position} (${pin.reason ?? "Unverified destination"})`).join(" · ")}`,
				)
			: null,
		h("figcaption", { class: "map-caption" }, meta),
	);
}

function renderGlancePage(
	projection: FrozenTourPacketProjection,
	page: Extract<PacketPage, { kind: "glance" }>,
	pageNumber: number,
	totalPages: number,
): MarkupNode {
	const heading = page.continued
		? "Tour Day at a Glance (continued)"
		: "Tour Day at a Glance";
	const routeStatus = formatPacketRouteStatus(
		projection.itinerary.route_status,
	);
	const tourDate = formatPacketDate(projection.itinerary.date);
	const timeZone = formatPacketTimeZone(projection.itinerary.time_zone);

	const issuesBlock: MarkupChild =
		!page.continued &&
		!projection.itinerary.can_finalize &&
		projection.itinerary.issues.length > 0
			? h(
					"div",
					{ class: "glance-alert" },
					h("strong", null, "Schedule alerts"),
					h(
						"ul",
						null,
						projection.itinerary.issues
							.slice(0, 3)
							.map((issue) => h("li", null, issue.message)),
					),
				)
			: null;

	const rows = projection.stops
		.slice(page.stopStartIndex, page.stopEndIndex)
		.map((stop, offset) => {
			const absoluteIndex = page.stopStartIndex + offset;
			const leg =
				absoluteIndex > 0
					? projection.itinerary.legs[absoluteIndex - 1]
					: undefined;
			const legText = leg ? leg.label : "Start of tour";
			const legClass =
				leg?.status === "road" || leg?.status === "manual"
					? "leg-text leg-text--ok"
					: leg
						? "leg-text leg-text--warn"
						: "leg-text leg-text--start";
			return h(
				"tr",
				null,
				h(
					"td",
					{ class: "col-num" },
					h("span", { class: "stop-badge" }, stop.position),
				),
				h(
					"td",
					{ class: "col-time" },
					h("strong", null, formatStopTimeRange(stop)),
					h("span", { class: "sub" }, `${stop.visitMinutes} min visit`),
				),
				h(
					"td",
					{ class: "col-prop" },
					h("strong", null, stop.label),
					h("span", { class: "sub" }, stop.address),
				),
				h(
					"td",
					{ class: "col-terms" },
					h("strong", null, formatPacketOffering(stop.offering)),
					h("span", { class: "sub" }, formatStopHeadline(stop)),
				),
				h("td", { class: "col-leg" }, h("span", { class: legClass }, legText)),
			);
		});

	return h(
		"section",
		{ class: "packet-page", "data-page-kind": "glance" },
		renderHeaderBar(projection, heading, tourDate),
		h(
			"div",
			{ class: "sheet-body" },
			h(
				"div",
				{ class: "glance-meta" },
				h("span", null, h("strong", null, projection.stops.length), " stops"),
				h("span", null, "Status: ", h("strong", null, routeStatus)),
				h(
					"span",
					null,
					"Buffer: ",
					h("strong", null, `${projection.itinerary.buffer_minutes} min`),
				),
				timeZone
					? h("span", null, "Zone: ", h("strong", null, timeZone))
					: null,
			),
			issuesBlock,
			!page.continued ? renderGlanceMapBlock(projection, routeStatus) : null,
			h(
				"table",
				{ class: "comparison-table" },
				h(
					"thead",
					null,
					h(
						"tr",
						null,
						h("th", null, "#"),
						h("th", null, "Schedule"),
						h("th", null, "Property"),
						h("th", null, "Offering & Key Terms"),
						h("th", null, "Travel Leg"),
					),
				),
				h("tbody", null, rows),
			),
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderFactRow(row: FormattedFactRow): MarkupNode {
	if (row.state === "conflict" && row.choices) {
		return h(
			"div",
			{ class: "fact-row fact-row--conflict" },
			h("dt", null, row.label),
			h(
				"dd",
				null,
				h("span", { class: "conflict-tag" }, "Sources differ"),
				row.choices.map((choice) =>
					h(
						"div",
						{ class: "fact-choice" },
						h("strong", null, choice.value),
						choice.sources.length > 0
							? [
									" ",
									h("span", { class: "fact-cite" }, choice.sources.join("; ")),
								]
							: null,
					),
				),
			),
		);
	}
	const valueClass =
		row.state === "unknown" ? "fact-val fact-val--unknown" : "fact-val";
	return h(
		"div",
		{ class: "fact-row" },
		h("dt", null, row.label),
		h(
			"dd",
			null,
			h("span", { class: valueClass }, row.displayValue),
			row.state === "sourced" && row.sources.length > 0
				? h("span", { class: "fact-cite" }, row.sources.join("; "))
				: null,
		),
	);
}

function renderFactRows(rows: readonly FormattedFactRow[]): MarkupChild {
	if (rows.length === 0) {
		return h(
			"p",
			{ class: "facts-empty" },
			"No sourced property or public-record facts attached yet.",
		);
	}
	const grouped = new Map<FormattedFactRow["group"], FormattedFactRow[]>();
	for (const row of rows) {
		const list = grouped.get(row.group) ?? [];
		list.push(row);
		grouped.set(row.group, list);
	}
	return [...grouped.entries()].map(([group, groupRows]) =>
		h(
			"div",
			{ class: "fact-group" },
			h("h3", { class: "fact-group-title" }, group),
			h("dl", { class: "fact-grid" }, groupRows.map(renderFactRow)),
		),
	);
}

function renderStopPage(
	projection: FrozenTourPacketProjection,
	page: Extract<PacketPage, { kind: "stop" }>,
	pageNumber: number,
	totalPages: number,
): MarkupNode | null {
	const stop = projection.stops[page.stopIndex];
	if (!stop) return null;
	const incomingLeg =
		page.stopIndex > 0
			? projection.itinerary.legs[page.stopIndex - 1]
			: undefined;
	const leadPhoto = stop.photos[0];
	const photoPanel = leadPhoto
		? h(
				"figure",
				{ class: "stop-photo-box" },
				h("img", {
					class: "stop-photo-img",
					src: leadPhoto.dataUrl,
					alt: `Stop ${stop.position} property photo`,
				}),
			)
		: h(
				"div",
				{ class: "stop-photo-missing" },
				h("div", { class: "photo-missing-icon" }, "NO PHOTO"),
				h("strong", null, "Photo unavailable"),
				h("span", null, "No approved tour photo on file for this stop."),
			);

	const locatorSvg = renderStopLocatorSvg(
		stop,
		projection.itinerary.map,
		projection.basemap,
		projection.brand,
	);
	const locatorPanel = locatorSvg
		? h("div", { class: "stop-locator-box" }, locatorSvg)
		: h(
				"div",
				{ class: "stop-locator-missing" },
				h("strong", null, "Unverified destination"),
				h(
					"span",
					null,
					"Map pin withheld until entrance coordinates are reviewed.",
				),
			);

	const windowParts = [
		stop.opensAt
			? `Opens ${formatPacketClock(stop.opensAt) ?? stop.opensAt}`
			: null,
		stop.closesAt
			? `Closes ${formatPacketClock(stop.closesAt) ?? stop.closesAt}`
			: null,
	].filter((part): part is string => part !== null);

	return h(
		"section",
		{
			class: "packet-page packet-page--stop",
			"data-page-kind": "stop",
			"data-stop-position": stop.position,
		},
		renderHeaderBar(
			projection,
			`Stop ${stop.position} of ${projection.stops.length}`,
			formatStopTimeRange(stop),
		),
		h(
			"div",
			{ class: "sheet-body sheet-body--stop" },
			h(
				"div",
				{ class: "stop-banner" },
				h("div", { class: "stop-banner-num" }, stop.position),
				h(
					"div",
					{ class: "stop-banner-text" },
					h("h2", { class: "stop-title" }, stop.label),
					h("p", { class: "stop-address" }, stop.address),
				),
				h(
					"div",
					{ class: "stop-banner-meta" },
					h(
						"span",
						{ class: "pill pill--accent" },
						formatPacketOffering(stop.offering),
					),
					h(
						"span",
						{ class: "stop-duration" },
						`${stop.visitMinutes} min visit`,
					),
				),
			),
			h(
				"div",
				{ class: "stop-visual-row" },
				photoPanel,
				h(
					"div",
					{ class: "stop-side-col" },
					locatorPanel,
					h(
						"div",
						{ class: "stop-directions" },
						h(
							"div",
							{ class: "dir-line" },
							h("span", { class: "dir-label" }, "Travel leg:"),
							" ",
							h(
								"span",
								null,
								incomingLeg ? incomingLeg.label : "First stop of tour",
							),
						),
						h(
							"div",
							{ class: "dir-line" },
							h("span", { class: "dir-label" }, "Destination:"),
							" ",
							h("span", null, stop.address),
						),
						windowParts.length > 0
							? h(
									"div",
									{ class: "dir-line" },
									h("span", { class: "dir-label" }, "Access window:"),
									" ",
									h("span", null, windowParts.join(" · ")),
								)
							: null,
						stop.accessNote
							? h(
									"div",
									{ class: "dir-line" },
									h("span", { class: "dir-label" }, "Access note:"),
									" ",
									h("span", null, stop.accessNote),
								)
							: null,
					),
				),
			),
			h(
				"div",
				{ class: "stop-facts-wrap" },
				renderFactRows(page.factRows),
				page.hasMoreFacts
					? h(
							"p",
							{ class: "facts-continued-note" },
							"Additional sourced property and public-record details continue on the next page.",
						)
					: null,
			),
			h(
				"div",
				{ class: "notes-box" },
				h(
					"div",
					{ class: "notes-head" },
					h("span", null, "Tour Notes"),
					h(
						"span",
						{ class: "notes-sub" },
						`Stop ${stop.position} · ${truncateLabel(stop.label, 48)}`,
					),
				),
				h(
					"div",
					{ class: "notes-lines" },
					[1, 2, 3, 4, 5].map(() => h("div", { class: "note-rule" })),
				),
			),
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderStopHeading(stop: PacketStop, extra?: string): MarkupNode {
	return h(
		"div",
		{ class: "cont-stop-heading" },
		h("span", { class: "stop-badge" }, stop.position),
		h(
			"div",
			null,
			h("strong", null, stop.label),
			h(
				"span",
				{ class: "sub" },
				extra ? `${stop.address} · ${extra}` : stop.address,
			),
		),
	);
}

function renderStopContinuationPage(
	projection: FrozenTourPacketProjection,
	page: Extract<PacketPage, { kind: "stop_continuation" }>,
	pageNumber: number,
	totalPages: number,
): MarkupNode | null {
	const stop = projection.stops[page.stopIndex];
	if (!stop) return null;
	return h(
		"section",
		{
			class: "packet-page",
			"data-page-kind": "stop_continuation",
			"data-stop-position": stop.position,
		},
		renderHeaderBar(
			projection,
			`Stop ${stop.position} — Property Details (continued)`,
			formatStopTimeRange(stop),
		),
		h(
			"div",
			{ class: "sheet-body" },
			renderStopHeading(stop),
			renderFactRows(page.factRows),
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderStopPhotosPage(
	projection: FrozenTourPacketProjection,
	page: Extract<PacketPage, { kind: "stop_photos" }>,
	pageNumber: number,
	totalPages: number,
): MarkupNode | null {
	const stop = projection.stops[page.stopIndex];
	if (!stop) return null;
	return h(
		"section",
		{
			class: "packet-page",
			"data-page-kind": "stop_photos",
			"data-stop-position": stop.position,
		},
		renderHeaderBar(
			projection,
			`Stop ${stop.position} — Approved Photos`,
			`Batch ${page.batchIndex}`,
		),
		h(
			"div",
			{ class: "sheet-body" },
			renderStopHeading(stop),
			h(
				"div",
				{ class: "gallery-stack" },
				page.photos.map((photo, idx) =>
					h(
						"figure",
						{ class: "gallery-frame" },
						h("img", {
							src: photo.dataUrl,
							alt: `Stop ${stop.position} approved photo ${idx + 2}`,
						}),
						h(
							"figcaption",
							null,
							`Stop ${stop.position} · ${stop.label} — Approved Photo`,
						),
					),
				),
			),
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderFloorPlanPage(
	projection: FrozenTourPacketProjection,
	page: Extract<PacketPage, { kind: "stop_floor_plan" }>,
	pageNumber: number,
	totalPages: number,
): MarkupNode | null {
	const stop = projection.stops[page.stopIndex];
	if (!stop) return null;
	const planBadge =
		page.totalPlans > 1
			? `Plan ${page.planIndex} of ${page.totalPlans}`
			: "Floor Plan";
	return h(
		"section",
		{
			class: "packet-page",
			"data-page-kind": "stop_floor_plan",
			"data-stop-position": stop.position,
		},
		renderHeaderBar(
			projection,
			`Stop ${stop.position} — Floor Plan`,
			planBadge,
		),
		h(
			"div",
			{ class: "sheet-body" },
			renderStopHeading(stop, formatStopTimeRange(stop)),
			h(
				"figure",
				{ class: "floor-plan-frame" },
				h("img", {
					src: page.floorPlan.dataUrl,
					alt: `Stop ${stop.position} floor plan`,
				}),
				h(
					"figcaption",
					null,
					`Approved tour floor plan · Stop ${stop.position}`,
				),
			),
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderSourcesPage(
	projection: FrozenTourPacketProjection,
	page: Extract<PacketPage, { kind: "sources" }>,
	pageNumber: number,
	totalPages: number,
): MarkupNode {
	const routeMeta = sourcesRouteMeta(projection);
	const showCitationsBox = page.sources.length > 0 || !page.continued;
	const citationsHeading = page.continued
		? "Property & Public-Record Citations (continued)"
		: "Property & Public-Record Citations";

	return h(
		"section",
		{ class: "packet-page", "data-page-kind": "sources" },
		renderHeaderBar(
			projection,
			page.continued
				? "Sources & Disclosures (continued)"
				: "Sources & Disclosures",
			`Rev ${projection.draftRevision}`,
		),
		h(
			"div",
			{ class: "sheet-body" },
			showCitationsBox
				? h(
						"div",
						{ class: "sources-section" },
						h("h2", { class: "sources-heading" }, citationsHeading),
						page.sources.length > 0
							? h(
									"ul",
									{ class: "sources-list" },
									page.sources.map((source) => h("li", null, source)),
								)
							: h(
									"p",
									{ class: "facts-empty" },
									"No external citations recorded for this tour.",
								),
						page.hasMoreSources
							? h(
									"p",
									{ class: "facts-continued-note" },
									"Additional citations continue on the next page.",
								)
							: !page.includeAttribution
								? h(
										"p",
										{ class: "facts-continued-note" },
										"Routing attribution and disclosures continue on the next page.",
									)
								: null,
					)
				: null,
			page.includeAttribution
				? h(
						"div",
						{ class: "sources-section" },
						h("h2", { class: "sources-heading" }, "Routing & Map Attribution"),
						h(
							"ul",
							{ class: "sources-list" },
							routeMeta.map((line) => h("li", null, line)),
						),
					)
				: null,
			page.includeAttribution && projection.brand.disclosure
				? h(
						"div",
						{ class: "sources-section" },
						h("h2", { class: "sources-heading" }, "Brokerage Disclosure"),
						h("p", { class: "disclosure-body" }, projection.brand.disclosure),
					)
				: null,
			page.includeAttribution
				? h(
						"p",
						{ class: "packet-meta-stamp" },
						`Packet content digest: ${projection.contentDigest.slice(0, 16)} · Template v${projection.templateVersion}`,
					)
				: null,
		),
		renderFooterBar(projection, pageNumber, totalPages),
	);
}

function renderStyles(projection: FrozenTourPacketProjection): string {
	const primary = projection.brand.primaryColor;
	const accent = projection.brand.accentColor;
	return `
${renderFontFaceCss(projection.fonts)}
@page { size: letter portrait; margin: 0; }
* { box-sizing: border-box; }
html, body {
	margin: 0;
	padding: 0;
	background: #ffffff;
	color: #0f172a;
	font-family: "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
	font-size: 9.5pt;
	line-height: 1.38;
	-webkit-print-color-adjust: exact;
	print-color-adjust: exact;
}
:root {
	--brand-primary: ${primary};
	--brand-accent: ${accent};
	--ink: #0f172a;
	--ink-muted: #475569;
	--border: #cbd5e1;
	--surface: #f8fafc;
}
.packet-page {
	width: 8.5in;
	height: 11in;
	padding: 0.42in 0.48in 0.36in 0.48in;
	display: flex;
	flex-direction: column;
	background: #ffffff;
	overflow: hidden;
	page-break-after: always;
	break-after: page;
	position: relative;
}
.packet-page:last-child { page-break-after: auto; break-after: auto; }
.packet-page--cover { padding: 0; }
.cover-accent-strip {
	height: 0.24in;
	background: var(--brand-primary);
	border-bottom: 5px solid var(--brand-accent);
	flex-shrink: 0;
}
.cover-body {
	flex: 1;
	padding: 0.6in 0.65in 0.35in 0.65in;
	display: flex;
	flex-direction: column;
	gap: 24px;
}
.packet-page--cover .sheet-footer { padding: 0.14in 0.65in 0.36in 0.65in; }
.cover-brand-row {
	display: flex;
	align-items: center;
	justify-content: space-between;
	border-bottom: 1px solid var(--border);
	padding-bottom: 14px;
}
.brand-logo { max-height: 36px; max-width: 190px; object-fit: contain; display: block; }
.brand-wordmark { font-size: 13pt; font-weight: 700; color: var(--brand-primary); letter-spacing: -0.01em; }
.cover-doc-type { font-size: 8.5pt; font-weight: 700; letter-spacing: 0.12em; color: var(--brand-accent); }
.cover-hero {
	background: var(--surface);
	border-left: 5px solid var(--brand-primary);
	border-radius: 0 8px 8px 0;
	padding: 24px 26px;
}
.cover-eyebrow { margin: 0 0 8px 0; font-size: 10.5pt; font-weight: 600; color: var(--brand-accent); }
.cover-title { margin: 0 0 16px 0; font-size: 24pt; line-height: 1.16; font-weight: 700; color: var(--brand-primary); overflow-wrap: anywhere; }
.cover-pills { display: flex; flex-wrap: wrap; gap: 8px; }
.pill { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 8.2pt; font-weight: 600; }
.pill--navy { background: var(--brand-primary); color: #ffffff; }
.pill--accent { background: var(--brand-accent); color: #ffffff; }
.pill--muted { background: #e2e8f0; color: #1e293b; }
.cover-outline { flex: 1; }
.cover-outline-heading { margin: 0 0 10px 0; font-size: 10pt; text-transform: uppercase; letter-spacing: 0.08em; color: var(--brand-primary); }
.cover-stop-list { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--border); }
.cover-stop-list li {
	display: grid;
	grid-template-columns: 28px 1fr auto;
	gap: 10px;
	align-items: center;
	padding: 8px 0;
	border-bottom: 1px solid #e2e8f0;
}
.cover-stop-num, .stop-badge {
	display: inline-flex;
	align-items: center;
	justify-content: center;
	width: 22px;
	height: 22px;
	border-radius: 50%;
	background: var(--brand-primary);
	color: #ffffff;
	font-size: 8.5pt;
	font-weight: 700;
	flex-shrink: 0;
}
.cover-stop-label { font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.cover-stop-time { font-size: 8.5pt; font-weight: 600; color: var(--brand-primary); white-space: nowrap; }
.cover-more { margin: 8px 0 0 0; font-size: 8.5pt; color: var(--ink-muted); }
.cover-disclosure { margin: 0; padding-top: 10px; border-top: 1px solid var(--border); font-size: 8pt; color: var(--ink-muted); }
.sheet-header {
	display: flex;
	align-items: center;
	gap: 14px;
	padding-bottom: 9px;
	margin-bottom: 12px;
	border-bottom: 2px solid var(--brand-primary);
	flex-shrink: 0;
}
.sheet-header-brand .brand-logo { max-height: 24px; max-width: 130px; }
.sheet-header-brand .brand-wordmark { font-size: 10pt; }
.sheet-header-title { flex: 1; display: flex; flex-direction: column; min-width: 0; }
.sheet-kicker { font-size: 7.5pt; color: var(--ink-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sheet-section { font-size: 11.5pt; font-weight: 700; color: var(--brand-primary); }
.sheet-header-badge { padding: 4px 10px; border-radius: 4px; background: var(--brand-primary); color: #ffffff; font-size: 8.2pt; font-weight: 600; white-space: nowrap; }
.sheet-body { flex: 1; display: flex; flex-direction: column; gap: 10px; min-height: 0; margin-bottom: 10px; }
.sheet-body--stop { justify-content: flex-start; }
.sheet-footer {
	margin-top: auto;
	padding-top: 8px;
	border-top: 1px solid var(--border);
	display: flex;
	justify-content: space-between;
	align-items: center;
	font-size: 7.8pt;
	color: var(--ink-muted);
	flex-shrink: 0;
}
.footer-right { font-weight: 600; color: var(--brand-primary); }
.glance-meta { display: flex; flex-wrap: wrap; gap: 16px; padding: 6px 10px; background: var(--surface); border: 1px solid var(--border); border-radius: 5px; font-size: 8.5pt; }
.glance-alert { padding: 8px 10px; background: #fff7ed; border: 1px solid #fdba74; border-left: 4px solid var(--brand-accent); border-radius: 4px; font-size: 8.2pt; }
.glance-alert ul { margin: 4px 0 0 16px; padding: 0; }
.glance-map { margin: 0; }
.packet-map-svg { width: 100%; height: auto; display: block; }
.map-caption { margin-top: 4px; font-size: 7.5pt; color: var(--ink-muted); }
.map-unpinned { margin: 4px 0 0 0; font-size: 7.8pt; color: #9a3412; }
.map-fallback { padding: 12px 14px; background: var(--surface); border: 1px dashed var(--border); border-radius: 6px; }
.map-fallback-head { display: flex; justify-content: space-between; align-items: center; gap: 10px; margin-bottom: 4px; }
.map-fallback-copy { margin: 0; font-size: 8.4pt; color: var(--ink-muted); }
.comparison-table { width: 100%; border-collapse: collapse; font-size: 8.3pt; }
.comparison-table th { text-align: left; padding: 6px 7px; background: var(--brand-primary); color: #ffffff; font-weight: 600; font-size: 7.8pt; text-transform: uppercase; letter-spacing: 0.04em; }
.comparison-table td { padding: 6px 7px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
.comparison-table tr:nth-child(even) td { background: #f8fafc; }
.comparison-table .sub { display: block; font-size: 7.6pt; color: var(--ink-muted); margin-top: 1px; overflow-wrap: anywhere; }
.col-num { width: 32px; }
.col-time { width: 112px; white-space: nowrap; }
.col-prop { width: 34%; }
.col-terms { width: 25%; }
.col-leg { width: 22%; }
.leg-text { font-weight: 600; font-size: 7.9pt; }
.leg-text--ok { color: var(--brand-primary); }
.leg-text--warn { color: #b45309; }
.leg-text--start { color: var(--ink-muted); font-weight: 500; }
.stop-banner { display: flex; align-items: flex-start; gap: 12px; padding: 10px 12px; background: var(--surface); border: 1px solid var(--border); border-left: 5px solid var(--brand-accent); border-radius: 0 6px 6px 0; }
.stop-banner-num { width: 34px; height: 34px; border-radius: 50%; background: var(--brand-primary); color: #ffffff; display: flex; align-items: center; justify-content: center; font-size: 14pt; font-weight: 700; flex-shrink: 0; }
.stop-banner-text { flex: 1; min-width: 0; }
.stop-title { margin: 0; font-size: 12pt; line-height: 1.22; font-weight: 700; color: var(--brand-primary); overflow-wrap: anywhere; }
.stop-address { margin: 2px 0 0 0; font-size: 8.4pt; color: var(--ink-muted); overflow-wrap: anywhere; }
.stop-banner-meta { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; flex-shrink: 0; }
.stop-duration { font-size: 8pt; color: var(--ink-muted); font-weight: 600; }
.stop-visual-row { display: grid; grid-template-columns: 1.15fr 0.85fr; gap: 12px; align-items: stretch; }
.stop-photo-box { margin: 0; height: 176px; border: 1px solid var(--border); border-radius: 6px; overflow: hidden; background: #f1f5f9; display: flex; align-items: center; justify-content: center; }
.stop-photo-img { width: 100%; height: 100%; object-fit: cover; display: block; }
.stop-photo-missing { height: 176px; border: 1.5px dashed var(--border); border-radius: 6px; background: var(--surface); display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 16px; gap: 5px; color: var(--ink-muted); }
.photo-missing-icon { padding: 3px 8px; border-radius: 4px; background: #e2e8f0; color: var(--brand-primary); font-size: 7.5pt; font-weight: 700; letter-spacing: 0.06em; }
.stop-photo-missing strong { color: var(--ink); font-size: 9.5pt; }
.stop-photo-missing span { font-size: 8pt; }
.stop-side-col { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.stop-locator-box { width: 100%; }
.packet-locator-svg { width: 100%; height: 112px; display: block; }
.stop-locator-missing { height: 92px; padding: 10px; border: 1px dashed var(--border); border-radius: 5px; background: var(--surface); display: flex; flex-direction: column; justify-content: center; gap: 3px; font-size: 8pt; color: var(--ink-muted); }
.stop-locator-missing strong { color: var(--ink); font-size: 8.5pt; }
.stop-directions { font-size: 7.8pt; padding: 6px 8px; background: var(--surface); border: 1px solid #e2e8f0; border-radius: 5px; display: flex; flex-direction: column; gap: 2px; }
.dir-line { overflow-wrap: anywhere; }
.dir-label { font-weight: 700; color: var(--brand-primary); }
.stop-facts-wrap { flex: 1; display: flex; flex-direction: column; gap: 8px; min-height: 0; }
.fact-group { border: 1px solid #e2e8f0; border-radius: 5px; overflow: hidden; }
.fact-group-title { margin: 0; padding: 4px 9px; background: #eef2f7; color: var(--brand-primary); font-size: 7.8pt; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; }
.fact-grid { margin: 0; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.fact-row { display: flex; flex-direction: column; gap: 1px; padding: 5px 9px; border-top: 1px solid #eef2f7; border-right: 1px solid #eef2f7; }
.fact-row--conflict { grid-column: 1 / -1; background: #fffbeb; }
.fact-row dt { font-size: 7.3pt; font-weight: 600; color: var(--ink-muted); text-transform: uppercase; letter-spacing: 0.03em; }
.fact-row dd { margin: 0; display: flex; flex-direction: column; gap: 1px; overflow-wrap: anywhere; }
.fact-val { font-size: 8.7pt; font-weight: 600; color: var(--ink); }
.fact-val--unknown { color: var(--ink-muted); font-weight: 500; font-style: italic; }
.fact-cite { font-size: 7.1pt; color: var(--ink-muted); }
.conflict-tag { display: inline-block; width: fit-content; padding: 1px 6px; border-radius: 3px; background: #fef3c7; color: #92400e; font-size: 7.2pt; font-weight: 700; margin-bottom: 2px; }
.fact-choice { font-size: 8.2pt; }
.facts-empty { margin: 0; font-size: 8.5pt; color: var(--ink-muted); font-style: italic; }
.facts-continued-note { margin: 2px 0 0 0; font-size: 7.8pt; font-weight: 600; color: var(--brand-accent); }
.notes-box { margin-top: auto; border: 1px solid var(--border); border-top: 3px solid var(--brand-primary); border-radius: 5px; padding: 7px 11px 9px 11px; background: #ffffff; flex-shrink: 0; }
.notes-head { display: flex; justify-content: space-between; align-items: center; font-size: 8.3pt; font-weight: 700; color: var(--brand-primary); margin-bottom: 4px; }
.notes-sub { font-weight: 500; font-size: 7.5pt; color: var(--ink-muted); }
.notes-lines { display: flex; flex-direction: column; }
.note-rule { height: 22px; border-bottom: 1px solid #cbd5e1; }
.cont-stop-heading { display: flex; align-items: center; gap: 10px; padding: 7px 10px; background: var(--surface); border: 1px solid var(--border); border-radius: 5px; }
.cont-stop-heading .sub { display: block; font-size: 8pt; color: var(--ink-muted); }
.gallery-stack { flex: 1; display: flex; flex-direction: column; gap: 14px; }
.gallery-frame { margin: 0; flex: 1; border: 1px solid var(--border); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; align-items: center; justify-content: center; background: var(--surface); min-height: 0; }
.gallery-frame img { max-width: 100%; max-height: 3.7in; object-fit: contain; display: block; }
.gallery-frame figcaption { margin-top: 8px; font-size: 8.2pt; color: var(--ink-muted); }
.floor-plan-frame { margin: 0; flex: 1; border: 1px solid var(--border); border-radius: 6px; padding: 14px; display: flex; flex-direction: column; align-items: center; justify-content: center; background: #ffffff; min-height: 0; }
.floor-plan-frame img { width: 100%; max-width: 100%; max-height: 7.4in; object-fit: contain; display: block; }
.floor-plan-frame figcaption { margin-top: 10px; font-size: 8.5pt; font-weight: 600; color: var(--brand-primary); }
.sources-section { padding: 10px 12px; border: 1px solid #e2e8f0; border-radius: 6px; background: var(--surface); }
.sources-heading { margin: 0 0 6px 0; font-size: 9.5pt; font-weight: 700; color: var(--brand-primary); }
.sources-list { margin: 0; padding-left: 18px; display: flex; flex-direction: column; gap: 4px; font-size: 8.5pt; }
.sources-list li { overflow-wrap: anywhere; }
.disclosure-body { margin: 0; font-size: 8.5pt; color: var(--ink); }
.packet-meta-stamp { margin: auto 0 0 0; font-size: 7.6pt; color: var(--ink-muted); }
`;
}

function renderPage(
	projection: FrozenTourPacketProjection,
	page: PacketPage,
	pageNumber: number,
	totalPages: number,
): MarkupNode | null {
	switch (page.kind) {
		case "cover":
			return renderCoverPage(projection, pageNumber, totalPages);
		case "glance":
			return renderGlancePage(projection, page, pageNumber, totalPages);
		case "stop":
			return renderStopPage(projection, page, pageNumber, totalPages);
		case "stop_continuation":
			return renderStopContinuationPage(
				projection,
				page,
				pageNumber,
				totalPages,
			);
		case "stop_photos":
			return renderStopPhotosPage(projection, page, pageNumber, totalPages);
		case "stop_floor_plan":
			return renderFloorPlanPage(projection, page, pageNumber, totalPages);
		case "sources":
			return renderSourcesPage(projection, page, pageNumber, totalPages);
	}
}

export function renderTourPacketHtml(projection: FrozenTourPacketProjection): {
	html: string;
	pageCount: number;
	pages: readonly PacketPage[];
} {
	const pages = planTourPacketPages(projection);
	const totalPages = pages.length;
	const documentNode = h(
		"html",
		{ lang: "en" },
		h(
			"head",
			null,
			h("meta", { charset: "utf-8" }),
			h("title", null, projection.title),
			h("style", null, trustedStylesheet(renderStyles(projection))),
		),
		h(
			"body",
			null,
			pages.map((page, index) =>
				renderPage(projection, page, index + 1, totalPages),
			),
		),
	);
	const html = renderHtmlDocument(documentNode);
	assertSelfContainedPacketHtml(html);
	return { html, pageCount: totalPages, pages };
}
