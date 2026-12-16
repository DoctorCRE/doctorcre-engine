import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { transformSync } from "esbuild";

import producerIdentity from "./email-source-disclosure/producer.json" with { type: "json" };

export { producerIdentity };

type Recording = {
  args: Record<string, unknown>;
  rows: unknown[];
  sources: { deal_id: string; activity_id: string }[];
} & (
  | { verb: "preview-email-next-step"; response: { proposal_digest?: string } }
  | { verb: "list-email-proposals"; response: { proposals: { status?: string; id: string }[] } }
);
type Handler = (db: unknown, actor: unknown, args: unknown) => Promise<unknown>;
type Modules = {
  "sha256.ts": { sha256: unknown };
  "calendar-date.ts": { isCalendarDate: unknown };
  "tool-error.ts": { ToolError: unknown };
  "untrusted-text.js": { suspected: unknown };
  "partner-authority.js": Record<string, unknown>;
  "email-next-step.ts": { emailNextStepTools(options: object): { "preview-email-next-step": { handler: Handler } } };
  "email-proposals.js": {
    emailProposalTools(options: {
      ToolError: unknown;
      preview(db: unknown, actor: unknown, verb: string, args: unknown): Promise<unknown>;
    }): { "list-email-proposals": { handler: Handler } };
  };
};
const directory = new URL("./email-source-disclosure/", import.meta.url);
function load<Name extends keyof Modules>(name: Name, dependencies: Record<string, unknown> = {}): Modules[Name] {
  const source = readFileSync(new URL(name + ".txt", directory), "utf8");
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    producerIdentity.files[name],
    name + " producer SHA-256",
  );
  const module = { exports: {} };
  const code = source.replace(/^import .*?;\n/gms, "");
  new Function(
    "module",
    ...Object.keys(dependencies),
    transformSync(code, { loader: name.endsWith(".ts") ? "ts" : "js", format: "cjs" }).code,
  )(module, ...Object.values(dependencies));
  // The hash above pins the CommonJS exports populated by the producer.
  return module.exports as Modules[Name];
}
export async function replay(record: Recording) {
  const unused = () => {
    throw Error("Unexpected producer dependency");
  };
  const { sha256 } = load("sha256.ts");
  const { isCalendarDate } = load("calendar-date.ts");
  const { ToolError } = load("tool-error.ts");
  const { suspected } = load("untrusted-text.js");
  const authority = load("partner-authority.js", { authorizationClassForActor: unused });
  const { emailNextStepTools } = load("email-next-step.ts", {
    sha256,
    isCalendarDate,
    ToolError,
    derivedIdempotencyKey: unused,
  });
  const { emailProposalTools } = load("email-proposals.js", {
    sha256,
    suspected,
    ...authority,
    lockEmailIdentity: unused,
    capturedEmail: unused,
  });
  const preview = emailNextStepTools({})["preview-email-next-step"].handler;
  const actor = { id: "40000000-0000-4000-8000-000000000001", slug: "joe", human: true };
  const db = {
    async query(sql: string, args: unknown[]) {
      if (sql.includes("select p.id,p.version")) return { rows: record.rows };
      if (sql.includes("select d.id as deal_id"))
        return { rows: record.sources.filter((row) => row.deal_id === args[0] && row.activity_id === args[1]) };
      throw Error("Unexpected producer query");
    },
  };
  if (record.verb === "preview-email-next-step") return preview(db, actor, record.args);
  return emailProposalTools({
    ToolError,
    preview: (c, a, verb, args) => {
      assert.equal(verb, "preview-email-next-step");
      return preview(c, a, args);
    },
  })["list-email-proposals"].handler(db, actor, record.args);
}
export function recordings(): Record<string, Recording> {
  return JSON.parse(readFileSync(new URL("recordings.json", directory), "utf8"));
}
export async function checkedResponses(records = recordings()) {
  const result: Record<string, Recording["response"]> = {};
  for (const [name, record] of Object.entries(records)) {
    assert.deepEqual(await replay(record), record.response, name + " equals pinned producer");
    result[name] = record.response;
  }
  return result;
}
