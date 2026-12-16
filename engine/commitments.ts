import { sql } from "kysely";

export type MailDirection = "inbound" | "sent";

const autoReplySubject = String.raw`^\s*(automatic reply|auto[- ]?(reply|response)|autoreply|out of (the )?office|ooo\M|away from (the |my )?office)`;
const autoReplyBody = String.raw`\m(i am|i'm|i’m) currently (out of (the )?office|away from (the |my )?(office|desk)|on (vacation|leave|pto))|this is an auto(mated|matic)[- ]?(reply|response|message)`;

/** An out-of-office or automatic response, which never answers or makes a request. */
export const autoReply = (email: string) => sql<boolean>`(
	${sql.ref(`${email}.subject`)} ~* ${autoReplySubject}
	or left(coalesce(${sql.ref(`${email}.authored`)}, ${sql.ref(`${email}.body`)}), 2000) ~* ${autoReplyBody}
)`;
