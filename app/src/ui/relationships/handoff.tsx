import { type FormEvent, useState } from "react";
import type { CommandBase } from "../../../../shared/relationships-core-wire.ts";
import type {
  ActiveAsk,
  ActivePermission,
  AskBasis,
  AskResponseCommand,
  Connector,
  NamePermissionEndCommand,
  PermissionChannel,
} from "../../../../shared/relationships-intro-wire.ts";
import { businessDay } from "../js/business-date.ts";
import type { HandoffProps } from "./client.ts";
import { Details, type Rows, SaveNotes, useSave } from "./handoff-parts.tsx";
import { day, firmOf, PARTNERS, Sheet } from "./page-parts.tsx";

type About<Kind extends HandoffProps["about"]["kind"]> = Omit<HandoffProps, "about"> &
  Omit<Extract<HandoffProps["about"], { kind: Kind }>, "kind">;

const QUESTIONS: Readonly<Record<AskBasis, string>> = {
  offer: "Make the introduction they offered",
  recheck: "Check it still stands",
  acquaintance: "Would an introduction be welcome?",
  roster: "Do you know them?",
};
const CHANNELS: readonly (readonly [PermissionChannel, label: string])[] = [
  ["call", "Call"],
  ["text", "Text"],
  ["email", "Email"],
  ["in_person", "In person"],
];
const NAME_DAYS = 60;
const addDays = (from: string, count: number) =>
  new Date(Date.parse(from) + count * 86_400_000).toISOString().slice(0, 10);
const lastDay = (expiresOn: string) => day(addDays(expiresOn, -1));

type AskFacts = { id: string; version: string; connector: Connector; target: string };
function askRows({ connector: { connector, firms, facts, limit, handoff, open_ask }, target }: AskFacts): Rows {
  // A shared deal is no reason to name the deal, so a roster ask carries only its question.
  const known = handoff.basis === "roster" ? [] : facts;
  return {
    "Who to ask": `${connector.name} · ${firmOf({ firms })}`,
    About: target,
    Question: QUESTIONS[handoff.basis],
    "Who asks": PARTNERS[handoff.assigned_to.partner],
    ...(known.length > 0 && {
      "On file": known.map(({ text, on }) => `${text} · ${on ? day(on) : "Date unknown"}`).join("; "),
    }),
    ...(limit && handoff.basis !== "roster" && { "Keep in mind": limit }),
    ...(open_ask && {
      "Open ask": `About ${open_ask.target.name}, with ${PARTNERS[open_ask.assigned_to]} since ${day(open_ask.asked_on)}`,
    }),
  };
}

function AskSheet({ api, target, connector, off, refresh, onClose }: About<"ask">) {
  const latest = { id: connector.connector.id, version: connector.handoff.version, connector, target: target.name };
  const saving = useSave<AskFacts>(latest, refresh, onClose);
  const { facts, busy, save } = saving;
  const { handoff, open_ask } = facts.connector;
  const blocked = handoff.blocked ?? (open_ask && "Record the open ask’s answer first.") ?? off;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save(
      {
        connector_party_id: facts.id,
        target_party_id: target.id,
        assigned_to_user_id: handoff.assigned_to.user_id,
        basis: handoff.basis,
        ...(handoff.party_link_id && { party_link_id: handoff.party_link_id }),
      },
      api.ask,
    );
  };
  return (
    <Sheet title={handoff.label} onClose={onClose}>
      <form onSubmit={submit}>
        <Details rows={askRows(facts)} />
        <p>This adds one step to {PARTNERS[handoff.assigned_to.partner]}’s Home. DoctorCRE sends nothing.</p>
        <SaveNotes saving={saving} rowsOf={askRows} off={blocked} refresh={refresh} />
        <button type="submit" className="v2-btn v2-btn--primary" disabled={busy || blocked !== null}>
          {busy ? "Saving…" : handoff.label}
        </button>
      </form>
    </Sheet>
  );
}

type Answer = AskResponseCommand extends infer Command
  ? Command extends AskResponseCommand
    ? Omit<Command, keyof CommandBase>
    : never
  : never;
type Response = AskResponseCommand["response"];
/** Null until there is enough to save. */
function answerOf(response: Response | null, channel: PermissionChannel | null, expires: string): Answer | null {
  if (response !== "use_my_name") return response && { response };
  return channel && { response, channel, ...(expires && { expires_on: expires }) };
}
const RESPONSES: readonly (readonly [Response, label: string, effect: string])[] = [
  ["will_introduce", "Will introduce us", "Records the promise. It is not an introduction yet."],
  ["use_my_name", "Use my name", "Allows their name once, for this introduction only."],
  ["not_now", "Not now", "Closes this ask. They can be asked again later."],
  ["doesnt_know", "Doesn’t know them", "Removes them as a way in."],
];
const askedRows = ({ target, basis, requested_by, assigned_to, asked_on }: ActiveAsk): Rows => ({
  About: target.name,
  Question: QUESTIONS[basis],
  Asked: `${day(asked_on)} by ${PARTNERS[requested_by]}`,
  "Who answers": PARTNERS[assigned_to],
});

