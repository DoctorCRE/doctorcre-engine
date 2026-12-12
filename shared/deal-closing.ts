export type HandoffPacket = {
	items: { label: string; details: string[] }[];
	draft: string;
};

export type ClosingRoom = {
	deal_id: string;
	name: string;
	outcome: "won" | "lost" | null;
	closed_on: string | null;
	warnings: string[];
	closing_packet: HandoffPacket;
	document_packet: HandoffPacket;
};
