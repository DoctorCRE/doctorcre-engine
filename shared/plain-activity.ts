type Text = string | null;

export type ActivityContact = {
	name: Text;
	email: Text;
	role: Text;
	actor?: Text;
};

export const DAY_MS = 86_400_000;

export const capitalize = (text: string) =>
	text.charAt(0).toUpperCase() + text.slice(1);

export const daysUntil = (today: string, day: string) =>
	Math.round((Date.parse(day) - Date.parse(today)) / DAY_MS);

const MONTHS = [
	"Jan",
	"Feb",
	"Mar",
	"Apr",
	"May",
	"Jun",
	"Jul",
	"Aug",
	"Sep",
	"Oct",
	"Nov",
	"Dec",
];

/** "2026-03-09" reads "Mar 9"; a day outside today's year keeps its year. */
export function shortDay(day: string, today: string) {
	const [year, month, date] = day.slice(0, 10).split("-");
	const label = `${MONTHS[Number(month) - 1]} ${Number(date)}`;
	return year === today.slice(0, 4) ? label : `${label}, ${year}`;
}

const centralDate = new Intl.DateTimeFormat("en-CA", {
	timeZone: "America/Chicago",
});
const weekday = new Intl.DateTimeFormat("en-US", {
	weekday: "long",
	timeZone: "UTC",
});

export const activityDay = (at: string) =>
	at.length === 10 ? at : centralDate.format(new Date(at));

export function activityWhen(at: Text, today: string) {
	if (!at) return "";
	const day = activityDay(at);
	const diff = daysUntil(today, day);
	if (diff === 0) return "today";
	if (diff === -1) return "yesterday";
	return diff >= -6 && diff <= -2
		? `on ${weekday.format(Date.parse(day))}`
		: `on ${shortDay(day, today)}`;
}

const normalized = (text?: Text) =>
	text?.trim().toLowerCase().replace(/\s+/g, " ") ?? "";

export function activitySender(
	email: { sender: Text; sender_name: Text },
	contacts: readonly ActivityContact[],
) {
	const address = normalized(email.sender);
	const name = normalized(email.sender_name);
	const byAddress = contacts.filter(
		(item) => address && normalized(item.email) === address,
	);
	const matches = byAddress.length
		? byAddress
		: contacts.filter((item) => name && normalized(item.name) === name);
	const contact = matches.length === 1 ? matches[0] : undefined;
	const partner = contact?.actor;
	if (partner === "joe" || partner === "dell") return capitalize(partner);
	const role = normalized(contact?.role);
	if (role === "contractor") return "General Contractor";
	if (role === "landlord_rep") return "Landlord's Broker";
	return role
		? role
				.split(/[_\s]+/)
				.map(capitalize)
				.join(" ")
		: email.sender_name?.trim() || contact?.name?.trim() || email.sender || "";
}

const streetTypes: Record<string, string> = {
	avenue: "ave",
	street: "st",
	road: "rd",
	boulevard: "blvd",
	drive: "dr",
	lane: "ln",
	parkway: "pkwy",
	highway: "hwy",
};

const street = (address?: string) =>
	normalized(address).replace(/\b[a-z]+\.?(?=,|$)/, (word) => {
		const type = word.replace(/\.$/, "");
		return streetTypes[type] ?? type;
	});

export function emailTopic(
	subject: Text,
	properties: readonly { name: Text; address: string }[],
) {
	const clean = (subject ?? "").trim().replace(/^(?:(?:re|fwd?)\s*:\s*)+/i, "");
	const [, prefix, rest] = /^(.+?)(?:\s+[-–—|]|:)\s+(.+)$/.exec(clean) ?? [];
	const key = normalized(prefix);
	const location = street(prefix);
	const known =
		rest &&
		properties.some(
			({ name, address }) =>
				normalized(name) === key ||
				street(address) === location ||
				street(address.split(",")[0]) === location,
		);
	return known ? rest : clean;
}

export function emailActivity({
	summary,
	subject = null,
	contacts = [],
	properties = [],
}: {
	summary: Text;
	subject?: Text;
	contacts?: readonly ActivityContact[];
	properties?: readonly { name: Text; address: string }[];
}) {
	const text = emailTopic(summary, properties);
	const header = /^Email (from|to) ([^:\n]+):\s*(.*)$/is.exec(text);
	const [, direction = "", label = "", rest = ""] = header ?? [];
	const topic =
		(header ? emailTopic(rest, properties) : text) ||
		emailTopic(subject, properties);
	const what =
		!topic || /^(?:\(no subject\)|email(?: in| out)?)$/i.test(topic)
			? "Email without a subject"
			: topic;
	if (!header) return what;
	const address = /<?([^\s<>@]+@[^\s<>@]+)>?$/.exec(label);
	const name = label.slice(0, address?.index).trim();
	const sender =
		direction.toLowerCase() === "from"
			? activitySender(
					{ sender: address?.[1] ?? null, sender_name: name },
					contacts,
				)
			: name;
	return sender && !sender.includes("@")
		? `${what} ${direction.toLowerCase()} ${sender}`
		: what;
}