function NameLimits({
  channel,
  expires,
  onChannel,
  onExpires,
}: {
  channel: PermissionChannel | null;
  expires: string;
  onChannel: (next: PermissionChannel | null) => void;
  onExpires: (next: string) => void;
}) {
  const today = businessDay();
  const latest = addDays(today, NAME_DAYS);
  return (
    <>
      <label className="rmap-field">
        How can we use it?
        <select
          className="v2-field"
          value={channel ?? ""}
          onChange={({ target }) => onChannel(CHANNELS.find(([value]) => value === target.value)?.[0] ?? null)}
        >
          <option value="">Choose one</option>
          {CHANNELS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="rmap-field">
        Ends on (optional)
        <input
          className="v2-field"
          type="date"
          min={addDays(today, 1)}
          max={latest}
          value={expires}
          onChange={({ target }) => onExpires(target.value)}
        />
        <small>
          A name lasts {NAME_DAYS} days at most. The last day to use this one is {lastDay(expires || latest)}.
        </small>
      </label>
    </>
  );
}

function AnswerSheet({ api, ask, off, refresh, onClose }: About<"answer">) {
  const [response, setResponse] = useState<Response | null>(null);
  const [channel, setChannel] = useState<PermissionChannel | null>(null);
  const [expires, setExpires] = useState("");
  const saving = useSave(ask, refresh, onClose);
  const { facts, busy, save } = saving;
  const blocked = facts.can_answer ? off : `Only ${PARTNERS[facts.assigned_to]} can record this answer.`;
  const answer = answerOf(response, channel, expires);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (answer) void save(answer, (command) => api.askResponse(facts.id, command));
  };
  return (
    <Sheet title={`What did ${facts.connector.name} say?`} onClose={onClose}>
      <form onSubmit={submit}>
        <Details rows={askedRows(facts)} />
        <fieldset disabled={blocked !== null}>
          <legend>Their answer</legend>
          {RESPONSES.map(([value, label, effect]) => (
            <label key={value} className="rmap-choice">
              <input
                type="radio"
                name="ask-response"
                checked={response === value}
                onChange={() => setResponse(value)}
              />
              <span>
                {label}
                <small>{effect}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {response === "use_my_name" && (
          <NameLimits channel={channel} expires={expires} onChannel={setChannel} onExpires={setExpires} />
        )}
        <SaveNotes saving={saving} rowsOf={askedRows} off={blocked} refresh={refresh} />
        <button type="submit" className="v2-btn v2-btn--primary" disabled={!answer || busy || blocked !== null}>
          {busy ? "Saving…" : "Record answer"}
        </button>
      </form>
    </Sheet>
  );
}

const permissionRows = ({ target, granted_to, channel, granted_on, expires_on }: ActivePermission): Rows => ({
  "Use it with": target.name,
  "Given to": PARTNERS[granted_to],
  "How to use it": CHANNELS.find(([value]) => value === channel)?.[1] ?? channel,
  "Given on": day(granted_on),
  Expires: `${day(expires_on)}, usable through ${lastDay(expires_on)}`,
});

function PermissionSheet({ api, permission, off, refresh, onClose }: About<"permission">) {
  const saving = useSave(permission, refresh, onClose);
  const { facts, busy, failed, save } = saving;
  const blocked = facts.can_end ? off : `Only ${PARTNERS[facts.granted_to]} can use or revoke this permission.`;
  const end = (as: NamePermissionEndCommand["as"]) =>
    void save({ as }, (command) => api.endNamePermission(facts.id, command));
  return (
    <Sheet title={`${facts.connector.name} said to use their name`} onClose={onClose}>
      <div className="rmap-evidence-detail">
        <Details rows={permissionRows(facts)} />
        <SaveNotes saving={saving} rowsOf={permissionRows} off={blocked} refresh={refresh} />
        {facts.can_end && failed?.code !== "permission_ended" && (
          <>
            <p>It works once. Using or revoking it ends it for good.</p>
            <fieldset aria-label="End this permission">
              <div className="rmap-actions">
                <button
                  type="button"
                  className="v2-btn v2-btn--primary"
                  disabled={busy || blocked !== null}
                  onClick={() => end("used")}
                >
                  Record use
                </button>
                <button
                  type="button"
                  className="v2-btn v2-btn--secondary"
                  disabled={busy || blocked !== null}
                  onClick={() => end("revoked")}
                >
                  Revoke
                </button>
              </div>
            </fieldset>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** One connector's ask: handing it to a partner, recording the answer, or ending the use of a name. */
export default function Handoff({ about, ...sheet }: HandoffProps) {
  switch (about.kind) {
    case "ask":
      return <AskSheet {...sheet} target={about.target} connector={about.connector} />;
    case "answer":
      return <AnswerSheet {...sheet} ask={about.ask} />;
    case "permission":
      return <PermissionSheet {...sheet} permission={about.permission} />;
  }
}
