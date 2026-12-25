import type { MouseEvent } from "react";
import type { LineageNode, RefBody } from "../../../../shared/relationships-ref-wire.ts";
import { counted } from "./page-parts.tsx";

const placeOf = ({ party }: LineageNode) => `lineage-${party.id}`;

function jump(event: MouseEvent<HTMLAnchorElement>) {
  // Following the hash would add a history entry that Back has to undo.
  event.preventDefault();
  document.getElementById(event.currentTarget.hash.slice(1))?.focus();
}

function Branch({ node }: { node: LineageNode }) {
  const { party, repeated, deals, children } = node;
  if (repeated)
    return (
      <a href={`#${placeOf(node)}`} onClick={jump}>
        {party.name} is already shown. Go there
      </a>
    );
  return (
    <>
      <strong id={placeOf(node)} tabIndex={-1}>
        {party.name}
      </strong>
      {deals.length > 0 && (
        <ul className="rmap-plain" aria-label={`Deals ${party.name} sent`}>
          {deals.map(({ id, name, client }) => (
            <li key={id}>
              <a href={`/deals?deal=${id}`}>{name}</a>
              <small>{client ? client.name : "client unknown"}</small>
            </li>
          ))}
        </ul>
      )}
      {children.length > 0 && (
        <ul className="rmap-branches" aria-label={`Who ${party.name} led to`}>
          {children.map((child) => (
            <li key={child.party.id}>
              <Branch node={child} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Who this source led to, and the deals each of them sent. */
export function Lineage({ lineage: { root, credited_deals } }: Pick<RefBody, "lineage">) {
  if (root.deals.length + root.children.length === 0) return <p>No deal has {root.party.name} as its saved origin.</p>;
  return (
    <>
      <p className="rmap-counts">{counted(credited_deals, "deal")} in all, each counted once</p>
      <div className="rmap-lineage">
        <Branch node={root} />
      </div>
    </>
  );
}
