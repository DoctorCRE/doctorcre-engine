import type { EvidenceId, Fact, Named } from "../../../../shared/relationships-core-wire.ts";
import type {
  ActiveAsk,
  ActivePermission,
  AskBasis,
  AskResponse,
  Connector,
  IntroBody,
  PermissionChannel,
  RouteOption,
} from "../../../../shared/relationships-intro-wire.ts";
import { addDays } from "../js/calendar-model.ts";
import type { HandoffProps } from "./client.ts";
import { day, Facts, firmOf, PARTNERS } from "./page-parts.tsx";

type Route = Extract<RouteOption, { kind: "connector" }>;
export type FactProps = { chosen: EvidenceId | null; onFact: (id: EvidenceId) => void };
export type Handing = { off: string | null; onHandoff: (about: HandoffProps["about"]) => void };

const isRoute = (option: RouteOption): option is Route => option.kind === "connector";
/** Everyone who may know the target, whether or not they are a way in. */
export const connectorsOf = ({ shown, rest, someone_to_ask }: IntroBody): Connector[] => [
  ...[...shown, ...rest].filter(isRoute),
  ...someone_to_ask,
];

const BASES: Readonly<Record<AskBasis, string>> = {
  offer: "Offered to introduce us",
  recheck: "Offered before. Check that it still stands",
  acquaintance: "They know each other. Ask whether a call would be welcome",
  roster: "Do you know them?",
};
const CHANNELS: Readonly<Record<PermissionChannel, string>> = {
  call: "on a call",
  text: "in a text",
  email: "in an email",
  in_person: "in person",
};
const ANSWERS: Readonly<Record<AskResponse, string>> = {
  will_introduce: "said they will introduce us",
  use_my_name: "said to use their name",
  not_now: "said not now",
  doesnt_know: "said they don’t know them",
  step_closed: "was not heard from. The ask closed without an answer",
};

const recorded = (id: EvidenceId, text: string, on: string, partner: Fact["partner"]): Fact => ({
  id,
  text,
  on,
  precision: "day",
  trust: "recorded",
  partner,
});
const askFact = ({ id, connector, target, assigned_to, asked_on }: ActiveAsk) =>
  recorded(
    `ask:${id}`,
    `Open ask: ${PARTNERS[assigned_to]} is asking ${connector.name} about ${target.name}`,
    asked_on,
    assigned_to,
  );
const permissionFact = ({ id, connector, granted_to, channel, granted_on, expires_on }: ActivePermission) =>
  recorded(
    `permission:${id}`,
    `${PARTNERS[granted_to]} can use ${connector.name}’s name once ${CHANNELS[channel]}, through ${day(addDays(expires_on, -1))}`,
    granted_on,
    granted_to,
  );

type Move = { about: HandoffProps["about"]; label: string; blocked: string | null };
/** Where things stand, and the one thing this viewer can do about it. */
type Standing = { fact: Fact | null; move: Move | null };

const onAsk = (ask: ActiveAsk): Standing => ({
  fact: askFact(ask),
  move: ask.can_answer ? { about: { kind: "answer", ask }, label: "Record answer", blocked: null } : null,
});
const onPermission = (permission: ActivePermission): Standing => ({
  fact: permissionFact(permission),
  move: permission.can_end
    ? { about: { kind: "permission", permission }, label: "Update permission", blocked: null }
    : null,
});

/** An open ask comes first, then a name that can be used, then a new ask. A connector never offers two. */
function standingWith(connector: Connector, permission: ActivePermission | null, target: Named): Standing {
  const { open_ask, last_answer, handoff } = connector;
  if (open_ask) return onAsk(open_ask);
  if (permission) return onPermission(permission);
  return {
    fact:
      last_answer &&
      recorded(
        `ask:${last_answer.ask_id}`,
        `${connector.connector.name} ${ANSWERS[last_answer.response]}`,
        last_answer.on,
        last_answer.partner,
      ),
    move: { about: { kind: "ask", target, connector }, label: handoff.label, blocked: handoff.blocked },
  };
}

/** The asks and permissions these rows already show, by id. */
export const openIn = (routes: RouteOption[], toAsk: Connector[]) =>
  new Set([
    ...routes.filter(isRoute).map(({ open_ask, permission }) => (open_ask ?? permission)?.id),
    ...toAsk.map(({ open_ask }) => open_ask?.id),
  ]);

