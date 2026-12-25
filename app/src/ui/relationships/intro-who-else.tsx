import type { Exclusions, Named } from "../../../../shared/relationships-core-wire.ts";
import type { Connector } from "../../../../shared/relationships-intro-wire.ts";
import { icon } from "../primitives/index.ts";
import { firmOf, Sheet } from "./page-parts.tsx";

type Props = {
  /** Everyone in the comparison with nobody left out. */
  people: Connector[];
  excluded: Exclusions;
  onExclude: (next: Exclusions) => void;
};

const firmsOf = (people: Connector[]) => [
  ...new Map(people.flatMap(({ firms }) => firms.map((firm) => [firm.id, firm]))).values(),
];
const toggled = (ids: string[], id: string) => (ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id]);

/** People and firms to leave out of this comparison. Nothing here is saved. */
export function WhoElseSheet({ people, excluded, onExclude, onClose }: Props & { onClose: () => void }) {
  const choice = (kind: keyof Exclusions, { id, name }: Named, detail?: string) => (
    <label key={id} className="rmap-choice">
      <input
        type="checkbox"
        checked={excluded[kind].includes(id)}
        onChange={() => onExclude({ ...excluded, [kind]: toggled(excluded[kind], id) })}
      />
      <span>
        {name}
        {detail && <small>{detail}</small>}
      </span>
    </label>
  );
  const firms = firmsOf(people);
  return (
    <Sheet title="Who else?" onClose={onClose}>
      <p>Leave someone out to see who is left. Only this comparison changes.</p>
      {firms.length > 0 && (
        <fieldset>
          <legend>Leave out a firm</legend>
          {firms.map((firm) => choice("firms", firm))}
        </fieldset>
      )}
      <fieldset>
        <legend>Leave out a person</legend>
        {people.map((person) => choice("people", person.connector, firmOf(person)))}
      </fieldset>
    </Sheet>
  );
}

export function LeftOut({ people, excluded, onExclude }: Props) {
  if (excluded.people.length + excluded.firms.length === 0) return null;
  const names = new Map(
    [...people.map(({ connector }) => connector), ...firmsOf(people)].map((one) => [one.id, one.name]),
  );
  const chip = (kind: keyof Exclusions, id: string) => {
    const name = names.get(id) ?? (kind === "firms" ? "A firm" : "A person");
    return (
      <span key={id} className="v2-chip">
        {name}
        <button
          type="button"
          aria-label={`Restore ${name}`}
          onClick={() => onExclude({ ...excluded, [kind]: toggled(excluded[kind], id) })}
          ref={(node) => {
            if (node && !node.firstChild) node.append(icon("close"));
          }}
        />
      </span>
    );
  };
  return (
    <fieldset className="rmap-left-out">
      <legend>Left out of this comparison</legend>
      {excluded.firms.map((id) => chip("firms", id))}
      {excluded.people.map((id) => chip("people", id))}
      <button type="button" className="v2-btn v2-btn--quiet" onClick={() => onExclude({ people: [], firms: [] })}>
        Restore all
      </button>
    </fieldset>
  );
}
