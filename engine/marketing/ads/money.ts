export function metaDailyBudget({
	daily_cap_cents,
}: {
	daily_cap_cents: number;
}) {
	return Number((BigInt(daily_cap_cents) * 4n) / 7n);
}

export function costPerLead({
	spend_cents,
	leads,
}: {
	spend_cents: number;
	leads: number;
}) {
	if (leads === 0) return null;
	const count = BigInt(leads);
	return Number((BigInt(spend_cents) + count / 2n) / count);
}
