type Box = { x: number; y: number; width: number; height: number };
type Point = [number, number];

export type EvidenceRef =
	| {
			kind: "listing";
			documentId: string;
			digest: string;
			page: number;
			anchor: string;
			bounds?: Box | undefined;
			provider: string;
			reportDate?: string | undefined;
	  }
	| {
			kind: "research";
			provider: string;
			recordKey: string;
			field: string;
			asOf?: string | undefined;
			retrievedOn: string;
			dataset: string;
			sourceUrl?: string | undefined;
	  }
	| {
			kind: "partner";
			rowKey: string;
			attestation: string;
			documentId?: string | undefined;
	  };

type Sourced<T, E> = { state: "sourced"; value: T; evidence: [E, ...E[]] };
export type Fact<T, E = EvidenceRef> =
	| Sourced<T, E>
	| {
			state: "conflict";
			choices: [Sourced<T, E>, Sourced<T, E>, ...Sourced<T, E>[]];
	  }
	| {
			state: "unknown";
			reason: "not_reported" | "unavailable" | "unconfirmed";
	  };

type Area = { amount: number; unit: "sq_ft" | "acre" };
type Price = { amount: number; unit: "USD" };
type Rate = {
	amount: number | [number, number];
	unit: "USD_per_sq_ft" | "USD";
	period: "month" | "year";
	basis: "base" | "all_in" | "nnn" | "cam";
};
type AssessedAmount = Price & { taxYear: number };
type Allowance = { amount: number; unit: "USD" | "USD_per_sq_ft" };
export type ListingFacts<E = EvidenceRef> = {
	buildingArea?: Fact<Area, E> | undefined;
	offeredArea?: Fact<Area, E> | undefined;
	leasedArea?: Fact<Area, E> | undefined;
	landArea?: Fact<Area, E> | undefined;
	salePrice?: Fact<Price, E> | undefined;
	leaseRate?: Fact<Rate, E> | undefined;
	operatingExpenses?: Fact<Rate, E> | undefined;
	tenantAllowance?: Fact<Allowance, E> | undefined;
	yearBuilt?: Fact<number, E> | undefined;
	use?: Fact<string, E> | undefined;
	parking?: Fact<string, E> | undefined;
	availability?: Fact<string, E> | undefined;
	parcelId?: Fact<string, E> | undefined;
	ownerOfRecord?: Fact<string, E> | undefined;
	assessedValue?: Fact<AssessedAmount, E> | undefined;
	marketValue?: Fact<AssessedAmount, E> | undefined;
	taxableValue?: Fact<AssessedAmount, E> | undefined;
	landUse?: Fact<string, E> | undefined;
	zoning?: Fact<string[], E> | undefined;
};

type CandidateIdentity = {
	address: {
		street: string;
		city?: string | undefined;
		region?: string | undefined;
		postalCode?: string | undefined;
	};
	suite?: string | undefined;
	listingKey?: string | undefined;
};
type Offering = "sale" | "lease" | "sale_and_lease";
export type CandidateInput = {
	source: EvidenceRef;
	identity: CandidateIdentity;
	propertyId?: string | undefined;
	offering: Offering;
	facts: ListingFacts;
	locator?:
		| {
				point: Point;
				precision: "approximate" | "reviewed_destination";
				source: EvidenceRef;
		  }
		| undefined;
	media: {
		cropId: string;
		kind: "photo" | "floor_plan";
		approval: "held" | "website" | "tour" | "both";
	}[];
};
export type Candidate = CandidateInput & {
	id: string;
	websiteNote?: string | undefined;
};
export type CandidateBatch = { schemaVersion: 1; candidates: CandidateInput[] };

export type Stop = {
	id: string;
	candidateId: string;
	appointmentLocal?: string | undefined;
	visitMinutes?: number | undefined;
	destination:
		| { state: "pending" }
		| { state: "reviewed"; point: Point; address: string; source: EvidenceRef };
};
type TourPlanRef = { planId: string; baseRevision: number };
type Tour = {
	target: { date: string; timeZone: string } | TourPlanRef;
	stops: Stop[];
};
export type Presentation = {
	candidates: Record<string, Candidate>;
	websiteOrder: string[];
	tour?: Tour | undefined;
	brand: { kind: "practice" } | { kind: "approved"; brandId: string };
};

export type ReviewTarget =
	| {
			kind: "website";
			revision: number;
			digest: string;
			websiteBase: { releaseId: string; revision: number } | null;
	  }
	| {
			kind: "tour";
			revision: number;
			digest: string;
			planBase: TourPlanRef | null;
			tourReleaseBase: { releaseId: string; itineraryId: string } | null;
			pdf: string;
	  };

