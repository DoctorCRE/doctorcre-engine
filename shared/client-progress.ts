export const progressSections = [
	["achievements", "Completed"],
	["next_actions", "Your next steps"],
	["open_questions", "Open questions"],
	["confirmed_dates", "Confirmed dates"],
] as const;

export type ProgressSection = (typeof progressSections)[number][0];
export type ClientProgress = Record<ProgressSection, string[]>;
export type ProgressChange = {
	section: ProgressSection;
	added: string[];
	removed: string[];
};

/** A prepared update and what changed for the client since the last approved one. */
export type ClientProgressPreview = {
	snapshot_id: string;
	content: string;
	since: string | null;
	changes: ProgressChange[];
	plan_changed: boolean;
};

export type ClientProgressEmail = {
	snapshot_id: string;
	subject: string;
	body: string;
};

export type ClientProgressPortalRelease = {
	snapshot_id: string;
	release_id: string;
};

export const dateLabels: Record<string, string> = {
	loi_expiry: "LOI expires",
	option_notice: "Option notice due",
	lease_commencement: "Lease starts",
	rent_start: "Rent starts",
	lease_end: "Lease ends",
	due_diligence: "Due diligence ends",
	phase_effective_date: "Effective date",
	other: "Key date",
};

const headings = new Map<string, ProgressSection>(
	progressSections.map(([section, heading]) => [heading, section]),
);
const bullet = "- ";

export function emptyProgress(): ClientProgress {
	return {
		achievements: [],
		next_actions: [],
		open_questions: [],
		confirmed_dates: [],
	};
}

/** The progress block leads the client copy; the plan follows unchanged. */
export function renderUpdate(progress: ClientProgress, plan: string) {
	const blocks = progressSections.flatMap(([section, heading]) =>
		progress[section].length
			? [
					[heading, ...progress[section].map((line) => bullet + line)].join(
						"\n",
					),
				]
			: [],
	);
	return [...blocks, plan].join("\n\n");
}

/** Reads back the progress block that renderUpdate wrote; an older copy is all plan. */
export function readUpdate(content: string) {
	const progress = emptyProgress();
	const lines = content.split("\n");
	let at = 0;
	for (;;) {
		const section = headings.get(lines[at] ?? "");
		if (!section || !lines[at + 1]?.startsWith(bullet)) break;
		at += 1;
		while (lines[at]?.startsWith(bullet))
			progress[section].push(lines[at++]?.slice(bullet.length) ?? "");
		if (lines[at] !== "") break;
		at += 1;
	}
	return { progress, plan: lines.slice(at).join("\n") };
}

export function progressChanges(
	previous: ClientProgress,
	current: ClientProgress,
): ProgressChange[] {
	return progressSections.flatMap(([section]) => {
		const before = new Set(previous[section]);
		const after = new Set(current[section]);
		const added = current[section].filter((line) => !before.has(line));
		const removed = previous[section].filter((line) => !after.has(line));
		return added.length || removed.length ? [{ section, added, removed }] : [];
	});
}
