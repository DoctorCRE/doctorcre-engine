"""Run the synthetic Studio inbound replay against a local Engine, or requeue refused intake rows."""
import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
from http.client import HTTPException
from io import BytesIO
import json
import os
from pathlib import Path
import re
import select
import signal
import ssl
import subprocess
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import HTTPSHandler, ProxyHandler, Request, build_opener
from uuid import uuid4

from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from .engine import NoRedirect, Reply, decode, http_door
from .intake import UUID, capture, requeue_refused
from .outlook import Snapshot
from .router import route
from .state import key, locked, read, save


ROOT = Path(__file__).resolve().parents[2]
FIXTURE = Path(__file__).resolve().parent / "tests/fixtures/inbound-replay.json"
DIGEST = re.compile(r"[0-9a-f]{64}")


class ReplayFailure(Exception):
    pass


class InterruptedFiling(Exception):
    pass


class Replay:
    def __init__(self, expected):
        self.expected = expected
        self.order = iter(expected)
        self.results = {}
        self.current = "setup"

    def check(self, label, actual, expected):
        if actual != expected:
            raise ReplayFailure(f"{self.current}: {label} expected {expected!r}, got {actual!r}")

    def step(self, name, action):
        self.current = name
        self.check("step order", name, next(self.order, None))
        result = self.results[name] = {"wire": []}
        try:
            result["result"] = action()
            self.check("remaining wire operations", result["wire"], self.expected[name]["wire"])
            self.check("result", result["result"], self.expected[name]["result"])
        except ReplayFailure:
            raise
        except Exception as error:
            raise ReplayFailure(f"{name}: {error}") from error
        return result["result"]

    def observe(self, actor, door):
        def call(method, path, payload=None):
            reply = door(method, path, payload)
            normalized = DIGEST.sub("{sha256}", UUID.sub("{id}", path))
            link = reply.body.get("link") or {}
            reason = reply.error or reply.body.get("status") or link.get("reason") or link.get("outcome")
            operation = [actor, method, normalized, reply.status, reason]
            wire = self.results[self.current]["wire"]
            index = len(wire)
            wire.append(operation)
            expected = self.expected[self.current]["wire"]
            self.check(f"wire operation {index + 1}", operation, expected[index] if index < len(expected) else None)
            return reply
        return call


def route_checkpoint(config, checkpoint, door, model, now, interrupt_at=None):
    state = read(checkpoint, {})

    def call(method, path, body):
        reply = door(method, path, body)
        if method == "POST" and path == interrupt_at and reply.ok:
            raise InterruptedFiling
        return reply

    try:
        complete = route(config, state, lambda: save(checkpoint, state), call, model, now, clock=lambda: 0)
    except InterruptedFiling:
        return "interrupted"
    return "complete" if complete else "incomplete"


def pending_sources(body):
    return [{"email": source["email"], "file": source["file"], "version": source["version"], "page": source["page"]}
            for change in body["changes"] for source in change["sources"]]


def pdf(*pages):
    writer = PdfWriter()
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    for text in pages:
        page = writer.add_blank_page(width=612, height=792)
        page[NameObject("/Resources")] = DictionaryObject({
            NameObject("/Font"): DictionaryObject({NameObject("/F1"): font}),
        })
        stream = DecodedStreamObject()
        lines = text.splitlines()
        text_commands = " T* ".join(f"({line}) Tj" for line in lines)
        stream.set_data(f"BT /F1 12 Tf 14 TL 72 720 Td {text_commands} ET".encode())
        page.replace_contents(stream)
    buffer = BytesIO()
    writer.write(buffer)
    return buffer.getvalue()


