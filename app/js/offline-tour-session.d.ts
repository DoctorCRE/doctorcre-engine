export type TourDayBinding = { tourId: string; scope: string; userRef: string };
export declare const TOUR_DRAFT_KEYS: { readonly route: string; readonly other: string };
export declare const SESSION_EPOCH_KEY: string;
export declare const TOUR_SIGN_IN_EPOCH_KEY: string;
export declare function sessionEpoch(window: Window): string | null;
export declare function offlineTourSession(window: Window): {
  retireBinding(): void;
  save(binding: TourDayBinding): void;
  read(tourId: string): (TourDayBinding & { epoch: string }) | null;
  revoke(options?: { expectedEpoch?: string | null | undefined }): Promise<void>;
};
