export const portalNoticeBody = {
	message: "New client portal message",
	upload: "A client uploaded a requested file",
} as const;

export type PortalNoticeKind = keyof typeof portalNoticeBody;