export type PresentationEdit =
	| { op: "dropCandidate"; candidateId: string }
	| {
			op: "setCandidateIdentity";
			candidateId: string;
			identity: CandidateIdentity;
			offering: Offering;
	  }
	| { op: "setWebsiteOrder"; candidateIds: string[] }
	| { op: "setTourOrder"; stopIds: string[] }
	| { op: "setTour"; tour: Tour }
	| { op: "setSourcedFact"; candidateId: string; facts: ListingFacts }
	| { op: "setWebsiteNote"; candidateId: string; note: string | null }
	| {
			op: "setMediaApproval";
			candidateId: string;
			cropId: string;
			approval: "held" | "website" | "tour" | "both";
	  };

type Command = { baseRevision: number; idempotencyKey: string };
export type PresentationCommand =
	| (Command & { command: "stageCandidates"; batch: CandidateBatch })
	| (Command & {
			command: "applyPresentationEdits";
			operations: PresentationEdit[];
	  });

export type PresentationSave = {
	revision: number;
	presentation: Presentation;
	replayed?: true | undefined;
};
export type PresentationDraft = {
	revision: number;
	presentation: Presentation;
	properties: { id: string; address: string; name: string | null }[];
};

type Citation = {
	provider: string;
	reportDate?: string | undefined;
	page?: number | undefined;
};
type ReleaseCandidate = {
	id: string;
	propertyId?: string | undefined;
	identity: Omit<CandidateIdentity, "listingKey">;
	offering: Offering;
	facts: ListingFacts<Citation>;
	locator?:
		| { point: Point; precision: "approximate" | "reviewed_destination" }
		| undefined;
	media: { cropId: string; kind: "photo" | "floor_plan" }[];
	websiteNote?: string | undefined;
};
type ReleaseFields = {
	schemaVersion: 1;
	templateVersion: number;
	brand: {
		name: string;
		disclosure?: string | undefined;
		primaryColor: string;
		accentColor: string;
		logoAssetId?: string | undefined;
	};
	assets: { id: string; sha256: string }[];
};
type WebsiteProjection = ReleaseFields & {
	kind: "website";
	candidates: ReleaseCandidate[];
	compatibility: {
		propertyId: string;
		candidateId: string;
		photoCropId?: string | undefined;
	}[];
};

type WebsiteTarget = Extract<ReviewTarget, { kind: "website" }>;
type TourTarget = Extract<ReviewTarget, { kind: "tour" }>;
export type PresentationReviewRequest =
	| { kind: "website" }
	| { kind: "tour"; pdf: string; timeZone?: string | undefined };
type PresentationAudienceMember = { partyId: string; name: string };
type PresentationSharedProperty = {
	propertyId: string;
	label: string;
	alreadyShared: boolean;
};
type PresentationReviewStop = {
	stopId: string;
	candidateId: string;
	propertyId: string;
	appointmentLocal: string | null;
};
export type PresentationReview =
	| {
			kind: "website";
			target: WebsiteTarget;
			projection: WebsiteProjection;
			audience: PresentationAudienceMember[];
			sharing: PresentationSharedProperty[];
			url: string | null;
	  }
	| {
			kind: "tour";
			target: TourTarget;
			timeZone: string;
			stops: PresentationReviewStop[];
			candidates: ReleaseCandidate[];
			audience: PresentationAudienceMember[];
	  };
export type PresentationPublishRequest =
	| {
			idempotencyKey: string;
			target: WebsiteTarget;
			sharing: { propertyIds: string[]; audience: string[] };
	  }
	| {
			idempotencyKey: string;
			target: TourTarget;
			timeZone?: string | undefined;
	  };
export type PresentationPublication = { replayed?: true | undefined } & (
	| {
			kind: "website";
			releaseId: string;
			websiteRevision: number;
			url: string;
			propertyReleaseIds: string[];
	  }
	| {
			kind: "tour";
			releaseId: string;
			itineraryId: string;
			planId: string;
			planRevision: number;
			pdf: string;
	  }
);
export type PresentationPublicationState = {
	website: {
		releaseId: string;
		websiteRevision: number;
		draftRevision: number | null;
		url: string | null;
	} | null;
	tours: {
		planId: string;
		releaseId: string;
		itineraryId: string;
		planRevision: number;
		draftRevision: number | null;
		pdf: string | null;
	}[];
	sharedProperties: { propertyId: string; releaseId: string }[];
};
