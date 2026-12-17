import type { Transaction } from "kysely";
import { WEEKLY_UNSAFE_COPY } from "../../shared/weekly-update-wire.ts";
import { Refusal } from "../answer.ts";
import type { DocEmailDraft } from "../doc-email-draft.ts";
import { docLinkOwnerTransaction } from "../doc-link.ts";
import type { DB } from "../next-database.d.ts";
import { sortedHash } from "../save.ts";
import { isArguments } from "../save-door.ts";
import { checkWeeklyCopy, copyUnits } from "./copy.ts";
import { checkPreparedCopy } from "./prepare.ts";
import {
	findWeeklyUpdateForDraft,
	readTurnWeeklyFacts,
	readWeeklyCopyContext,
} from "./review.ts";

type Tx = Transaction<DB>;

export type WeeklyReleaseRow = {
	approved_revision: number;
	mailbox_user_id: string;
	manifest: unknown;
	manifest_sha256: string;
};

export type WeeklyReleaseVerdict =
	| { kind: "not_weekly" }
	| { kind: "current" }
	| { kind: "refused"; refusal: Refusal; reason: string };

const refuse = (version: number, reason: string): WeeklyReleaseVerdict => ({
	kind: "refused",
	reason,
	refusal: new Refusal(409, "draft_changed", { version, reason }),
});

function manifestMatchesWeekly(
	doc: DocEmailDraft,
	address: string,
	dealId: string,
	release: WeeklyReleaseRow,
): { ok: true; cc: string } | { ok: false } {
	const { manifest } = release;
	if (!isArguments(manifest)) return { ok: false };
	if (sortedHash(manifest) !== release.manifest_sha256) return { ok: false };
	if (
		manifest.kind !== "doc_new_email" ||
		manifest.doc_email_draft_id !== doc.id ||
		manifest.mailbox_user_id !== doc.owner_user_id ||
		manifest.approval_id !== doc.approval_id ||
		manifest.target_kind !== "deal" ||
		manifest.target_id !== dealId ||
		manifest.to !== address ||
		manifest.subject !== doc.subject ||
		manifest.body !== doc.body ||
		typeof manifest.cc !== "string" ||
		!manifest.cc ||
		!Array.isArray(manifest.attachments) ||
		manifest.attachments.length !== 0
	)
		return { ok: false };
	return { ok: true, cc: manifest.cc };
}

// Rechecks the current weekly basis, approved work, zero attachments, exact
// immutable manifest, partner CC, and deterministic copy units at retry and
// final dispatch.
export async function checkWeeklyRelease(
	tx: Tx,
	doc: DocEmailDraft,
	release: WeeklyReleaseRow,
): Promise<WeeklyReleaseVerdict> {
	const update = await findWeeklyUpdateForDraft(tx, doc.id);
	if (!update) return { kind: "not_weekly" };
	const version = release.approved_revision;
	if (
		update.retired_at !== null ||
		!update.event_id ||
		!doc.approval_id ||
		doc.target_kind !== "deal" ||
		doc.target_id !== update.deal_id ||
		doc.recipients.length !== 1 ||
		doc.recipients[0] !== update.address ||
		doc.document_ids.length !== 0
	)
		return refuse(version, "weekly_basis_changed");

	const work = await tx
		.selectFrom("doc_work")
		.select("state")
		.where("event_id", "=", update.event_id)
		.where("owner_user_id", "=", doc.owner_user_id)
		.executeTakeFirst();
	if (work?.state !== "approved")
		return refuse(version, "weekly_basis_changed");

	const manifest = manifestMatchesWeekly(
		doc,
		update.address,
		update.deal_id,
		release,
	);
	if (!manifest.ok) return refuse(version, "weekly_manifest_changed");

	const facts = await readTurnWeeklyFacts(tx, doc.id, doc.owner_user_id);
	const checked = await checkPreparedCopy(tx, update.id, facts);
	if (checked.state !== "current")
		return refuse(version, "weekly_basis_changed");
	if (manifest.cc !== checked.reader.cc)
		return refuse(version, "partner_cc_changed");

	const context = await readWeeklyCopyContext(
		tx,
		update.call_id,
		doc.owner_user_id,
	);
	if (!context) return refuse(version, "weekly_basis_changed");
	const units = copyUnits(checked.packet, {
		reader_name: checked.reader.name,
		...context,
	});
	if (
		checkWeeklyCopy(units, { subject: doc.subject, body: doc.body }).state !==
		"current"
	)
		return refuse(version, WEEKLY_UNSAFE_COPY);

	return { kind: "current" };
}

export function ownerWeeklyReleaseCheck(
	connection: string,
	doc: DocEmailDraft,
	release: WeeklyReleaseRow,
): Promise<WeeklyReleaseVerdict> {
	return docLinkOwnerTransaction(connection, doc.owner_user_id, (tx) =>
		checkWeeklyRelease(tx, doc, release),
	);
}
