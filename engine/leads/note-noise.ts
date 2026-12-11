import { type Expression, sql } from "kysely";

const migrationNotePatterns = [
	String.raw`^\s*roster\s+[CL]-\d+(?:/[CL]-\d+)*(?:\s*\([^)]*\))?(?:\s*[;|].*)?$`,
	String.raw`^\s*⚠\s*(?:NAME-FIXED|EMAIL-UNVERIFIED|shared/placeholder email)\y`,
	String.raw`\y(?:appears in deals\.md|was on the vendor tab)\y`,
	String.raw`^\s*MERGED\s+[^:]+:\s*absorbed C-`,
	String.raw`^\s*Backfilled\s+.+\s+from the Salesforce read\y`,
	String.raw`^\s*Dossier header \(legacy import\)`,
	String.raw`^\s*Fixed tab switching\y`,
].join("|");

export function isVisibleLeadNote(summary: Expression<string | null>) {
	return sql<boolean>`not coalesce(${summary} ~* ${migrationNotePatterns}, false)`;
}
