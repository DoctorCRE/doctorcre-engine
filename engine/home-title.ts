const decisionPrefix = /^(?:[A-Z][A-Z'.-]* )+DECIDE\s*:\s*/;
const statusPrefix =
	/^(?:(?:NONE|HOLD)(?:\s*[—–:-]\s*|$)|review(?: follow-up| call note)?\s*:\s*)/i;
const titleCharacters = new Intl.Segmenter("en", { granularity: "grapheme" });

const fileEmail = (sender: string) =>
	sender ? `File ${sender}'s email` : "File email";
const addLead = (target: string) =>
	target ? `Add lead — ${target}` : "Possible lead";
const replyTarget = (sender: string, deal: string) =>
	`${sender ? ` to ${sender}` : ""}${deal ? ` about ${deal}` : ""}`;

const templates = {
	next_step: (target) =>
		target ? `Follow-up — ${target}` : "Proposed follow-up",
	file_to_deal: fileEmail,
	possible_new_deal: fileEmail,
	phase_move: (target, phase) =>
		target && phase
			? `Move ${target} to ${phase}`
			: target
				? `Phase change — ${target}`
				: "Phase change",
	new_lead: addLead,
	email_lead: addLead,
	lead_stage_move: (target, stage) =>
		target && stage
			? `Move ${target} to ${stage}`
			: target
				? `Lead stage — ${target}`
				: "Lead stage",
	log_call: (target) => (target ? `Call note — ${target}` : "Call note"),
	next_step_done: (deal) => (deal ? `Step done? ${deal}` : "Step done?"),
	checklist: (deal) => (deal ? `Checklist — ${deal}` : "Checklist item"),
	tour_feedback: (deal, property) =>
		property
			? `Tour feedback — ${property}${deal ? ` (${deal})` : ""}`
			: deal
				? `Tour feedback — ${deal}`
				: "Tour feedback",
	reply_pending: (sender, deal) => `Reply${replyTarget(sender, deal)}`,
	reply_failed: (sender) =>
		sender ? `Reply failed — ${sender}` : "Reply failed",
	reply_scheduled: (sender, deal) =>
		`Scheduled: reply${replyTarget(sender, deal)}`,
	reply_approved: (sender, deal) =>
		`Sending: reply${replyTarget(sender, deal)}`,
	reply_sent: (sender, deal) => `Sent: reply${replyTarget(sender, deal)}`,
} satisfies Record<string, (target: string, detail: string) => string>;

export function stripHomeTitlePrefixes(text: string) {
	let remaining = text;
	while (true) {
		const stripped = remaining
			.replace(statusPrefix, "")
			.replace(decisionPrefix, "");
		if (stripped === remaining) return remaining;
		remaining = stripped;
	}
}

function titleLimitIndex(text: string, limit = 90) {
	let remaining = limit;
	for (const { index } of titleCharacters.segment(text)) {
		if (--remaining < 0) return index;
	}
	return text.length;
}

function fitsLength(text: string) {
	return text.length > 0 && titleLimitIndex(text) === text.length;
}

function fitsTitle(text: string) {
	return (
		!/…|\.\.\.|\bemail (?:received )?from\b/i.test(text) && fitsLength(text)
	);
}

export function homeTitle(
	kind: keyof typeof templates,
	target = "",
	detail = "",
) {
	const render = templates[kind];
	const title = render(target, detail);
	if (fitsTitle(title)) return title;
	if (detail) {
		const shorter = render(target, "");
		if (fitsTitle(shorter)) return shorter;
	}
	return render("", "");
}

export function firstHomeTitle(...titles: string[]) {
	return titles.find(fitsTitle) ?? "";
}

export function savedHomeTitle(text: string) {
	return fitsLength(text) ? text : "";
}

/** Cuts at the last whole word that fits, so a summary never ends inside a word or on stray punctuation. */
export function clipWords(text: string, limit: number) {
	if (text.length <= limit) return text;
	const head = text.slice(0, limit - 1);
	const words = /^\s/.test(text.slice(head.length))
		? head
		: head.replace(/\s+\S*$/, "");
	return `${(words || head).replace(/[\s,;:.·–—-]+$/, "")}…`;
}

export function shortHomeTitle(text: string) {
	if (!text || fitsLength(text)) return text;
	const head = text.slice(0, titleLimitIndex(text, 89));
	const words = /^\s/.test(text.slice(head.length))
		? head
		: head.replace(/\s+\S*$/, "");
	return `${(words || head).replace(/[\s,;:.·–—-]+$/, "")}…`;
}
