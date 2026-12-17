export type MarkupNode = { readonly html: string };

export type MarkupChild =
	| MarkupNode
	| string
	| number
	| false
	| null
	| undefined
	| readonly MarkupChild[];

const VOID_TAGS = new Set([
	"area",
	"base",
	"br",
	"col",
	"hr",
	"img",
	"input",
	"link",
	"meta",
	"source",
]);

const SAFE_TAG = /^[a-z][a-z0-9-]*$/i;
const SAFE_ATTR = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/;

export function escapeHtml(value: string): string {
	return value
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

export function trustedStylesheet(css: string): MarkupNode {
	// Prevent closing the style element from any interpolated token.
	return { html: css.replaceAll("</style", "<\\/style") };
}

function renderChild(child: MarkupChild): string {
	if (child === null || child === undefined || child === false) return "";
	if (typeof child === "string") return escapeHtml(child);
	if (typeof child === "number") return escapeHtml(String(child));
	if (Array.isArray(child)) return child.map(renderChild).join("");
	return (child as MarkupNode).html;
}

export function h(
	tag: string,
	attrs?: Readonly<Record<string, string | number | undefined | null>> | null,
	...children: MarkupChild[]
): MarkupNode {
	if (!SAFE_TAG.test(tag)) {
		throw new Error(`Invalid markup tag: ${tag}`);
	}
	const attrParts: string[] = [];
	if (attrs) {
		for (const [name, value] of Object.entries(attrs)) {
			if (value === undefined || value === null) continue;
			if (!SAFE_ATTR.test(name)) {
				throw new Error(`Invalid markup attribute: ${name}`);
			}
			attrParts.push(
				[" ", name, '="', escapeHtml(String(value)), '"'].join(""),
			);
		}
	}
	const open = ["<", tag, attrParts.join("")].join("");
	if (VOID_TAGS.has(tag)) {
		return { html: [open, " />"].join("") };
	}
	const inner = children.map(renderChild).join("");
	return { html: [open, ">", inner, "</", tag, ">"].join("") };
}

export function renderHtmlDocument(root: MarkupNode): string {
	return ["<!doctype html>", root.html].join("\n");
}
