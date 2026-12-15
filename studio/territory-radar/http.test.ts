import assert from "node:assert/strict";
import { test } from "node:test";
import { createRadarHttp, isPublicIp } from "./http.ts";

const publicV4 = "93.184.216.34";
const publicV6 = "2606:2800:220:1:248:1893:25c8:1946";

test("blocks every non-public IPv4 range", () => {
	for (const address of [
		"0.0.0.0",
		"0.1.2.3",
		"10.0.0.1",
		"100.64.0.1",
		"100.127.255.255",
		"127.0.0.1",
		"127.255.255.254",
		"169.254.169.254",
		"172.16.0.1",
		"172.31.255.255",
		"192.0.0.1",
		"192.0.2.1",
		"192.168.1.1",
		"198.18.0.1",
		"198.19.255.255",
		"198.51.100.1",
		"203.0.113.1",
		"224.0.0.1",
		"239.255.255.255",
		"240.0.0.1",
		"255.255.255.255",
	]) {
		assert.equal(isPublicIp(address), false, address);
	}
});

test("blocks every non-public IPv6 range and IPv4 smuggled inside one", () => {
	for (const address of [
		"::",
		"::1",
		"fc00::1",
		"fd12::1",
		"fe80::1",
		"fe80::1%eth0",
		"2606:2800:220:1::1%eth0",
		"ff02::1",
		"100::1",
		"2001:db8::1",
		"::ffff:127.0.0.1",
		"::ffff:7f00:1",
		"::ffff:10.0.0.1",
		"::ffff:169.254.169.254",
		"::ffff:a9fe:a9fe",
		"::127.0.0.1",
		"64:ff9b::127.0.0.1",
		"64:ff9b::a9fe:a9fe",
		"64:ff9b:1::1",
		"2002:7f00:1::",
		"2001::1",
		"not an address",
		"1.2.3",
		"",
	]) {
		assert.equal(isPublicIp(address), false, address);
	}
});

test("allows public IPv4 and IPv6 addresses", () => {
	for (const address of [
		publicV4,
		"8.8.8.8",
		"100.63.255.255",
		"172.32.0.1",
		"192.169.0.1",
		"198.20.0.1",
		"223.255.255.255",
		publicV6,
		"2a00:1450:4001:81b::200e",
		"::ffff:8.8.8.8",
		"64:ff9b::808:808",
		"2002:808:808::",
	]) {
		assert.equal(isPublicIp(address), true, address);
	}
});

function guardedHttp(
	reply: (request: Request) => Response,
	addresses: Record<string, string[]> = {},
) {
	const fetched: string[] = [];
	const looked: { hostname: string; options: unknown }[] = [];
	const http = createRadarHttp({
		fetcher: async (input, init) => {
			const request = new Request(input, init);
			fetched.push(request.url);
			return reply(request);
		},
		lookup: async (hostname, options) => {
			looked.push({ hostname, options });
			return (addresses[hostname] ?? []).map((address) => ({
				address,
				family: address.includes(":") ? 6 : 4,
			}));
		},
		sleep: async () => undefined,
	});
	return { http, fetched, looked };
}

test("fetches a public host after resolving every address", async () => {
	const { http, fetched, looked } = guardedHttp(() => new Response("ok"), {
		"news.example.test": [publicV4, publicV6],
	});
	const response = await http.text("https://news.example.test/feed");
	assert.equal(response.kind === "ok" && response.body, "ok");
	assert.deepEqual(fetched, ["https://news.example.test/feed"]);
	assert.deepEqual(looked, [
		{
			hostname: "news.example.test",
			options: { all: true, verbatim: true },
		},
	]);
});

test("fetches public IP literals without a lookup", async () => {
	const { http, fetched, looked } = guardedHttp(() => new Response("ok"));
	await http.text(`http://${publicV4}/feed`);
	await http.text(`http://[${publicV6}]/feed`);
	assert.deepEqual(fetched, [
		`http://${publicV4}/feed`,
		`http://[${publicV6}]/feed`,
	]);
	assert.deepEqual(looked, []);
});

