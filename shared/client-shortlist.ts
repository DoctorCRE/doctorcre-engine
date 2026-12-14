export type ShortlistProperty = {
	property_id: string;
	name: string | null;
	address: string;
	size_sf: number | null;
	rate: string | null;
};

function escapeShortlistText(text: string) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;");
}

export function shortlistFacts({ size_sf, rate }: ShortlistProperty) {
	return `<dl>
    ${size_sf === null ? "" : `<dt>Size</dt><dd>${size_sf.toLocaleString("en-US")} sq ft</dd>`}
    ${rate === null ? "" : `<dt>Rate</dt><dd>${escapeShortlistText(rate)}</dd>`}
  </dl>`;
}

export function shortlistQuestions() {
	return `<h2>Client questions</h2><ul>
    <li>Which spaces would you like to tour?</li>
    <li>What should we confirm about layout, parking or cost before a visit?</li>
  </ul>`;
}

export function shortlistFeedbackPath(deal: string, preview = false) {
	return `${preview ? "/preview" : ""}/deals/${encodeURIComponent(deal)}/messages`;
}

type ComparisonProperty = ShortlistProperty & { photo_digest: string | null };

export type ShortlistReview = {
	properties: (ComparisonProperty & {
		photo?: { type: string; content_base64: string } | undefined;
	})[];
	previous: ComparisonProperty[];
	previousRelease: string | null;
};

function changesSinceRelease({ properties, previous }: ShortlistReview) {
	const before = new Map(
		previous.map((property) => [property.property_id, property]),
	);
	const after = new Set(properties.map(({ property_id }) => property_id));
	const label = ({ name, address }: ShortlistProperty) =>
		escapeShortlistText(name ?? address);
	const changes = properties.flatMap((property) => {
		const old = before.get(property.property_id);
		if (!old) return [`<li>Added · ${label(property)}</li>`];
		const details = [
			old.name !== property.name || old.address !== property.address
				? "Property details changed"
				: "",
			old.size_sf !== property.size_sf ? "Size changed" : "",
			old.rate !== property.rate ? "Dated claim changed" : "",
			old.photo_digest !== property.photo_digest ? "Photo changed" : "",
		].filter(Boolean);
		return details.length
			? [`<li>Updated · ${label(property)} · ${details.join(" · ")}</li>`]
			: [];
	});
	for (const property of previous) {
		if (!after.has(property.property_id))
			changes.push(`<li>Removed · ${label(property)}</li>`);
	}
	return changes.length
		? `<ul>${changes.join("")}</ul>`
		: "<p>No property, photo or claim changes.</p>";
}

export function renderShortlistReview(
	review: ShortlistReview,
	feedbackUrl: string,
) {
	const cards = review.properties
		.map(
			(property) =>
				`<li><article><h3>${escapeShortlistText(property.name ?? property.address)}</h3>
		${property.name ? `<p>${escapeShortlistText(property.address)}</p>` : ""}${shortlistFacts(property)}</article></li>`,
		)
		.join("");
	const photos = review.properties
		.flatMap(({ photo, name, address }) =>
			photo
				? [
						`<li><figure><img alt="${escapeShortlistText(name ?? address)}" src="data:${escapeShortlistText(photo.type)};base64,${escapeShortlistText(photo.content_base64)}"><figcaption>${escapeShortlistText(name ?? address)}</figcaption></figure></li>`,
					]
				: [],
		)
		.join("");
	return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
	<title>Client shortlist preview</title><style>
	body { font: 1rem/1.5 system-ui, sans-serif; overflow-wrap: anywhere }
	.options { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 14rem), 1fr)); gap: 1rem; padding: 0; list-style: none }
	article, figure { margin: 0; padding: .75rem; border: 1px solid; border-radius: .5rem }
	img { max-width: 100%; height: auto } dl:empty { display: none }
	</style><main><h1>Client shortlist preview</h1>
	<h2>Changes since last release</h2>${changesSinceRelease(review)}
	<h2>Comparison highlights</h2><ul class="options">${cards}</ul>
	${shortlistQuestions()}<p>Preview feedback link · <code>${escapeShortlistText(feedbackUrl)}</code></p></main>
	${photos ? `<section><h2>Photos to approve</h2><ul class="options">${photos}</ul></section>` : ""}</html>`;
}
