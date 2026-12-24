import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Partner } from "../../../shared/directory.ts";
import type {
  VendorRelationships as EngineVendorRelationships,
  RelationshipParty,
} from "../../../shared/relationships.ts";
import {
  type VendorWarmPaths,
  WARM_DRAFT_LABEL,
  WARM_PATH_STATUS,
  type WarmDraft,
} from "../../../shared/warm-paths.ts";
import { type CardSectionProps, mountCardSection, OpenControl, OpenedFrame, useRead } from "./client-deals.tsx";
import {
  Box,
  Branch,
  type DiagramClient,
  dated,
  Glyph,
  type GlyphMark,
  type Line,
  WORD,
  withRole,
} from "./deal-diagram.tsx";
import { relationshipMarkContents } from "./relationship-shapes.ts";
import { RelationshipsRecord } from "./relationships/record.tsx";
import { WarmPaths } from "./vendor-relationships-warm.tsx";

export type VendorRelationships = Omit<EngineVendorRelationships, "client_brought_in"> &
  Partial<Pick<EngineVendorRelationships, "client_brought_in">> & { warm_paths?: VendorWarmPaths };

type Introduction = VendorRelationships["sent_us"][number];
type ChosenIntroduction = NonNullable<VendorRelationships["client_brought_in"]>[number];
type TeamIntroduction = VendorRelationships["we_sent_them"][number];
type Deal = NonNullable<Introduction["deal"]>;

const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const partner = (value: unknown): value is Partner | null => value === "joe" || value === "dell" || value === null;
const partyRecord = (value: unknown): value is RelationshipParty =>
  object(value) && typeof value.party_id === "string" && typeof value.name === "string";
const dealRecord = (value: unknown): value is Deal =>
  object(value) && typeof value.id === "string" && typeof value.name === "string" && typeof value.open === "boolean";
const introduction = (value: unknown): value is Introduction =>
  object(value) &&
  typeof value.introduction_id === "string" &&
  partyRecord(value.client) &&
  (value.deal === null || dealRecord(value.deal)) &&
  (value.introduced_on === null || typeof value.introduced_on === "string");
const chosenIntroduction = (value: unknown): value is ChosenIntroduction =>
  introduction(value) && "chosen" in value && typeof value.chosen === "boolean";
const teamIntroduction = (value: unknown): value is TeamIntroduction =>
  chosenIntroduction(value) && "introduced_by" in value && partner(value.introduced_by);
const workedDeal = (value: unknown): value is VendorRelationships["worked_with"][number] =>
  dealRecord(value) && "client" in value && (value.client === null || partyRecord(value.client));

const warmDraft = (entry: unknown): entry is WarmDraft =>
  object(entry) &&
  typeof entry.kind === "string" &&
  Object.hasOwn(WARM_DRAFT_LABEL, entry.kind) &&
  typeof entry.text === "string";
const draftList = (value: unknown): value is WarmDraft[] => Array.isArray(value) && value.every(warmDraft);
const warmPaths = (value: unknown): value is VendorWarmPaths =>
  object(value) &&
  typeof value.status === "string" &&
  Object.hasOwn(WARM_PATH_STATUS, value.status) &&
  draftList(value.drafts) &&
  Array.isArray(value.routes) &&
  value.routes.every(
    (route: unknown) =>
      object(route) &&
      typeof route.id === "string" &&
      typeof route.reason === "string" &&
      Array.isArray(route.via) &&
      route.via.length > 0 &&
      route.via.every(partyRecord) &&
      draftList(route.drafts),
  ) &&
  Array.isArray(value.credits) &&
  value.credits.every(
    (credit: unknown) => object(credit) && typeof credit.maker === "string" && typeof credit.outcomes === "number",
  );