function MoveButton({
  move: { about, label, blocked },
  id,
  primary,
  off,
  onHandoff,
}: { move: Move; id: string; primary: boolean } & Handing) {
  return (
    <div className="rmap-action">
      <button
        type="button"
        id={`move-${id}`}
        className={`v2-btn ${primary ? "v2-btn--primary" : "v2-btn--secondary"}`}
        disabled={Boolean(blocked ?? off)}
        aria-describedby={
          blocked ? `connector-${id} blocked-${id}` : off ? `connector-${id} rmapBlocked` : `connector-${id}`
        }
        onClick={() => onHandoff(about)}
      >
        {label}
      </button>
      {blocked && <p id={`blocked-${id}`}>{blocked}</p>}
    </div>
  );
}

const FirstSentence = ({ children }: { children: string }) => (
  <p className="rmap-first">
    <small>First sentence</small> {children}
  </p>
);

function ConnectorOption({
  connector: option,
  route,
  target,
  primary,
  onLeaveOut,
  chosen,
  onFact,
  ...handing
}: {
  connector: Connector;
  /** Null when they are only someone to ask. */
  route: Route | null;
  target: Named;
  primary: boolean;
  onLeaveOut: (id: string) => void;
} & FactProps &
  Handing) {
  const { connector, limit, handoff } = option;
  const { fact, move } = standingWith(option, route?.permission ?? null, target);
  const facts = [...(fact ? [fact] : []), ...option.facts.filter(({ id }) => id !== fact?.id)];
  return (
    <li className="rmap-candidate">
      <h4 id={`connector-${connector.id}`}>
        {connector.name} <small>{firmOf(option)}</small>
      </h4>
      <button
        type="button"
        className="v2-btn v2-btn--quiet"
        aria-label={`Leave out ${connector.name}`}
        onClick={() => onLeaveOut(connector.id)}
      >
        Leave out
      </button>
      <p>
        {BASES[handoff.basis]}
        {route?.offered_to && ` · The offer was to ${PARTNERS[route.offered_to]}`}
      </p>
      {limit && <p className="rmap-limit">{limit}</p>}
      <Facts facts={facts} place={connector.id} chosen={chosen} onFact={onFact} />
      {route && <FirstSentence>{route.first_sentence}</FirstSentence>}
      {move && <MoveButton move={move} id={connector.id} primary={primary} {...handing} />}
    </li>
  );
}

type ListProps = { target: Named; onLeaveOut: (id: string) => void } & FactProps & Handing;

/** The direct conversation first, then one connector each. */
export function Routes({ options, target, ...props }: { options: RouteOption[] } & ListProps) {
  const [first] = options;
  return (
    <ul>
      {options.map((option) =>
        option.kind === "direct" ? (
          <li key={`direct-${option.partner}`} className="rmap-candidate">
            <h4>
              {PARTNERS[option.partner]} already talks with them <small>Direct conversation</small>
            </h4>
            {option.limit && <p className="rmap-limit">{option.limit}</p>}
            <Facts
              facts={option.facts}
              place={`direct-${option.partner}`}
              chosen={props.chosen}
              onFact={props.onFact}
            />
            <FirstSentence>{option.first_sentence}</FirstSentence>
          </li>
        ) : (
          <ConnectorOption
            key={option.connector.id}
            connector={option}
            route={option}
            target={target}
            primary={option === first}
            {...props}
          />
        ),
      )}
    </ul>
  );
}

export const PeopleToAsk = ({ people, ...props }: { people: Connector[] } & ListProps) => (
  <ul>
    {people.map((person) => (
      <ConnectorOption key={person.connector.id} connector={person} route={null} primary={false} {...props} />
    ))}
  </ul>
);

/** Asks and names still open that no row on screen shows. */
export function StillOpen({
  asks,
  permissions,
  chosen,
  onFact,
  ...handing
}: { asks: ActiveAsk[]; permissions: ActivePermission[] } & FactProps & Handing) {
  if (asks.length + permissions.length === 0) return null;
  const open = [
    ...asks.map((ask) => ({ id: ask.id, name: ask.connector.name, ...onAsk(ask) })),
    ...permissions.map((one) => ({ id: one.id, name: one.connector.name, ...onPermission(one) })),
  ];
  return (
    <section aria-labelledby="rmapStillOpen">
      <h3 id="rmapStillOpen">Still open</h3>
      <ul>
        {open.map(({ id, name, fact, move }) => (
          <li key={id} className="rmap-candidate">
            <h4 id={`connector-${id}`}>{name}</h4>
            {fact && <Facts facts={[fact]} place="open" chosen={chosen} onFact={onFact} />}
            {move && <MoveButton move={move} id={id} primary={false} {...handing} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
