const COMMERCIAL_LABELS = new Map([
	["Screen clinical fit and use", "Screen site fit and use"],
	["Align practice and property deals", "Align business and property deals"],
	["Healthcare lease review", "Commercial lease review"],
]);

export const playbookStepLabel = (label: string, healthcare: boolean) =>
	healthcare ? label : (COMMERCIAL_LABELS.get(label) ?? label);