function parseRelationships(value: unknown): VendorRelationships {
  if (
    !object(value) ||
    !partner(value.relationship_partner) ||
    !Array.isArray(value.sent_us) ||
    !value.sent_us.every(introduction) ||
    !Array.isArray(value.we_sent_them) ||
    !value.we_sent_them.every(teamIntroduction) ||
    (value.client_brought_in !== undefined &&
      (!Array.isArray(value.client_brought_in) || !value.client_brought_in.every(chosenIntroduction))) ||
    !Array.isArray(value.worked_with) ||
    !value.worked_with.every(workedDeal) ||
    !Array.isArray(value.knows) ||
    !value.knows.every(partyRecord) ||
    !Array.isArray(value.can_introduce) ||
    !value.can_introduce.every(partyRecord) ||
    (value.warm_paths !== undefined && !warmPaths(value.warm_paths)) ||
    !object(value.counts)
  )
    throw new Error("Invalid vendor relationships response");
  const { sent_us, we_sent_them, chosen, knows } = value.counts;
  if (
    typeof sent_us !== "number" ||
    typeof we_sent_them !== "number" ||
    typeof chosen !== "number" ||
    typeof knows !== "number"
  )
    throw new Error("Invalid vendor relationships counts");
  return {
    relationship_partner: value.relationship_partner,
    sent_us: value.sent_us,
    we_sent_them: value.we_sent_them,
    ...(value.client_brought_in === undefined ? {} : { client_brought_in: value.client_brought_in }),
    worked_with: value.worked_with,
    knows: value.knows,
    can_introduce: value.can_introduce,
    counts: { sent_us, we_sent_them, chosen, knows },
    ...(value.warm_paths === undefined ? {} : { warm_paths: value.warm_paths }),
  };
}

interface Node {
  key: string;
  mark: GlyphMark;
  name: string;
  caption: ReactNode;
  // Shown only in the opened view.
  detail: string | null;
  line: Line;
}
type Side = "left" | "right" | "below";
interface Group {
  label: string;
  side: Side;
  line: Line;
  nodes: Node[];
}

const PARTNER: Record<Partner, string> = { joe: "Joe", dell: "Dell" };
const word = (text: string) => <span className="deal-diagram-word">{text}</span>;
const party =
  (mark: GlyphMark, caption: ReactNode) =>
  (p: RelationshipParty): Node => ({
    key: p.party_id,
    mark,
    name: p.name,
    caption,
    detail: null,
    line: "plain",
  });

function introducedBy(by: Partner | null, on: string | null) {
  if (!by) return "Introduced by: not recorded";
  return dated(`${PARTNER[by]} introduced`, on) || `${PARTNER[by]} introduced`;
}

function groupsOf(read: VendorRelationships): Group[] {
  const groups: Group[] = [
    {
      label: "Sent us",
      side: "left",
      line: "plain",
      nodes: read.sent_us.map(({ introduction_id, client, deal, introduced_on }) => ({
        key: introduction_id,
        mark: deal ? "chosen" : "introduced",
        name: client.name,
        caption: deal ? withRole(deal.name, word(deal.open ? "Open deal" : "Deal closed")) : "No deal yet",
        detail: dated("Sent", introduced_on),
        line: deal ? "chosen" : "plain",
      })),
    },
    {
      label: "We sent them",
      side: "right",
      line: "plain",
      nodes: read.we_sent_them.map(({ introduction_id, client, deal, chosen, introduced_by, introduced_on }) => ({
        key: introduction_id,
        mark: chosen ? "chosen" : "introduced",
        name: client.name,
        caption: withRole(deal?.name ?? null, word(chosen ? WORD.chosen : WORD.introduced)),
        detail: introducedBy(introduced_by, introduced_on),
        line: chosen ? "chosen" : "plain",
      })),
    },
    {
      label: "Client brought in",
      side: "right",
      line: "plain",
      nodes: (read.client_brought_in ?? []).map(({ introduction_id, client, deal, chosen, introduced_on }) => ({
        key: introduction_id,
        mark: chosen ? "chosen" : "introduced",
        name: client.name,
        caption: (
          <>
            {deal && (
              <>
                <a href={`/deals?deal=${encodeURIComponent(deal.id)}`}>{deal.name}</a> ·{" "}
              </>
            )}
            {word(chosen ? WORD.chosen : WORD.introduced)}
          </>
        ),
        detail: dated("Introduced", introduced_on),
        line: chosen ? "chosen" : "plain",
      })),
    },
    {
      label: "On deals, source not recorded",
      side: "right",
      line: "dashed",
      nodes: read.worked_with.map((deal) => ({
        key: deal.id,
        mark: "onDeal",
        name: deal.client?.name ?? deal.name,
        caption: withRole(deal.client && deal.name, word(WORD.onDeal)),
        detail: null,
        line: "dashed",
      })),
    },
    { label: "Knows", side: "below", line: "plain", nodes: read.knows.map(party("knows", null)) },
    {
      label: "Can introduce us to",
      side: "below",
      line: "dashed",
      nodes: read.can_introduce.map(party("offered", "Offered")),
    },
  ];
  return groups.filter((group) => group.nodes.length > 0);
}

