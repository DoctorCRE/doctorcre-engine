import {
	type Check,
	configured,
	type ProbeConfig,
	ping,
	sample,
} from "./probes.ts";

const MINUTE = 60_000;
const FAILURES_TO_OPEN = 3;

type Incident = {
	id: string;
	first_failure_at: string;
	confirmed_at: string;
	checks: Check[];
} & (
	| { phase: "open"; downSent: boolean }
	| { phase: "recovering"; downSent: boolean; recovered_at: string }
	| { phase: "closed"; recovered_at: string }
);

export type MonitorState = {
	slot: number;
	checkedAt: string;
	checks: Check[];
	streak: { count: number; firstAt: string; failing: Check["name"][] } | null;
	incidents: Incident[];
	delivery: "pending" | "failed" | "done";
};

export type StateStore = {
	get(key: "uptime"): Promise<MonitorState | undefined>;
	put(key: "uptime", state: MonitorState): Promise<void>;
};

const activeIncident = (state: MonitorState) =>
	state.incidents.find((incident) => incident.phase !== "closed");

const canRecover = ({ ok, reason }: Check) =>
	ok === true || (ok === null && reason === "skipped_cadence_interval");

function observe(
	previous: MonitorState | undefined,
	slot: number,
	checks: Check[],
	now: number,
): MonitorState {
	const checkedAt = new Date(now).toISOString();
	const continued = previous?.slot === slot - 1 ? previous.streak : null;
	const failed = checks
		.filter((check) => check.ok === false)
		.map((check) => check.name);
	const skipped = checks.filter((check) => check.ok === null);
	const failing = [
		...failed,
		...skipped
			.map((check) => check.name)
			.filter((name) => continued?.failing.includes(name)),
	];
	const streak =
		failing.length > 0
			? {
					count: (continued?.count ?? 0) + Number(failed.length > 0),
					firstAt: continued?.firstAt ?? checkedAt,
					failing,
				}
			: null;
	const state: MonitorState = {
		slot,
		checkedAt,
		checks,
		streak,
		incidents: (previous?.incidents ?? []).map((incident) => {
			if (incident.phase === "open" && checks.every(canRecover))
				return { ...incident, phase: "recovering", recovered_at: checkedAt };
			if (incident.phase === "recovering" && failed.length) {
				const { recovered_at: _, ...outage } = incident;
				return { ...outage, phase: "open" };
			}
			return incident;
		}),
		delivery: "pending",
	};
	if (streak && streak.count >= FAILURES_TO_OPEN && !activeIncident(state)) {
		state.incidents.push({
			phase: "open",
			id: `uptime-${slot}`,
			first_failure_at: streak.firstAt,
			confirmed_at: checkedAt,
			checks,
			downSent: false,
		});
	}
	return state;
}

function incidentText(incident: Incident) {
	const checks = incident.checks
		.map(({ name, reason }) => `${name}=${reason}`)
		.join(", ");
	const recovery =
		incident.phase === "open" ? "" : ` Recovered ${incident.recovered_at}.`;
	return `DoctorCRE uptime incident ${incident.id}. First failure ${incident.first_failure_at}. Confirmed ${incident.confirmed_at}.${recovery} Checks: ${checks}.`;
}

async function deliver(
	store: StateStore,
	state: MonitorState,
	config: ProbeConfig,
	fetcher: typeof fetch,
) {
	const down = state.incidents.filter(
		(item) => item.phase !== "closed" && !item.downSent,
	);
	if (down.length) {
		await ping(
			config,
			fetcher,
			true,
			`DOWN. ${down.map(incidentText).join("\n")}`,
		);
		state.incidents = state.incidents.map((item) =>
			item.phase === "closed" ? item : { ...item, downSent: true },
		);
		await store.put("uptime", state);
	}
	const active = activeIncident(state);
	if (active?.phase === "open") return;
	const recovered = state.incidents.filter(
		(item) => item.phase === "recovering",
	);
	if (!recovered.length) {
		await ping(
			config,
			fetcher,
			false,
			`Monitor alive. Failure streak ${state.streak?.count ?? 0}/${FAILURES_TO_OPEN}.`,
		);
		return;
	}
	if (!state.checks.every(canRecover)) return;
	await ping(
		config,
		fetcher,
		false,
		`RECOVERED. ${recovered.map(incidentText).join("\n")}`,
	);
	state.incidents = state.incidents.slice(-20).map((item) =>
		item.phase === "recovering"
			? {
					id: item.id,
					first_failure_at: item.first_failure_at,
					confirmed_at: item.confirmed_at,
					checks: item.checks,
					phase: "closed",
					recovered_at: item.recovered_at,
				}
			: item,
	);
}

export async function runMinute(
	store: StateStore,
	config: ProbeConfig,
	fetcher: typeof fetch,
	scheduledTime: number,
	now: () => number,
) {
	const slot = Math.floor(scheduledTime / MINUTE);
	const previous = await store.get("uptime");
	if (
		previous &&
		(slot < previous.slot ||
			(slot === previous.slot && previous.delivery === "done"))
	)
		return;

	let state = previous;
	if (!state || slot > state.slot) {
		const recheckJobs =
			!previous ||
			previous.streak?.failing.includes("engine-jobs") === true ||
			activeIncident(previous)?.checks.some(
				({ name, ok }) => name === "engine-jobs" && ok !== true,
			) === true;
		const checks = await sample(config, fetcher, scheduledTime, recheckJobs);
		state = observe(state, slot, checks, now());
		// Save the observation before either Healthchecks transition can fire.
		await store.put("uptime", state);
	}
	try {
		await deliver(store, state, config, fetcher);
		state.delivery = "done";
	} catch {
		state.delivery = "failed";
	}
	await store.put("uptime", state);
}

export function status(
	state: MonitorState | undefined,
	config: ProbeConfig,
	now: number,
) {
	const active = state ? activeIncident(state) : undefined;
	const pending =
		state?.incidents.filter(
			(item) =>
				item.phase === "recovering" ||
				(item.phase === "open" && !item.downSent),
		).length ?? 0;
	const ready = configured(config);
	const ok = Boolean(
		state &&
			now >= state.slot * MINUTE &&
			now - state.slot * MINUTE < 3 * MINUTE &&
			state.delivery === "done" &&
			state.checks.every((check) => check.ok !== false) &&
			!active &&
			!pending &&
			ready,
	);
	const incident = state?.incidents.at(-1);
	return {
		schema: "doctorcre-uptime.v1",
		ok,
		checked_at: state?.checkedAt ?? null,
		checks: state?.checks ?? [],
		failures: state?.streak?.count ?? 0,
		active_incident: active?.id ?? null,
		last_incident: incident ? { id: incident.id, phase: incident.phase } : null,
		pending_alerts: pending,
		alert_error: state?.delivery === "failed",
		configured: ready,
	};
}
