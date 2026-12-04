import assert from "node:assert/strict";
import test from "node:test";
import { checkFile, matchesFileName } from "./file-check.ts";
import {
	pngFixture,
	sampleJpeg,
	samplePdf,
	samplePng,
} from "./uploads.test-support.ts";

test("valid PDF, PNG and JPEG structures agree with the declared extension and MIME", () => {
	assert.equal(checkFile(samplePdf(), "application/pdf"), true);
	assert.equal(
		checkFile(
			samplePdf("/Info (Ordinary text mentioning /JS)"),
			"application/pdf",
		),
		true,
	);
	assert.equal(checkFile(samplePng, "image/png"), true);
	assert.equal(checkFile(sampleJpeg, "image/jpeg"), true);
	assert.equal(matchesFileName("example.JPEG", "image/jpeg"), true);
	assert.equal(matchesFileName("example.png", "image/jpeg"), false);
	assert.equal(checkFile(samplePng, "image/jpeg"), false);
});

test("DC-4 refuses encrypted and active PDFs and detects false trailers", () => {
	for (const bytes of [
		samplePdf("/Encr#79pt 2 0 R"),
		samplePdf("/JavaScript (example)"),
		Buffer.from("<!doctype html><h1>Example</h1>"),
		Buffer.from("%PDF-1.7\nstartxref\n9\n%%EOF\n"),
		Buffer.concat([samplePdf(), Buffer.from("<svg/>")]),
	])
		assert.equal(checkFile(bytes, "application/pdf"), false);
});

test("DC-4 refuses malformed and oversized image structures", () => {
	assert.equal(checkFile(samplePng.subarray(0, -1), "image/png"), false);
	assert.equal(checkFile(pngFixture(10000), "image/png"), false);
	assert.equal(checkFile(pngFixture(2), "image/png"), false);
	assert.equal(
		checkFile(pngFixture(1, 1, Buffer.from([5, 0, 0, 0])), "image/png"),
		false,
	);
	assert.equal(checkFile(sampleJpeg.subarray(0, -2), "image/jpeg"), false);
	assert.equal(
		checkFile(Buffer.from([255, 216, 255, 217]), "image/jpeg"),
		false,
	);
});
