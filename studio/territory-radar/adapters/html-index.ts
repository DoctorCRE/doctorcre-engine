import { DomUtils, parseDocument } from "htmlparser2";
import { hasDevelopmentEvidence } from "../../../engine/territory-radar/noise.ts";
import type {
	RadarCategory,
	RadarSource,
} from "../../../shared/territory-radar.ts";
import {
	type RadarHttp,
	type RadarSignal,
	readSource,
	type SourceFor,
	SourceShapeError,
} from "../http.ts";

function* anchors(html: string, base: URL, httpOnly: boolean) {
	const document = parseDocument(html);
	for (const anchor of DomUtils.findAll(
		(node) => node.name === "a",
		document,
	)) {
		const { href } = anchor.attribs;
		const url = href && URL.parse(href, base);
		if (
			!url ||
			!(url.protocol === "http:" || (!httpOnly && url.protocol === "https:"))
		)
			continue;
		url.hash = "";
		const title =
			DomUtils.textContent(anchor).replace(/\s+/g, " ").trim() ||
			anchor.attribs.title ||
			anchor.attribs["aria-label"] ||
			url.pathname.split("/").at(-1) ||
			"";
		if (
			/minutes|polic(?:y|ies)|bylaws|procedures|guidelines/i.test(
				`${url.pathname} ${title}`,
			) ||
			url.searchParams.get("Type") === "12"
		)
			continue;
		yield { url, title };
	}
}

const documentLink =
	/\.pdf$|\/FileOpen\.aspx$|\/AgendaCenter\/ViewFile\/(?:Agenda|Packet)\/|\/DocumentCenter\/View\/|\/document\/\d+\//i;
const meeting =
	/\/(?:Detail_Meeting|MeetingInformation|MeetingView|MeetingSchedule)\.aspx$/i;

function indexSignal(
	url: URL,
	title: string,
	category: RadarCategory | undefined,
	confidence: RadarSource["default_confidence"] | undefined,
	detected_at: string | undefined,
) {
	const pdf = documentLink.test(url.pathname);
	if (!pdf && !hasDevelopmentEvidence({ title, confidence, detected_at }))
		return;
	return {
		external_id: url.href,
		title,
		source_url: url.href,
		...(category ? { category } : {}),
		...(pdf ? { pdf: true as const } : {}),
	};
}

export function readIndex({
	address,
	pattern,
	http,
	httpOnly = false,
	otherIndex,
	category,
	confidence,
	detected_at,
}: {
	address: string;
	pattern: string | RegExp;
	http: RadarHttp;
	httpOnly?: boolean;
	otherIndex?: RegExp;
	category?: RadarCategory;
	confidence?: RadarSource["default_confidence"];
	detected_at?: string | undefined;
}) {
	return readSource(async () => {
		const links =
			typeof pattern === "string" ? new RegExp(pattern, "i") : pattern;
		const signals = new Map<string, RadarSignal>();
		const pages = new Set([address]);
		function collect(url: URL, title: string, base: URL, initial: boolean) {
			const matches = links.test(url.href);
			const detail = initial && matches && meeting.test(url.pathname);
			if (
				url.origin === base.origin &&
				(detail || otherIndex?.test(url.pathname))
			) {
				pages.add(url.href);
				return;
			}
			const linkedDocument =
				!initial && !otherIndex && documentLink.test(url.pathname);
			if (!matches && !linkedDocument) return;
			const signal = indexSignal(url, title, category, confidence, detected_at);
			if (signal && title.length > (signals.get(url.href)?.title.length ?? 0))
				signals.set(url.href, signal);
		}
		for (const page of pages) {
			const response = await http.text(page, { httpOnly });
			if (response.kind !== "ok") throw new SourceShapeError();
			for (const { url, title } of anchors(
				response.body,
				response.url,
				httpOnly,
			)) {
				collect(url, title, response.url, page === address);
			}
		}
		return { status: "ok", error_kind: null, signals: [...signals.values()] };
	});
}

export function readHtmlIndexSource(
	source: SourceFor<"html-index">,
	http: RadarHttp,
	detected_at?: string,
) {
	return readIndex({
		address: source.url,
		pattern: source.params.link_pattern,
		http,
		confidence: source.default_confidence,
		detected_at,
	});
}
