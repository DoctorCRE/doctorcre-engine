import type { RadarCategory } from "../../../shared/territory-radar.ts";
import {
	type RadarHttp,
	type RadarSignal,
	readSource,
	type SourceFor,
	SourceShapeError,
} from "../http.ts";

const entities = new Map([
	["amp", "&"],
	["apos", "'"],
	["gt", ">"],
	["lt", "<"],
	["nbsp", " "],
	["quot", '"'],
	["ndash", "–"],
	["mdash", "—"],
	["lsquo", "‘"],
	["rsquo", "’"],
	["ldquo", "“"],
	["rdquo", "”"],
]);

function decodeEntities(text: string): string {
	return text.replace(
		/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi,
		(entity, key: string) => {
			if (key[0] !== "#") return entities.get(key) ?? entity;
			const hex = /^#x/i.test(key);
			const code = Number.parseInt(key.slice(hex ? 2 : 1), hex ? 16 : 10);
			return code <= 0x10ffff ? String.fromCodePoint(code) : entity;
		},
	);
}

function anchors(html: string, base: URL) {
	const visible = html.replace(
		/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,
		"",
	);
	return Array.from(
		visible.matchAll(
			/<a(?=[\s>])((?:[^>"']|"[^"]*"|'[^']*')*)>([\s\S]*?)<\/a\s*>/gi,
		),
		([, attributes = "", content = ""]) => {
			const href = Array.from(
				attributes.matchAll(
					/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+))/g,
				),
			).find((match) => match[1]?.toLowerCase() === "href");
			const address = href?.[2] ?? href?.[3] ?? href?.[4];
			return {
				href: address && decodeEntities(address),
				url: address && URL.parse(decodeEntities(address), base),
				title: decodeEntities(content.replace(/<[^>]*>/g, ""))
					.replace(/\s+/g, " ")
					.trim(),
			};
		},
	);
}

export function readIndex({
	address,
	pattern,
	http,
	httpOnly = false,
	category,
}: {
	address: string;
	pattern: string | RegExp;
	http: RadarHttp;
	httpOnly?: boolean;
	category?: RadarCategory;
}) {
	return readSource(async () => {
		const links =
			typeof pattern === "string" ? new RegExp(pattern, "i") : pattern;
		const response = await http.text(address, { httpOnly });
		if (response.kind !== "ok") throw new SourceShapeError();
		const signals: RadarSignal[] = [];
		for (const { href, url, title } of anchors(response.body, response.url)) {
			if (!href || !url || !title || !links.test(href)) continue;
			if (
				httpOnly
					? url.protocol !== "http:"
					: !["http:", "https:"].includes(url.protocol)
			)
				continue;
			signals.push({
				external_id: url.href,
				title,
				source_url: url.href,
				...(category
					? { category }
					: /\.pdf$/i.test(url.pathname)
						? { pdf: true }
						: {}),
			});
		}
		return { status: "ok", error_kind: null, signals };
	});
}

export function readHtmlIndexSource(
	source: SourceFor<"html-index">,
	http: RadarHttp,
) {
	return readIndex({
		address: source.url,
		pattern: source.params.link_pattern,
		http,
	});
}
