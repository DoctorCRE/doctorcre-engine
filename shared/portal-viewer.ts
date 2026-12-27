export type PortalViewer = {
	name: string;
	preview: boolean;
	app_origin: string | null;
	deals: {
		id: string;
		name: string;
		has_website?: boolean | undefined;
		partner_first_name?: string | null | undefined;
	}[];
};