def run_scenario(fixture, proof, work, studio, partner, harness, now):
    ids, mail = fixture["ids"], fixture["mail"]
    studio = proof.observe("studio", studio)
    owner = proof.observe("owner", partner("joe"))
    other = proof.observe("other", partner("dell"))
    local = proof.observe("harness", harness)
    config = SimpleNamespace(owner="joe", account=mail["to"], partner_cc=mail["other"],
                             internal_domain="studio.example.test", account_id=1, timezone=timezone.utc, claude=None)
    intake_file, router_file = work / "intake.json", work / "router.json"
    message = {"id": 1, "message_id": mail["id"], "sender": mail["from"], "recipients": mail["to"],
               "subject": mail["subject"], "body": mail["body"], "authored": mail["body"], "history": "",
               "body_kind": "full", "conversation_id": mail["conversation"], "sent_unix": int(now.timestamp()) - 60}

    def capture_revision(version):
        text = f"Premises: {fixture['property']}\nBase rent: ${fixture['rents'][version - 1]} per square foot per year"
        data = pdf("LETTER OF INTENT", text)
        attachment = {"id": version, "message_id": 1, "name": "Example LOI.pdf", "size": len(data),
                      "name_verified": True, "path": "example.pdf"}
        snapshot = Snapshot([message], [], [], {}, [attachment])
        state = read(intake_file, {})
        return capture(config, state, lambda: save(intake_file, state), studio, snapshot, now, lambda _: data)

    def model(*_):
        evidence = mail["evidence"]
        return {"proposals": [{"kind": "file_to_deal", "deal_id": ids["deal"], "confidence": .95,
                               "evidence": evidence}],
                "offers": [{"property_id": ids["property"], "from_party_id": ids["broker"],
                            "from_role": "listing_agent", "confidence": .95, "evidence": evidence,
                            "rent_per_sf_yr": fixture["rents"][0]}]}

    proof.step("capture-mail", lambda: capture_revision(1))
    activity = read(intake_file)["engine_mail"]["emails"][mail["id"]]["activity_id"]
    filing = f"/jobs/activities/{activity}/about"

    def interrupt():
        outcome = route_checkpoint(config, router_file, studio, model, now, filing)
        remaining = read(router_file)["studio_pending"][activity]["remaining"]
        proof.check("checkpoint filing", remaining[0], [filing, {
            "idempotency_key": key("studio-mail-router", activity, "file_to_deal", ids["deal"], "joe"),
            "about": [{"deal_id": ids["deal"]}],
        }])
        return outcome

    proof.step("interrupt-after-filing", interrupt)

    def resume():
        def unexpected_classification(*_):
            raise ReplayFailure("resume-checkpoint: the saved plan should resume without classification")

        outcome = route_checkpoint(config, router_file, studio, unexpected_classification, now)
        state = read(router_file)
        return {"route": outcome, "pending": len(state["studio_pending"]),
                "review": state["routing_review"], "routed": activity in state["routed"]}

    proof.step("resume-checkpoint", resume)

    def filing_state():
        body = local("GET", "/replay/durable").body
        return {field: body[field] for field in ("emails", "mailboxes", "filings")}

    proof.step("one-durable-filing", filing_state)
    proof.step("extract-32", lambda: capture_revision(1))
    proof.step("prepare-decision", lambda: local("POST", "/replay/tick").ok)
    decision = "/api/engine/doc/deal-decisions"
    changes = f"/api/engine/deals/{ids['deal']}/mail-changes"

    def owner_read():
        body = owner("GET", decision).body
        card, = [card for card in body["decisions"] if card["kind"] == "inbound"]
        proof.check("email source", card["source"], {"kind": "email", "activity_id": activity})
        proof.check("deal", card["deal_id"], ids["deal"])
        return card

    def read_owner_result():
        card = owner_read()
        drafts = [row for row in card["effects"] if row["kind"] == "draft"]
        saved = harness("GET", f"/replay/draft-references/{activity}").body
        proof.check("saved draft references", {row["audience"]: row["draft"] for row in drafts}, saved)
        return {"rents": [row["proposed"] for row in card["comparisons"]],
                "drafts": [[row["audience"], row["draft"]["kind"], row["state"]] for row in drafts]}

    proof.step("owner-reads-32", read_owner_result)

    replacements = {}

    def replace(version):
        proof.check("capture", capture_revision(version), True)
        body = owner("GET", changes).body
        replacements[version], = body["changes"]
        return pending_sources(body)

    proof.step("replace-with-33", lambda: replace(2))
    proof.step("replace-with-34", lambda: replace(3))

    def choose(version):
        change = replacements[version]
        choice = {"idempotency_key": key("inbound-replay", str(version)), "action": "round",
                  "version": change["version"], "use": {"rent_per_sf_yr": "file"}}
        return owner("POST", f"{changes}/{change['id']}/decision", choice)

    proof.step("refuse-stale-choice", lambda: choose(2).error)
    proof.step("settle-current-choice", lambda: choose(3).body["round"])

    def settled_owner_readback():
        readback = read_owner_result()
        proof.check("unsettled choices", owner("GET", changes).body["changes"], [])
        return readback

    proof.step("owner-readback", settled_owner_readback)
    proof.step("other-partner-readback", lambda: other("GET", decision).body)
    proof.step("durable-readback", lambda: local("GET", "/replay/durable").body)


