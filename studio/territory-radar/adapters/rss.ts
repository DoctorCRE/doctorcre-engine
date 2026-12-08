import { SaxesParser } from "saxes";
import {
	type RadarHttp,
	type RadarSignal,
	type RadarValidators,
	readSource,
	type SourceFor,
	SourceShapeError,
	utcTimestamp,
} from "../http.ts";

type RssItem = {
	title?: string;
	link?: string;
	guid?: string;
	pubdate?: string;
	source?: string;
};

function itemField(name: string): keyof RssItem | undefined {
	switch (name.toLowerCase()) {
		case "title":
			return "title";
		case "link":
			return "link";
		case "guid":
			return "guid";
		case "pubdate":
			return "pubdate";
		case "source":
			return "source";
	}
}

function headline(title: string, publisher?: string): string {
	if (publisher && title.endsWith(` - ${publisher}`)) {
		return title.slice(0, -(publisher.length + 3));
	}
	const separator = title.lastIndexOf(" - ");
	return !publisher && separator > 0 ? title.slice(0, separator) : title;
}

export function rssSignals({
	xml,
	strip_publisher,
}: {
	xml: string;
	strip_publisher: boolean;
}): RadarSignal[] {
	const signals: RadarSignal[] = [];
	const parser = new SaxesParser();
	const stack: string[] = [];
	let item: RssItem | undefined;
	let field: keyof RssItem | undefined;
	let text = "";
	let rss = false;

	parser.on("opentag", ({ name }) => {
		if (stack.length === 0) rss = name === "rss";
		stack.push(name);
		if (stack.length === 3 && stack[1] === "channel" && name === "item")
			item = {};
		if (item && stack.length === 4) {
			field = itemField(name);
			text = "";
		}
	});
	const append = (part: string) => {
		if (field) text += part;
	};
	parser.on("text", append);
	parser.on("cdata", append);
	parser.on("closetag", ({ name }) => {
		if (item && field && stack.length === 4) {
			item[field] = text.trim();
			field = undefined;
		}
		if (item && stack.length === 3 && name === "item") {
			const link = item.link;
			const url = link && URL.parse(link);
			if (
				item.title &&
				link &&
				url &&
				["http:", "https:"].includes(url.protocol)
			) {
				const title = strip_publisher
					? headline(item.title, item.source)
					: item.title;
				const date =
					item.pubdate && utcTimestamp(item.pubdate)?.replace(/\.\d{3}Z$/, "Z");
				signals.push({
					external_id: item.guid || link,
					title,
					...(date ? { published_at: date } : {}),
					source_url: link,
				});
			}
			item = undefined;
		}
		stack.pop();
	});
	parser.on("error", () => {
		throw new SourceShapeError();
	});
	parser.write(xml).close();
	if (!rss) throw new SourceShapeError();
	return signals;
}

export function readRssSource(
	source: SourceFor<"rss">,
	http: RadarHttp,
	validators: RadarValidators = {},
) {
	return readSource(async () => {
		const headers = new Headers();
		if (validators.etag) headers.set("if-none-match", validators.etag);
		if (validators.lastModified)
			headers.set("if-modified-since", validators.lastModified);
		const response = await http.text(source.url, { headers });
		if (response.kind === "not_modified")
			return { status: "skipped", error_kind: null, signals: [] };
		return {
			status: "ok",
			error_kind: null,
			signals: rssSignals({ xml: response.body, ...source.params }),
			validators: response.validators,
		};
	});
}
