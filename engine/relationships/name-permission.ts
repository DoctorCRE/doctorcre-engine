import { type SqlBool, sql, type Transaction } from "kysely";
import type { Partner } from "../../shared/directory.ts";
import type {
	CommandReceipt,
	Evidence,
} from "../../shared/relationships-core.ts";
import type {
	NamePermissionEndCommand,
	PermissionChannel,
} from "../../shared/relationships-intro.ts";
import { Refusal } from "../answer.ts";
import { homeDate, homeDay } from "../home-steps.ts";
import type { DB } from "../next-database.d.ts";
import { ACTING_USER } from "../next-save.ts";
import { SaveRefusal, sortedHash } from "../save.ts";

const columns = [
	"id",
	"used_at",
	"revoked_at",
	sql<string>`expires_on::text`.as("expires_on"),
] as const;

const versionOf = (permission: {
	id: string;
	used_at: string | null;
	revoked_at: string | null;
	expires_on: string;
}) =>
	sortedHash({
		kind: "name_permission",
		id: permission.id,
		used_at: permission.used_at,
		revoked_at: permission.revoked_at,
		expires_on: permission.expires_on,
	});

/** `id` is the permission's. */
export async function saveNamePermissionEnd(
	tx: Transaction<DB>,
	command: NamePermissionEndCommand & { id: string },
): Promise<CommandReceipt> {
	// Only the partner who was given the name can end it. To anyone else it is not there.
	const permission = await tx
		.selectFrom("name_permission")
		.select(columns)
		.where("id", "=", command.id)
		.where("granted_to_user_id", "=", ACTING_USER)
		.forNoKeyUpdate()
		.executeTakeFirst();
	if (!permission) throw new SaveRefusal(new Refusal(404, "not_found"));
	const current_version = versionOf(permission);
	if (command.version !== current_version)
		throw new SaveRefusal(
			new Refusal(409, "version_conflict", { current_version }),
		);
	const ended = await tx
		.updateTable("name_permission")
		.set({
			[command.as === "used" ? "used_at" : "revoked_at"]: sql<string>`now()`,
		})
		.where("id", "=", permission.id)
		.where("used_at", "is", null)
		.where("revoked_at", "is", null)
		.where(sql<SqlBool>`expires_on > ${homeDay}`)
		.returning(columns)
		.executeTakeFirst();
	if (!ended) throw new SaveRefusal(new Refusal(409, "permission_ended"));
	return { version: versionOf(ended) };
}

const partnerNames: Record<Partner, string> = { joe: "Joe", dell: "Dell" };
const heard: Record<PermissionChannel, string> = {
	call: "on a call",
	text: "by text",
	email: "by email",
	in_person: "in person",
};

type State = "live" | "used" | "revoked" | "expired";
type Told = {
	connector: string;
	target: string;
	partner: string;
	lastDay: string;
};
const sentences: Record<State, (told: Told) => string> = {
	live: ({ connector, target, partner, lastDay }) =>
		`${partner} can use ${connector}'s name with ${target} once, through ${lastDay}.`,
	used: ({ connector, target, partner }) =>
		`${partner} used ${connector}'s name with ${target}.`,
	revoked: ({ connector, target, partner }) =>
		`${partner} can no longer use ${connector}'s name with ${target}.`,
	expired: ({ connector, target, partner, lastDay }) =>
		`${partner} could use ${connector}'s name with ${target} through ${lastDay}.`,
};

export async function readPermissionEvidence(
	db: Transaction<DB>,
	permissionId: string,
): Promise<Evidence | Refusal> {
	const permission = await db
		.selectFrom("name_permission as n")
		.innerJoin("party as connector", "connector.id", "n.connector_party_id")
		.innerJoin("party as target", "target.id", "n.target_party_id")
		.innerJoin("app_user as grantee", "grantee.id", "n.granted_to_user_id")
		.select([
			"n.id",
			"n.channel",
			"connector.name as connector",
			"target.name as target",
			"grantee.slug as granted_to",
			sql<State>`case when n.used_at is not null then 'used' when n.revoked_at is not null then 'revoked'
				when n.expires_on > ${homeDay} then 'live' else 'expired' end`.as(
				"state",
			),
			sql<string>`n.granted_on::text`.as("granted_on"),
			sql<string>`(n.expires_on - 1)::text`.as("last_day"),
			sql<string>`coalesce((coalesce(n.used_at, n.revoked_at) at time zone 'America/Chicago')::date, n.granted_on)::text`.as(
				"on",
			),
			sql<boolean>`n.granted_to_user_id is not distinct from ${ACTING_USER}`.as(
				"can_end",
			),
		])
		.$narrowType<{ channel: PermissionChannel; granted_to: Partner }>()
		.where("n.id", "=", permissionId)
		.executeTakeFirst();
	if (!permission) return new Refusal(404, "not_found");
	const { connector, target, state, granted_to } = permission;
	const partner = partnerNames[granted_to];
	return {
		id: `permission:${permission.id}`,
		sentence: sentences[state]({
			connector,
			target,
			partner,
			lastDay: homeDate(permission.last_day),
		}),
		on: permission.on,
		precision: "day",
		trust: "recorded",
		partner: granted_to,
		provenance: `${connector} told ${partner} ${heard[permission.channel]} on ${homeDate(permission.granted_on)}.`,
		disagreement: null,
		corrections:
			state === "live" && permission.can_end
				? [
						{
							command: "name-permission-end",
							label: "Record use or withdraw",
							blocked: null,
						},
					]
				: [],
	};
}
