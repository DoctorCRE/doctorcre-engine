import { type Expression, sql } from "kysely";

export const CLOSED_PHASES = ["closed", "invoiced"];
export const ENDED_PHASES = [...CLOSED_PHASES, "dead"];

// An imported phase can retain its original capitalization.
export const notEndedPhase = (phase: Expression<string | null>) =>
	sql<boolean>`coalesce(lower(${phase}) not in (${sql.join(ENDED_PHASES)}), true)`;

const importedPhaseIsCurrent = (phaseAt: Expression<string | null>) =>
	sql<boolean>`imported.phase is not null and imported.phase_at is not distinct from ${phaseAt}`;

export const isLostDeal = (
	phase: Expression<string | null>,
	phaseAt: Expression<string | null>,
) => sql<boolean>`case when ${importedPhaseIsCurrent(phaseAt)} then imported.outcome is not distinct from 'lost'
	else ${phase} is not distinct from 'dead' end`;
