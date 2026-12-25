import type { Transaction } from "kysely";
import type {
	CoverageBook,
	CoverageBookQuery,
	OriginReviewPage,
} from "../../shared/relationships-coverage.ts";
import type { ReviewQuery } from "../../shared/relationships-review.ts";
import { Refusal } from "../answer.ts";
import type { DB } from "../next-database.d.ts";

const unavailable = () => new Refusal(404, "view_unavailable");

export async function readCoverageBook(
	_db: Transaction<DB>,
	_query: CoverageBookQuery,
): Promise<CoverageBook | Refusal> {
	return unavailable();
}

export async function readOriginReview(
	_db: Transaction<DB>,
	_query: ReviewQuery & { mode: "origins" },
): Promise<OriginReviewPage | Refusal> {
	return unavailable();
}
