import type { KnowledgeRevisionKey } from "./knowledge.ts";

export type KnowledgeLessonClass = "lesson" | "preference" | "rule";
export type KnowledgeUnitShape = "recording" | "procedure";

export type KnowledgeApplicability = {
	deal_kind?: string | null | undefined;
	practice_type?: string | null | undefined;
	phase?: string | null | undefined;
};

export type KnowledgeCitation = {
	locator: string;
	observed_on: string | null;
};

export type KnowledgeDistilledUnit = {
	child_key: string;
	lesson_class: KnowledgeLessonClass;
	unit: KnowledgeUnitShape;
	title: string;
	topic: string;
	actions: string[];
	applies_to: KnowledgeApplicability;
	timing: string | null;
	exceptions: string[];
	citations: KnowledgeCitation[];
	supersedes_item_ids: string[];
};

export type KnowledgeManifestFile =
	| {
			locator: string;
			access: "obtained";
			fingerprint: string;
			units: KnowledgeDistilledUnit[];
	  }
	| { locator: string; access: "blocked"; reason: string };

export type KnowledgeManifest = {
	manifest_on: string;
	files: KnowledgeManifestFile[];
};

export type KnowledgeRuleConflict = KnowledgeRevisionKey & {
	title: string;
	kind: string;
};

export type KnowledgeRehearsedUnit = KnowledgeDistilledUnit & {
	kind: string;
	notes: string;
	conflicts: KnowledgeRuleConflict[];
	draft: KnowledgeRevisionKey | null;
};

export type KnowledgeRehearsedFile =
	| {
			locator: string;
			outcome: "unchanged" | "new" | "changed";
			fingerprint: string;
			prior_fingerprints: string[];
			units: KnowledgeRehearsedUnit[];
	  }
	| {
			locator: string;
			outcome: "blocked" | "missing";
			reason: string;
			units: [];
	  };

export type KnowledgeManifestRehearsal = {
	manifest_on: string;
	committed: boolean;
	files: KnowledgeRehearsedFile[];
};
