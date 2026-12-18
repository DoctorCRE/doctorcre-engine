export declare const routeContract: {
  schema: string;
  version: string;
  routes: Record<string, string>;
  redirects: Record<string, string>;
  gatePaths: Record<string, string>;
};
export declare const routeEntries: [path: string, asset: string, gate: string][];
export declare const recordDestinationIcons: Readonly<Record<string, string>>;
export declare const navigationItems: { label: string; href: string; secondary?: boolean; carrOnly?: boolean }[];
export declare function isRetiredPage(path: string): boolean;
export declare function isLegacyDirectoryRef(dataset: string | undefined, value: string): boolean;
export declare function docRequestTarget(pathname: string): { id: string; targetMsgId: string } | null;
export declare function sessionReturnPath(destination: string): string | null;
export declare function proposalReviewHref(proposalId: string, dealId?: string): string;
export declare function dealsPageOrigin(view: string): URL | null;
export declare function returnToDealsPage(origin: URL): void;
export declare function routeKey(pathname: string): string;
export declare function actionLinkRoute(pathname: string): string;
