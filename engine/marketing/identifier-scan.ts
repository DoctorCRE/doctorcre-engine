import { sql, type Transaction } from "kysely";
import type { DB } from "../next-database.d.ts";

const emails = /[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const phones =
	/(?<![\p{L}\p{N}])(?:\+\d{1,3}[ .-]?|1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}(?![\p{L}\p{N}])|(?<![\p{L}\p{N}])\+\d(?:[ .()-]?\d){6,14}(?![\p{L}\p{N}])/gu;

type IdentifierKind = "name" | "email" | "phone" | "address";

function identifierInput(texts: readonly string[]) {
	const searchable = texts
		.flatMap((text) => [
			text,
			...postTextLinks(text).flatMap((link) => {
				try {
					return [decodeURIComponent(link)];
				} catch (error) {
					if (!(error instanceof URIError)) throw error;
					console.warn("Marketing link could not be decoded", {
						kind: "URIError",
					});
					return [];
				}
			}),
		])
		.map((value) => value.normalize("NFKC").toLowerCase().toWellFormed());
	const mail = searchable.flatMap((body) => body.match(emails) ?? []);
	const numbers = searchable.flatMap((body) =>
		Array.from(body.matchAll(phones), ([match]) => {
			const digits = match.replace(/\D/g, "");
			return match.startsWith("+") || digits.length !== 10
				? `+${digits}`
				: `+1${digits}`;
		}),
	);
	return { searchable, mail, numbers };
}

export async function scanPostIdentifierGroups(
	db: Transaction<DB>,
	groups: readonly (readonly string[])[],
) {
	const batches = groups.map((texts, group_id) => ({
		group_id,
		...identifierInput(texts),
	}));
	// Materialize both normalized sides so each comparison only searches the text.
	const { rows } = await sql<{ group_id: number; kind: IdentifierKind }>`
		with batches as (
			select * from jsonb_to_recordset(${JSON.stringify(batches)}::jsonb)
				as batch(group_id integer, searchable text[], mail text[], numbers text[])
		), inputs as materialized (
			select group_id,
				' ' || trim(regexp_replace(lower(normalize(value, NFKC) collate pg_catalog.pg_unicode_fast), '[^[:alnum:]]+', ' ', 'g')) || ' ' as body
			from batches cross join lateral unnest(searchable) as submitted(value)
		), outside_parties as (
			select p.id, p.name from party p
			where not exists (select from app_user u where u.id = p.id and u.is_account_partner)
				and not (p.kind = 'company' and exists (select from social_account a where a.owner_party_id = p.id))
		), stored as (
			select 'name' as kind, name as value from outside_parties
			union select 'address', address from property
		), identifiers as materialized (
			select kind, ' ' || trim(regexp_replace(lower(normalize(value, NFKC) collate pg_catalog.pg_unicode_fast), '[^[:alnum:]]+', ' ', 'g')) || ' ' as value
			from stored
		), matches as (
			select i.group_id, s.kind, s.value from identifiers s
			join inputs i on strpos(i.body, s.value) > 0
			where s.value <> '  '
			union
			select b.group_id, 'email', e.address::text from batches b
			join party_email e on e.address = any(b.mail)
			join outside_parties p on p.id = e.party_id
			union
			select b.group_id, 'phone', n.number::text from batches b
			join party_phone n on n.number = any(b.numbers)
			join outside_parties p on p.id = n.party_id
		)
		select group_id, kind from matches order by group_id, kind, value collate "C"
	`.execute(db);
	return rows;
}

export async function scanPostIdentifiers(
	db: Transaction<DB>,
	texts: readonly string[],
) {
	return (await scanPostIdentifierGroups(db, [texts])).map(({ kind }) => ({
		kind,
	}));
}

// A bare link needs a domain suffix. Dotted brokerage and measurement abbreviations are prose.
export function postTextLinks(text: string): string[] {
	return Array.from(
		text.matchAll(
			/(?<![\w@.])(?:https?:\/\/[^\s<>()]+|(?:www\.[a-z\d-]+|(?:[a-z\d-]+\.)+(?:com|org|net|edu|gov|io|co))\b[^\s<>()]*)/gi,
		),
		([link]) => link.replace(/[.,;:!?]+$/u, ""),
	);
}
