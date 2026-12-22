import { sql } from "kysely";

function column(name: string, alias?: string) {
	return sql.ref(alias ? [alias, name].join(".") : name);
}

export function isOrdinaryStep(alias?: string) {
	return sql<boolean>`${column("item_title", alias)} is null`;
}

export function isOpenOrdinaryStep(alias?: string) {
	return sql<boolean>`(${column("status", alias)} = 'open' and ${isOrdinaryStep(alias)})`;
}

export function isOrdinaryUnlinkedCallStep(alias?: string) {
	return sql<boolean>`(${isOrdinaryStep(alias)} and ${column("call_activity_id", alias)} is null)`;
}

export function isOpenOrdinaryUnlinkedCallStep(alias?: string) {
	return sql<boolean>`(${isOpenOrdinaryStep(alias)} and ${column("call_activity_id", alias)} is null)`;
}

export function isOpenSingleSlotOrdinaryStep(alias?: string) {
	return sql<boolean>`(${isOpenOrdinaryStep(alias)} and ${column("property_id", alias)} is null)`;
}