const TONE: Partial<Record<GlyphMark, string>> = { knows: "person" };

function GroupBranch({ group, large }: { group: Group; large: boolean }) {
  return (
    <li data-line={group.line} className="deal-diagram-junction">
      <span>
        {group.label} <span className="vendor-diagram-count">{group.nodes.length}</span>
      </span>
      <ul data-line={group.line}>
        {group.nodes.map((node) => (
          <Branch key={node.key} line={node.line}>
            <Box
              tone={TONE[node.mark] ?? node.mark}
              lead={<Glyph mark={node.mark} />}
              name={node.name}
              caption={node.caption}
              detail={large ? node.detail : null}
            />
          </Branch>
        ))}
      </ul>
    </li>
  );
}

function PartnerBox({ partner }: { partner: Partner }) {
  const lead = (
    <span className="deal-diagram-initial" aria-hidden="true">
      {PARTNER[partner][0]}
    </span>
  );
  return <Box tone="person" lead={lead} name={PARTNER[partner]} caption={null} />;
}

interface DiagramProps {
  vendor: DiagramClient;
  partner: Partner | null;
  groups: Group[];
}

function RelationshipShape({ relationship }: { relationship: DiagramClient["relationship"] }) {
  if (!relationship) return null;
  return (
    <svg
      className="rel-shape"
      data-relationship={relationship}
      viewBox="0 0 12 12"
      aria-hidden="true"
      ref={(svg) => {
        if (svg) svg.replaceChildren(...relationshipMarkContents(svg.ownerDocument, relationship));
      }}
    />
  );
}

const top = (vendor: DiagramClient, lead: ReactNode = null) => (
  <Box tone="client" lead={lead} name={vendor.name} caption="Vendor" />
);

function CardTree({ vendor, partner, groups }: DiagramProps) {
  return (
    <div className="deal-diagram vendor-diagram">
      {top(vendor)}
      <ul>
        {partner && (
          <Branch line="plain">
            <PartnerBox partner={partner} />
          </Branch>
        )}
        {groups.map((group) => (
          <GroupBranch key={group.label} group={group} large={false} />
        ))}
      </ul>
    </div>
  );
}

