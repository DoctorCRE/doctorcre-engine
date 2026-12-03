type HomeInboxCapabilities = {
	home_mark_drop: boolean;
	home_proposal_drop: boolean;
};

export type HomeInbox<Card> = HomeInboxCapabilities & {
	ok: true;
	schema_version: "home-inbox.v5";
	items: Card[];
	truncated: boolean;
	limit: 1000;
	working_collapsed: true;
};

export type HomeDashboardCard = { card_id: string; item_id: string };

export type HomeCardGroup<Card> = { count: number; items: Card[] };

export type HomeDashboard<Card extends HomeDashboardCard> =
	HomeInboxCapabilities & {
		ok: true;
		reminders: HomeCardGroup<Card>;
		waiting: HomeCardGroup<Card>;
	} & (
			| { schema_version: "home-inbox.v5" }
			| {
					schema_version: "home-inbox.v6";
					inbox: HomeCardGroup<Card>;
					cover?: { user_id: string; name: string } | null;
					attention_sweep?: HomeAttentionSweep | null;
			  }
		);

type HomeAttentionSweep = {
	scheduled_at: string;
	label: string;
	item_ids: string[];
	item_count: number;
};

export type HomeToday<Meetings, Reminders> = {
	ok: true;
	schema_version: "home-today.v1";
	today: string;
	viewer: string;
	owner: string;
	partners: { slug: string; name: string }[];
	meetings: Meetings;
	reminders: Reminders;
};

export type HomeMarkReceipt = { ok: true; item_id: string };
export type ReplyDraftReceipt = {
	draft_id: string;
	version: number;
	existing?: true;
};

export type ProposalDecisionReceipt = {
	proposal_id: string;
	status: string | null;
	decided_at: string | null;
	created: {
		next_step_id?: string | null;
		deal_id?: string | null;
		party_id?: string | null;
		activity_id?: string | null;
	};
	next_step_id?: string;
};
