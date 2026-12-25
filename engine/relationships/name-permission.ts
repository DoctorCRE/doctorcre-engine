import type { Transaction } from "kysely";
import type {
	CommandReceipt,
	Evidence,
} from "../../shared/relationships-core.ts";
import type { NamePermissionEndCommand } from "../../shared/relationships-intro.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";
import { SaveRefusal } from "../save.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

/** `id` is the permission's. */
export async function saveNamePermissionEnd(
	_tx: Transaction<DB>,
	_command: NamePermissionEndCommand & { id: string },
): Promise<CommandReceipt> {
	throw new SaveRefusal(unavailable());
}

export async function readPermissionEvidence(
	_db: Transaction<DB>,
	_permissionId: string,
): Promise<Evidence | Refusal> {
	return unavailable();
}