# Serve the Worker fetch handlers with loopback TLS and Wrangler's local R2 implementation.
ENGINE = r"""
import { createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import pg from "pg";
import { loadNextSection, withSnapshot } from "../scripts/test-database.ts";
import { dispatchStandingJobs } from "../engine/doc.ts";
import { withPartnerAuth } from "../engine/partner-auth.ts";
import worker, { partnerApp } from "../engine/worker.ts";

globalThis.FixedLengthStream = class extends TransformStream {
    constructor(length) {
        let count = 0;
        super({
            transform(chunk, controller) {
                count += chunk.byteLength;
                if (count > length) throw new RangeError("File exceeds its declared length");
                controller.enqueue(chunk);
            },
            flush() {
                if (count !== length) throw new RangeError("File is shorter than its declared length");
            },
        });
    }
};

const [fixturePath, tls, at] = process.argv.slice(2);
const fixture = JSON.parse(readFileSync(fixturePath, "utf8"));
const done = once(process.stdin, "end");
process.stdin.resume();

await withSnapshot(async (url) => {
    await loadNextSection(url);
    const db = new pg.Client({ connectionString: url, options: "-c search_path=next,public" });
    await db.connect();
    try {
        const version = (await db.query("show server_version_num")).rows[0].server_version_num;
        if (!version.startsWith("18")) throw new Error("The replay requires PostgreSQL 18");
        await db.query(readFileSync("schema/partner-auth.sql", "utf8"));
        await seed(db);
        await serve(db, url);
    } finally {
        await db.end();
    }
}, undefined);

async function seed(db) {
    const { ids, mail, property } = fixture;
    const { owner, other, broker, client, deal, property: parcel } =
        Object.fromEntries(Object.entries(ids).map(([name, value]) => [name, pg.escapeLiteral(value)]));
    const [from, to, clientAddress, address] =
        [mail.from, mail.to, mail.client, property].map(pg.escapeLiteral);
    await db.query(`begin; set local engine.job='old_system';
      insert into party(id,kind,name) values
        (${owner},'person','Example owner'),(${other},'person','Example partner'),
        (${broker},'person','Example broker'),(${client},'person','Example client');
      insert into app_user(id,slug,is_account_partner) values (${owner},'joe',true),(${other},'dell',true);
      insert into role(slug,label) values ('listing_agent','Listing agent'),('client_contact','Client contact')
        on conflict do nothing;
      insert into deal(id,name,owner_user_id) values (${deal},'Example premises',${owner});
      insert into deal_party(deal_id,party_id,role) values
        (${deal},${broker},'listing_agent'),(${deal},${client},'client_contact');
      insert into party_email(party_id,address,label) values
        (${broker},${from},'work'),(${owner},${to},'work'),(${client},${clientAddress},'work');
      insert into property(id,address) values (${parcel},${address});
      insert into deal_property(deal_id,property_id) values (${deal},${parcel});
      insert into offer(deal_id,property_id,round,from_party_id,from_role,offered_at,rent_per_sf_yr)
        values (${deal},${parcel},1,${broker},'listing_agent',now()-interval '2 days',30);
      insert into document_kind(slug,label) values ('loi','LOI'),('signed_representation_agreement','Signed')
        on conflict do nothing;
      insert into document(name,r2_key,deal_id,kind,content_type,sha256,bytes)
        values ('Example agreement.pdf','example-signed',${deal},'signed_representation_agreement',
                'application/pdf',repeat('a',64),15);
      commit;`);
    for (const [slug, id, email] of [["joe", ids.owner, mail.to], ["dell", ids.other, mail.other]]) {
        await db.query(`insert into doctorcre_auth."user"
          (id,partner_user_id,name,email,"emailVerified","createdAt","updatedAt")
          values ($1,$2,'Example partner',$3,true,now(),now())`, [slug, id, email]);
        await db.query(`insert into doctorcre_auth.account
          (id,"userId","providerId","accountId","createdAt","updatedAt")
          values ($1,$1,'google',$1,now(),now())`, [slug]);
    }
}

async function durable(db) {
    const { rows: [counts] } = await db.query(`select
      (select count(*)::int from email) as emails,
      (select count(*)::int from email_mailbox) as mailboxes,
      (select coalesce(jsonb_agg(deal_id order by deal_id),'[]') from activity_about
        join email using(activity_id) where deal_id is not null) as filings,
      (select count(*)::int from activity where kind='note') as notes,
      (select count(*)::int from reply_draft_release) as releases,
      (select count(*)::int from reply_draft_sent_capture) as sent_captures,
      (select count(*)::int from reply_draft_release where sent_at is not null or confirmed_at is not null)
        as outbound_deliveries,
      (select count(*)::int from document_extraction) as extractions,
      (select count(*)::int from doc_deal_decision) as decisions,
      (select jsonb_agg(jsonb_build_array(round,rent_per_sf_yr,from_party_id) order by round) from offer) as offers,
      (select jsonb_agg(jsonb_build_object('version',d.version,'supersedes',p.version,'page_text',x.pages[2])
        order by d.version) from email_document ed join document d on d.id=ed.document_id
        left join document p on p.id=d.supersedes_id
        left join document_extraction x on x.document_id=d.id and x.method='pdf_text') as attachments,
      (select jsonb_build_object('party',a.from_party_id,'address',e.sender,'status',r.status)
        from reply_draft r join email e on e.activity_id=r.email_activity_id
        join activity a on a.id=e.activity_id) as broker,
      (select jsonb_build_object('party',dp.party_id,'recipients',d.recipients,'approved',d.approval_id is not null)
        from doc_email_draft d join deal_party dp on dp.deal_id=d.target_id
        join party_email e on e.party_id=dp.party_id and e.address=any(d.recipients)) as client`);
    return Response.json(counts);
}

async function serve(db, url) {
    const { Miniflare } = createRequire(import.meta.resolve("wrangler"))("miniflare");
    const storage = new Miniflare({
        host: "127.0.0.1", port: 0, cf: false, enableDevRegistry: false,
        telemetry: { enabled: false },
        workers: [{ config: {
            name: "inbound-replay", compatibilityDate: "2026-11-11",
            manifest: { mainModule: "replay.mjs", modulesRoot: tls,
                modules: { "replay.mjs": { type: "esm", contents: "export default {}" } } },
            env: { DEAL_DOCUMENTS: { type: "r2", name: "DEAL_DOCUMENTS" } },
        } }],
    });
    let server;
    try {
        const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
        const jwk = { ...(await exportJWK(publicKey)), kid: "inbound-replay" };
        const access = randomBytes(32).toString("hex");
        const binding = { connectionString: url };
        const bucket = await storage.getR2Bucket("DEAL_DOCUMENTS");
        const env = {
            DATABASE: binding, DATABASE_WRITER: binding, PARTNER_AUTH_DATABASE: binding,
            PARTNER_AUTH_SECRET: randomBytes(32).toString("hex"),
            JOBS_ACCESS_AUD: "inbound-replay",
            // The Node-to-workerd bridge cannot preserve a stream's known length.
            DEAL_DOCUMENTS: {
                head: (name) => bucket.head(name),
                get: (name) => bucket.get(name),
                put: async (name, stream, options) =>
                    bucket.put(name, await new Response(stream).arrayBuffer(), options),
            },
        };
        server = createServer({
            cert: readFileSync(`${tls}/cert.pem`), key: readFileSync(`${tls}/key.pem`),
        }, async (req, res) => {
            try {
                const response = await request(req);
                res.writeHead(response.status, Object.fromEntries(response.headers));
                res.end(Buffer.from(await response.arrayBuffer()));
            } catch (error) {
                console.error(error.message);
                res.writeHead(500, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ error: "replay_harness_error" }));
            }
        });
        server.listen(0, "127.0.0.1");
        await once(server, "listening");
        const origin = `https://127.0.0.1:${server.address().port}`;
        env.PARTNER_APP_ORIGIN = env.ACCESS_TEAM_DOMAIN = origin;

        async function request(req) {
            const path = req.url;
            if (path === "/cdn-cgi/access/certs") return Response.json({ keys: [jwk] });
            if (path === "/replay/durable") return durable(db);
            if (path.startsWith("/replay/draft-references/")) {
                const { rows: [drafts] } = await db.query(`select
                  jsonb_build_object('kind','reply','id',r.id,'revision',r.revision) as broker,
                  jsonb_build_object('kind','doc_email','turn_id',c.id,'version',c.version) as client
                  from doc_deal_decision b join reply_draft r on r.id=b.reply_id
                  join doc_email_draft c on c.id=b.client_turn_id
                  where b.activity_id=$1 and b.deal_id=$2 and b.owner_user_id=$3`,
                    [path.split("/").at(-1), fixture.ids.deal, fixture.ids.owner]);
                return Response.json(drafts ?? {}, { status: drafts ? 200 : 404 });
            }
            if (path === "/replay/tick") {
                await dispatchStandingJobs(url, Date.parse(at));
                return Response.json({});
            }
            const headers = new Headers(req.headers);
            if (path.startsWith("/jobs/")) {
                if (headers.get("CF-Access-Client-Id") !== "inbound-replay" ||
                    headers.get("CF-Access-Client-Secret") !== access)
                    return Response.json({ error: "unauthorized" }, { status: 401 });
                const token = await new SignJWT({})
                    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
                    .setIssuer(origin).setAudience(env.JOBS_ACCESS_AUD).setExpirationTime("5 minutes")
                    .sign(privateKey);
                headers.set("CF-Access-Jwt-Assertion", token);
            }
            const chunks = await Array.fromAsync(req);
            const body = chunks.length ? Buffer.concat(chunks) : undefined;
            const incoming = new Request(new URL(path, origin), { method: req.method, headers, body });
            return (path.startsWith("/jobs/") ? worker : partnerApp).fetch(incoming, env);
        }

        const cookies = {};
        for (const slug of ["joe", "dell"]) {
            const settings = { appOrigin: origin, connectionString: url, secret: env.PARTNER_AUTH_SECRET };
            const { token } = await withPartnerAuth(settings, async ({ auth }) =>
                (await auth.$context).internalAdapter.createSession(slug));
            const sig = createHmac("sha256", settings.secret).update(token).digest("base64");
            cookies[slug] = `__Host-doctorcre_session=${encodeURIComponent(`${token}.${sig}`)}`;
        }
        console.log(JSON.stringify({ origin, access, cookies }));
        await done;
    } finally {
        if (server) {
            server.close();
            server.closeAllConnections();
            await once(server, "close");
        }
        await storage.dispose();
    }
}
"""