// Curves from the vendor to every box beside it, measured after layout.
function useLinks(frame: RefObject<HTMLDivElement | null>, vendor: RefObject<HTMLDivElement | null>) {
  const [links, setLinks] = useState<{ d: string; line: string }[]>([]);
  useLayoutEffect(() => {
    const root = frame.current;
    const hub = vendor.current;
    if (!root || !hub) return;
    const draw = () => {
      const origin = root.getBoundingClientRect();
      const from = hub.getBoundingClientRect();
      const y1 = from.top + from.height / 2 - origin.top;
      const items = root.querySelectorAll<HTMLElement>("[data-side] li:not(.deal-diagram-junction)");
      setLinks(
        [...items].map((item) => {
          const box = item.getBoundingClientRect();
          const left = item.closest("[data-side]")?.getAttribute("data-side") === "left";
          const x1 = (left ? from.left : from.right) - origin.left;
          const x2 = (left ? box.right : box.left) - origin.left;
          const y2 = box.top + box.height / 2 - origin.top;
          const bend = (x1 + x2) / 2;
          return { d: `M${x1} ${y1}C${bend} ${y1} ${bend} ${y2} ${x2} ${y2}`, line: item.dataset.line ?? "plain" };
        }),
      );
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(root);
    return () => observer.disconnect();
  }, [frame, vendor]);
  return links;
}

function SidesView({ vendor, partner, groups }: DiagramProps) {
  const frame = useRef<HTMLDivElement>(null);
  const hub = useRef<HTMLDivElement>(null);
  const links = useLinks(frame, hub);
  const side = (name: Side) =>
    groups.filter((group) => group.side === name).map((group) => <GroupBranch key={group.label} group={group} large />);
  const below = side("below");
  return (
    <div className="deal-diagram vendor-diagram" data-size="sides" ref={frame}>
      <svg className="vendor-diagram-links" aria-hidden="true">
        {links.map((link) => (
          <path key={link.d} d={link.d} data-line={link.line} />
        ))}
      </svg>
      <ul data-side="left">{side("left")}</ul>
      <div className="vendor-diagram-middle">
        {partner && (
          <div className="vendor-diagram-partner">
            <PartnerBox partner={partner} />
          </div>
        )}
        <div ref={hub}>{top(vendor, <RelationshipShape relationship={vendor.relationship} />)}</div>
        {below.length > 0 && <ul>{below}</ul>}
      </div>
      <ul data-side="right">{side("right")}</ul>
    </div>
  );
}

export { defineClientRelationships } from "./relationships/record.tsx";

function VendorRelationshipsSection(props: CardSectionProps<VendorRelationships>) {
  return (
    <>
      <RelationshipsRecord subject={{ kind: "party", id: props.subject.id, context: "vendor" }} />
      <IntroductionHistory {...props} />
    </>
  );
}

function IntroductionHistory({ subject, load, stage }: CardSectionProps<VendorRelationships>) {
  const [read, reload] = useRead(load);
  const [opened, setOpened] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const heading = <h4>Introduction history</h4>;
  if (read.state === "loading")
    return (
      <>
        <header className="client-deal-head">{heading}</header>
        <p className="record-note">Loading relationships…</p>
      </>
    );
  if (read.state === "failed")
    return (
      <>
        <header className="client-deal-head">{heading}</header>
        <p className="record-note">
          Couldn't load relationships.{" "}
          <button type="button" className="client-deals-retry" onClick={reload}>
            Try again
          </button>
        </p>
      </>
    );
  const groups = groupsOf(read.value);
  const { counts, warm_paths } = read.value;
  const refresh = () => {
    setOpened(false);
    reload();
  };
  const paths = warm_paths && <WarmPaths read={warm_paths} refresh={refresh} />;
  if (groups.length === 0)
    return (
      <>
        <header className="client-deal-head">{heading}</header>
        {paths}
      </>
    );
  const diagram = { vendor: subject, partner: read.value.relationship_partner, groups };
  const close = () => {
    setOpened(false);
    opener.current?.focus();
  };
  return (
    <>
      <header className="client-deal-head">
        {heading}
        <OpenControl
          label={`Open ${subject.name}'s relationships large`}
          expanded={opened}
          opener={opener}
          open={() => setOpened(true)}
        />
      </header>
      <p className="vendor-diagram-counts">
        {(
          [
            ["Sent us", counts.sent_us],
            ["We sent them", counts.we_sent_them],
            ["Chosen", counts.chosen],
            ["Knows", counts.knows],
          ] as const
        ).map(([label, count]) => (
          <span key={label}>
            {label} <b>{count}</b>
          </span>
        ))}
      </p>
      <CardTree {...diagram} />
      {paths}
      {opened &&
        createPortal(
          <OpenedFrame
            label={`${subject.name} relationships`}
            title={
              <>
                <b>{subject.name}</b>
                <span>Relationships</span>
              </>
            }
            close={close}
          >
            <SidesView {...diagram} />
          </OpenedFrame>,
          stage,
        )}
    </>
  );
}

export const mountVendorRelationships = (host: HTMLElement, props: CardSectionProps<unknown>) =>
  mountCardSection(host, VendorRelationshipsSection, {
    ...props,
    load: async (signal) => parseRelationships(await props.load(signal)),
  });
