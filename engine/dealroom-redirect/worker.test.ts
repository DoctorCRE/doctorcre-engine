import assert from "node:assert/strict";
import test from "node:test";
import worker from "./worker.ts";

const BOOKMARK_ORIGIN = "https://dealroom.example.test";
const DESTINATION = "https://app.doctorcre.com/deals";
const bookmarks = [
	"/",
	"/index.html",
	"/deals",
	"/leads",
	"/leads.html",
	"/workspace",
	"/workspace.html",
	"/system-work.html",
	"/room.html",
	"/queue.html",
	"/auth/login",
	"/auth/reauth",
];

for (const method of ["GET", "HEAD"]) {
	for (const path of bookmarks) {
		test(`${method} ${path} redirects to the Deals board`, () => {
			const response = worker.fetch(
				new Request(`${BOOKMARK_ORIGIN}${path}`, { method }),
				{},
			);
			assert.equal(response.status, 302);
			assert.equal(response.headers.get("Location"), DESTINATION);
			assert.equal(response.headers.get("Cache-Control"), "no-store");
		});
	}

	for (const path of [
		"/api/deals",
		"/api/",
		"/mcp",
		"/nonexistent",
		"/assets/app.js",
		"/deals/",
		"/auth/login/",
		"/index.html/",
	]) {
		test(`${method} ${path} returns 404`, () => {
			const response = worker.fetch(
				new Request(`${BOOKMARK_ORIGIN}${path}`, { method }),
				{},
			);
			assert.equal(response.status, 404);
			assert.equal(response.headers.get("Location"), null);
			assert.equal(response.headers.get("Cache-Control"), "no-store");
		});
	}
}

test("a legacy bookmark redirects without its query string", () => {
	const response = worker.fetch(
		new Request(`${BOOKMARK_ORIGIN}/deals?foo=bar`),
		{},
	);
	assert.equal(response.status, 302);
	assert.equal(response.headers.get("Location"), DESTINATION);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("a configured App origin with a trailing slash redirects to /deals", () => {
	const response = worker.fetch(new Request(`${BOOKMARK_ORIGIN}/`), {
		PRIMARY_ORIGIN: "https://app.example.test/",
	});
	assert.equal(response.status, 302);
	assert.equal(
		response.headers.get("Location"),
		"https://app.example.test/deals",
	);
	assert.equal(response.headers.get("Cache-Control"), "no-store");
});

for (const method of ["POST", "PUT", "DELETE", "PATCH", "OPTIONS"]) {
	test(`${method} /deals returns 404`, () => {
		const response = worker.fetch(
			new Request(`${BOOKMARK_ORIGIN}/deals`, { method }),
			{},
		);
		assert.equal(response.status, 404);
		assert.equal(response.headers.get("Location"), null);
		assert.equal(response.headers.get("Cache-Control"), "no-store");
	});
}