@contextmanager
def database():
    supplied = os.environ.get("TEST_DATABASE_URL")
    if supplied:
        yield supplied
        return
    name = f"inbound-replay-{uuid4().hex}"
    started = False
    try:
        subprocess.run(
            ["docker", "run", "--rm", "-d", "--name", name, "-p", "127.0.0.1::5432",
             "-e", "POSTGRES_HOST_AUTH_METHOD=trust", "postgres:18", "-c", "fsync=off",
             "-c", "synchronous_commit=off", "-c", "full_page_writes=off", "-c", "max_locks_per_transaction=256"],
            check=True, stdout=subprocess.DEVNULL)
        started = True
        subprocess.run(["docker", "exec", name, "sh", "-ec",
                        "for i in $(seq 1 60); do pg_isready -h 127.0.0.1 -q && exit 0; sleep 0.5; done; exit 1"],
                       check=True, timeout=35)
        address = subprocess.check_output(["docker", "port", name, "5432/tcp"], text=True).strip()
        yield f"postgres://postgres@{address}/postgres"
    finally:
        subprocess.run(["docker", "stop", name], check=started, stdout=subprocess.DEVNULL,
                       stderr=None if started else subprocess.DEVNULL)


@contextmanager
def engine(work, db_url, now):
    cert = work / "cert.pem"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1",
                    "-keyout", str(work / "key.pem"), "-out", str(cert)], check=True, stderr=subprocess.DEVNULL)
    env = {**os.environ, "TEST_DATABASE_URL": db_url, "NODE_EXTRA_CA_CERTS": str(cert), "TEST_CONNECTION_POOL": "2"}
    for name in ("TEST_SNAPSHOT", "TEST_DATABASE_PREFIX", "NODE_TLS_REJECT_UNAUTHORIZED"):
        env.pop(name, None)
    script = work / "engine.mjs"
    script.write_text(ENGINE)
    with subprocess.Popen(["node", str(script), str(FIXTURE), str(work), now.isoformat()],
                          cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
                          start_new_session=True) as child:
        try:
            if not select.select([child.stdout], [], [], 60)[0]:
                raise ReplayFailure("start-engine: did not receive the loopback listener within 60 seconds")
            ready = child.stdout.readline()
            if not ready:
                raise ReplayFailure("start-engine: Engine process exited before opening its listener")
            context = ssl.create_default_context(cafile=str(cert))
            opener = build_opener(ProxyHandler({}), NoRedirect(), HTTPSHandler(context=context))
            yield json.loads(ready), opener.open
        finally:
            child.stdin.close()
            try:
                child.wait(timeout=20)
            except subprocess.TimeoutExpired:
                os.killpg(child.pid, signal.SIGKILL)
                child.wait()
                raise ReplayFailure("stop-engine: Engine did not shut down within 20 seconds")
        if child.returncode:
            raise ReplayFailure(f"stop-engine: Engine exited with status {child.returncode}")