test("refuses private, loopback and local destinations before any request", async () => {
	for (const address of [
		"http://127.0.0.1:4719/",
		"http://10.0.0.1/",
		"http://172.16.0.1/",
		"http://192.168.1.1/",
		"http://169.254.169.254/latest/meta-data/",
		"http://100.64.0.1/",
		"http://0.0.0.0/",
		"http://224.0.0.1/",
		"http://2130706433/",
		"http://0x7f.1/",
		"http://[::1]/",
		"http://[::]/",
		"http://[fc00::1]/",
		"http://[fe80::1]/",
		"http://[::ffff:127.0.0.1]/",
		"http://[::ffff:169.254.169.254]/",
		"http://[64:ff9b::127.0.0.1]/",
		"https://localhost/",
		"https://LOCALHOST./",
		"https://app.localhost/",
		"https://printer.local/",
		"https://db.internal./",
	]) {
		const { http, fetched, looked } = guardedHttp(
			() => new Response("secret"),
			{
				"app.localhost": [publicV4],
				"printer.local": [publicV4],
				"db.internal": [publicV4],
			},
		);
		await assert.rejects(http.text(address), { kind: "http_error" }, address);
		assert.deepEqual(fetched, [], address);
		assert.deepEqual(looked, [], address);
	}
});

test("refuses a hostname when any resolved address is private", async () => {
	const { http, fetched } = guardedHttp(() => new Response("secret"), {
		"mixed.example.test": [publicV4, "192.168.1.10"],
		"mapped.example.test": ["::ffff:127.0.0.1"],
		"empty.example.test": [],
	});
	for (const host of ["mixed", "mapped", "empty", "missing"]) {
		await assert.rejects(
			http.text(`https://${host}.example.test/`),
			{ kind: "http_error" },
			host,
		);
	}
	assert.deepEqual(fetched, []);
});

test("refuses a hostname whose lookup fails", async () => {
	const fetched: string[] = [];
	const http = createRadarHttp({
		fetcher: async (input) => {
			fetched.push(String(input));
			return new Response("secret");
		},
		lookup: async () => {
			throw new Error("ENOTFOUND");
		},
	});
	await assert.rejects(http.text("https://gone.example.test/"), {
		kind: "http_error",
	});
	assert.deepEqual(fetched, []);
});

test("refuses a redirect from a public host to a private destination", async () => {
	for (const target of [
		"http://127.0.0.1:4719/",
		"http://[::1]/",
		"http://internal.example.test/admin",
	]) {
		const { http, fetched } = guardedHttp(
			() => new Response(null, { status: 302, headers: { location: target } }),
			{
				"news.example.test": [publicV4],
				"internal.example.test": ["192.168.1.10"],
			},
		);
		await assert.rejects(
			http.text("https://news.example.test/feed"),
			{ kind: "http_error" },
			target,
		);
		assert.deepEqual(fetched, ["https://news.example.test/feed"], target);
	}
});

test("follows a redirect between public hosts", async () => {
	const { http, fetched } = guardedHttp(
		(request) =>
			request.url.startsWith("https://old.example.test/")
				? new Response(null, {
						status: 301,
						headers: { location: "https://new.example.test/feed" },
					})
				: new Response("moved"),
		{ "old.example.test": [publicV4], "new.example.test": [publicV6] },
	);
	const response = await http.text("https://old.example.test/feed");
	assert.equal(response.kind === "ok" && response.body, "moved");
	assert.deepEqual(fetched, [
		"https://old.example.test/feed",
		"https://new.example.test/feed",
	]);
});

test("the default lookup is the real resolver, with no bypass", async () => {
	let fetches = 0;
	const http = createRadarHttp({
		fetcher: async () => {
			fetches++;
			return new Response("secret");
		},
	});
	await assert.rejects(http.text("http://127.0.0.1/"), { kind: "http_error" });
	await assert.rejects(http.text("http://localhost/"), { kind: "http_error" });
	assert.equal(fetches, 0);
});

test("a normal page with Cloudflare precursor loads, but a challenge still blocks the host", async () => {
	const { http, fetched } = guardedHttp(
		(request) =>
			new Response(
				request.url.endsWith("/agenda")
					? '<html><script src="/cdn-cgi/challenge-platform/h/g/scripts/precursor/main.js"></script><h1>Agenda</h1>'
					: '<html><form id="challenge-form"></form>',
			),
	);
	const host = `https://${publicV4}`;
	assert.equal((await http.text(host + "/agenda")).kind, "ok");
	await assert.rejects(http.text(host + "/challenge"));
	await assert.rejects(http.text(host + "/agenda"));
	assert.equal(fetched.length, 2);
});
