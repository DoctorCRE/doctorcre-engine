export type LiveNotice = {
	readonly topic: string;
	readonly id: string;
	readonly version: number | null;
	readonly seq: number;
};

export type LiveNoticeFrame = LiveNotice & { readonly type: "notice" };

export type LiveFrame =
	| {
			readonly type: "hello" | "reset";
			readonly epoch: string;
			readonly seq: number;
	  }
	| LiveNoticeFrame;