def json_door(origin, opener, headers):
    def call(method, path, payload=None):
        request = Request(origin + path, method=method, headers={"Content-Type": "application/json", **headers},
                          data=json.dumps(payload).encode() if payload is not None else None)
        try:
            with opener(request, timeout=15) as response:
                return Reply(response.status, decode(response.read()))
        except HTTPError as error:
            with error:
                return Reply(error.code, decode(error.read()))
        except (OSError, HTTPException):
            return Reply(0)
    return call


def moment(value):
    return int(datetime.fromisoformat(value).timestamp())


def requeue(path, since, until):
    with locked(path.parent / "lock") as acquired:
        if not acquired:
            print("studio-mail intake is running; try again", flush=True)
            return 1
        state = read(path)
        count = requeue_refused(state, since, until)
        if count:
            save(path, state)
    print(json.dumps({"requeued": count}))
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--requeue-refused", type=Path, metavar="INTAKE_STATE",
                        help="send refused emails, notes and attachments again on the next intake run")
    parser.add_argument("--since", type=moment, help="first sent time to requeue, ISO 8601 (default: all)")
    parser.add_argument("--until", type=moment, help="sent time to stop before, ISO 8601 (default: all)")
    args = parser.parse_args(argv)
    if args.requeue_refused:
        return requeue(args.requeue_refused, args.since, args.until)
    fixture = json.loads(FIXTURE.read_text())
    proof = Replay(fixture["steps"])
    now = datetime.now(timezone.utc).replace(microsecond=0)
    try:
        with TemporaryDirectory(prefix=".scratch.inbound-replay-", dir=ROOT) as folder, database() as db_url:
            work = Path(folder)
            with engine(work, db_url, now) as (ready, opener):
                origin = ready["origin"]
                credentials = work / "access"
                fd = os.open(credentials, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                with os.fdopen(fd, "w") as file:
                    file.write(f"ENGINE_URL={origin}\nENGINE_ACCESS_CLIENT_ID=inbound-replay\n"
                               f"ENGINE_ACCESS_CLIENT_SECRET={ready['access']}\n")
                studio = http_door(credentials, "joe", max_bytes=1024 * 1024, opener=opener)
                sessions = {}

                def sign_in():
                    for slug in ("joe", "dell"):
                        headers = {"Cookie": ready["cookies"][slug], "Origin": origin, "Sec-Fetch-Site": "same-origin"}
                        session = proof.observe(slug, json_door(origin, opener, headers))("GET", "/auth/session")
                        proof.check(f"{slug} session", session.body["actor"]["slug"], slug)
                        sessions[slug] = json_door(origin, opener, {**headers, "x-carr-csrf": session.body["csrf_token"]})
                    return list(sessions)

                proof.step("sign-in", sign_in)

                run_scenario(fixture, proof, work, studio, sessions.__getitem__, json_door(origin, opener, {}), now)
                proof.check("unrun fixture step", next(proof.order, None), None)
    except (ReplayFailure, OSError, ValueError, KeyError, subprocess.SubprocessError) as error:
        failure = str(error) if isinstance(error, ReplayFailure) else f"{proof.current}: {error}"
        print(json.dumps({"fixture": fixture["name"], "status": "failed", "failure": failure, "steps": proof.results}))
        return 1
    print(json.dumps({"fixture": fixture["name"], "status": "passed", "steps": proof.results}))
    return 0


if __name__ == "__main__":
    def interrupted(_signal, _frame):
        raise ReplayFailure("replay interrupted")

    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    raise SystemExit(main())
