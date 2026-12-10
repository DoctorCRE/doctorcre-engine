import unittest

from studio.mail.router import PROMPT, proposed_writes, route

from test_runtime import ACCOUNT, CONFIG, DEAL, DRAFT, Engine, NOW, PARTNER, SENDER


CLIENT = "00000000-0000-4000-8000-000000000010"
COMPANY = "00000000-0000-4000-8000-000000000011"
STEP = "00000000-0000-4000-8000-000000000020"
OTHER_STEP = "00000000-0000-4000-8000-000000000021"
BODY = "Please send the example floor plan before Friday."
TODAY = NOW.date()


def owned(deal=DEAL, mine=True, parked=False, parties=()):
    return {deal: {"deal_id": deal, "owned_by_mailbox_user": mine, "parked": parked, "party_ids": list(parties)}}


def email(to=(ACCOUNT,), cc=(), sender=None, deal=None, subject="Example floor plan", body=BODY, outgoing=False):
    client = {"address": SENDER, "party_id": CLIENT, "internal": False, "client_party_ids": [COMPANY]}
    recipients = [{"address": a, "kind": "to", "internal": a.endswith("example.test")} for a in to]
    recipients += [{"address": a, "kind": "cc", "internal": a.endswith("example.test")} for a in cc]
    if outgoing:
        sender, recipients = {"address": ACCOUNT, "internal": True}, [{**client, "kind": "to"}]
    return {"activity_id": DRAFT, "happened_at": NOW.isoformat(), "subject": subject, "body": body,
            "sender": sender or client, "recipients": recipients, "deal_id": deal, "outgoing": outgoing}


STEP_ROW = {"kind": "next_step", "evidence": BODY, "confidence": .9, "what": "Send the example floor plan"}
REPLY_ROW = {"kind": "reply_draft", "evidence": BODY, "confidence": .9, "body": "I will send it today."}


def writes(mail, deals=None, steps=(), proposals=(STEP_ROW, REPLY_ROW), reconciliations=()):
    output = {"proposals": list(proposals), "reconciliations": list(reconciliations)}
    return list(proposed_writes(CONFIG, mail, deals or {}, TODAY, output, open_steps=list(steps)))


def kinds(rows):
    return [body.get("kind") or path.rsplit("/", 1)[1] for path, body in rows]


class AdmissionTests(unittest.TestCase):
    def test_router_asks_for_terse_proposals_and_verbatim_evidence(self):
        self.assertIn("Use the fewest possible words in next_step and email_lead what,", PROMPT)
        self.assertIn("reply_draft body, and cancellation reason.", PROMPT)
        self.assertIn("Drop implied filler grammar.", PROMPT)
        self.assertIn("Keep every concrete fact", PROMPT)
        self.assertIn("amounts, dates, properties, blockers, and who has the ball", PROMPT)
        self.assertIn("Keep evidence verbatim from the message body.", PROMPT)
        self.assertIn("Quote its evidence verbatim from the subject or body.", PROMPT)

    def test_owned_deal_addressed_to_the_partner_earns_a_step_and_reply(self):
        self.assertEqual(kinds(writes(email(deal=DEAL), owned())), ["next_step", "reply-drafts"])

    def test_copied_partner_on_a_broadcast_gets_neither_step_nor_reply(self):
        for mail in (email(to=("agent@outside.test", "other@outside.test"), cc=(ACCOUNT,), deal=DEAL),
                     email(to=(PARTNER,), cc=(ACCOUNT,), deal=DEAL),
                     email(to=(ACCOUNT, PARTNER), sender={"address": PARTNER, "internal": True}, deal=DEAL)):
            self.assertEqual(writes(mail, owned()), [])

    def test_the_other_partner_writing_only_to_this_partner_still_counts(self):
        mail = email(sender={"address": PARTNER, "internal": True}, deal=DEAL)
        self.assertEqual(kinds(writes(mail, owned())), ["next_step", "reply-drafts"])

    def test_parked_or_other_partners_deals_get_no_step(self):
        for deals, mail in ((owned(parked=True), email(deal=DEAL)),
                            (owned(mine=False), email(to=(ACCOUNT, "other@outside.test"), deal=DEAL)),
                            ({}, email(deal=DEAL))):
            self.assertEqual(kinds(writes(mail, deals)), ["reply-drafts"])
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(mine=False))), ["next_step", "reply-drafts"])

    def test_a_client_served_only_by_the_other_partner_gets_no_party_step(self):
        theirs = owned(mine=False, parties=[COMPANY])
        self.assertEqual(kinds(writes(email(), theirs)), ["reply-drafts"])
        self.assertEqual(kinds(writes(email(), {**theirs, **owned(deal=STEP, parked=True, parties=[CLIENT])})),
                         ["reply-drafts"])
        both = {**theirs, **owned(deal=STEP, parties=[CLIENT])}
        self.assertEqual(kinds(writes(email(), both)), ["next_step", "reply-drafts"])

    def test_an_open_step_on_the_same_record_blocks_another(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the lease"}]
        self.assertEqual(kinds(writes(email(deal=DEAL), owned(), steps)), ["reply-drafts"])
        party_steps = [{"id": STEP, "deal_id": None, "party_id": CLIENT, "what": "Send the survey"}]
        self.assertEqual(kinds(writes(email(), {}, party_steps)), ["reply-drafts"])

    def test_a_reply_written_as_a_step_is_refused(self):
        row = {**STEP_ROW, "what": "Reply to the example clinic about the plan"}
        self.assertEqual(writes(email(deal=DEAL), owned(), proposals=[row]), [])


class ReconciliationTests(unittest.TestCase):
    def route_with_steps(self, mail, steps, output, open_deals=()):
        door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
            "emails": [{**mail, "mailbox_user": CONFIG.owner}], "open_deals": list(open_deals), "open_steps": steps},
            f"/jobs/next-steps/{STEP}/reconcile": {"status": "done"}})
        seen = []

        def model(context, deals, given, today):
            seen.append(given)
            return output

        self.assertTrue(route(CONFIG, {}, lambda: None, door, model, NOW))
        return seen, [(path, payload) for method, path, payload in door.calls if method == "POST"]

    def test_closed_deal_full_name_reconciles_across_dash_variants(self):
        for name, mention in (("Example Dental – North Suite", "Example Dental - North Suite"),
                              ("  EXAMPLE DENTAL −\tNC ", "Example Dental - NC")):
            with self.subTest(name=name):
                body = f"Payment received for {mention}."
                steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "deal_name": name,
                          "party_name": None, "what": "Confirm payment"}]
                output = {"proposals": [], "reconciliations": [
                    {"next_step_id": STEP, "resolution": "done", "evidence": body, "confidence": .9}]}

                seen, posts = self.route_with_steps(email(body=body), steps, output)

                self.assertEqual(seen, [steps])
                self.assertEqual([path for path, _ in posts], [f"/jobs/next-steps/{STEP}/reconcile"])
                self.assertEqual(posts[0][1]["evidence"], body)

    def test_internal_payment_notice_reconciles_a_closed_deal_by_its_final_suffix(self):
        body = "Client: Harbor Clinic\nLocation: TX\nPaid Status: Paid"
        mail = email(to=(ACCOUNT, PARTNER), sender={"address": "accounting@example.test", "internal": True},
                     body=body)
        output = {"proposals": [{**row, "evidence": body} for row in (STEP_ROW, REPLY_ROW)],
                  "reconciliations": [{"next_step_id": STEP, "resolution": "done",
                                       "evidence": "Paid Status: Paid", "confidence": .9}]}
        short_suffix = {"id": OTHER_STEP, "deal_id": COMPANY, "deal_name": "Example Dental - TX"}
        for name in ("Dr. Jordan Lee – Harbor Clinic", "Dr. Jordan Lee – Example Region — Harbor Clinic"):
            with self.subTest(name=name):
                step = {"id": STEP, "deal_id": DEAL, "deal_name": name, "what": "Confirm payment"}

                seen, posts = self.route_with_steps(mail, [step, short_suffix], output)

                self.assertEqual(seen, [[step]])
                self.assertEqual([path for path, _ in posts], [f"/jobs/next-steps/{STEP}/reconcile"])
                self.assertEqual(posts[0][1]["evidence"], "Paid Status: Paid")

    def test_party_name_in_the_subject_reconciles_only_the_matching_step(self):
        subject = "Carrier notice: RIVERA\tDiagnostics (A BC)"
        step = {"id": STEP, "deal_id": None, "party_id": COMPANY, "deal_name": None,
                "party_name": "Rivera Diagnostics", "what": "Confirm delivery"}
        open_deals = owned(deal=CLIENT)
        steps = [step, {"id": OTHER_STEP, "deal_id": DEAL, "deal_name": "Summit Optical"},
                 {"id": CLIENT, "deal_id": COMPANY, "deal_name": "Car"},
                 {"id": COMPANY, "deal_id": CLIENT, "deal_name": "Rivera Diagnostics"},
                 {"id": DEAL, "party_id": DEAL, "party_name": "A BC"}]
        output = {"proposals": [], "reconciliations": [
            {"next_step_id": STEP, "resolution": "done", "evidence": subject, "confidence": .9}]}

        seen, posts = self.route_with_steps(email(subject=subject, sender={"address": SENDER}),
                                           steps, output, open_deals.values())

        self.assertEqual(seen, [[step]])
        self.assertEqual([path for path, _ in posts], [f"/jobs/next-steps/{STEP}/reconcile"])
        self.assertEqual(posts[0][1]["evidence"], subject)

    def test_a_canceled_meeting_cancels_its_follow_up_from_the_subject(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Follow up on the Dec 3 meeting: Example tour"},
                 {"id": OTHER_STEP, "deal_id": None, "party_id": CLIENT, "what": "Send the survey"}]
        mail = email(deal=DEAL, subject="Canceled: Example Tour", body="The organizer canceled this meeting.")
        rows = writes(mail, owned(), steps, proposals=())
        self.assertEqual(rows, [(f"/jobs/next-steps/{STEP}/reconcile", {
            "idempotency_key": rows[0][1]["idempotency_key"], "activity_id": DRAFT, "resolution": "cancelled",
            "evidence": "Canceled: Example Tour", "reason": "The meeting was canceled."})])
        twin = [*steps, {**steps[0], "id": CLIENT, "deal_id": COMPANY}]
        for other, candidates in (({**mail, "subject": "Canceled: Another tour"}, steps),
                                  ({**mail, "deal_id": CLIENT}, steps),
                                  ({**mail, "deal_id": None, "recipients": []}, twin)):
            self.assertEqual(writes(other, owned(), candidates, proposals=()), [])

    def test_an_outgoing_email_completes_a_proven_step_and_frees_its_record(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        sent = "Attached is the example floor plan you asked for."
        good = {"next_step_id": STEP, "resolution": "done", "evidence": sent, "confidence": .9}
        mail = email(deal=DEAL, outgoing=True, body=sent)
        follow = {**STEP_ROW, "evidence": sent, "what": "Confirm the plan was received"}
        steps.append({"id": OTHER_STEP, "deal_id": None, "party_id": CLIENT, "what": "Send the example survey"})
        rows = writes(mail, owned(), steps, proposals=[follow], reconciliations=[
            {**good, "next_step_id": CLIENT}, {**good, "next_step_id": OTHER_STEP, "confidence": .7},
            {**good, "evidence": "Not in it at all"},
            {**good, "resolution": "cancelled"}, good, {**good, "resolution": "cancelled", "reason": "Twice"}])
        self.assertEqual(kinds(rows), ["reconcile", "next_step"])
        self.assertEqual(rows[0][1], {"idempotency_key": rows[0][1]["idempotency_key"], "activity_id": DRAFT,
                                      "resolution": "done", "evidence": sent})

    def test_a_completion_drops_the_model_reason_and_a_cancellation_keeps_it(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"}]
        row = {"next_step_id": STEP, "evidence": BODY, "confidence": .9, "reason": "The plan was sent."}
        for resolution, reason in (("done", {}), ("cancelled", {"reason": "The plan was sent."})):
            rows = writes(email(deal=DEAL), owned(), steps, proposals=(),
                          reconciliations=[{**row, "resolution": resolution}])
            self.assertEqual(rows[0][1], {"idempotency_key": rows[0][1]["idempotency_key"], "activity_id": DRAFT,
                                          "resolution": resolution, "evidence": BODY, **reason})

    def test_route_passes_relevant_steps_and_posts_reconciliations_before_proposals(self):
        steps = [{"id": STEP, "deal_id": DEAL, "party_id": None, "what": "Send the example floor plan"},
                 {"id": CLIENT, "deal_id": None, "party_id": COMPANY, "what": "Send the company survey"},
                 {"id": OTHER_STEP, "deal_id": None, "party_id": "00000000-0000-4000-8000-000000000099",
                  "what": "Unrelated work"}]
        mail = {**email(), "mailbox_user": "joe", "deals": [{"deal_id": DEAL}]}
        door = Engine(**{"/jobs/router-queue?days=3&limit=200": {
            "emails": [mail], "open_deals": list(owned().values()), "open_steps": steps},
            f"/jobs/next-steps/{STEP}/reconcile": {"status": "done"}, "/jobs/proposals": {}})
        seen = []
        def model(context, deals, given, today):
            seen.append(given)
            return {"proposals": [STEP_ROW], "reconciliations": [
                {"next_step_id": STEP, "resolution": "done", "evidence": BODY, "confidence": 1}]}
        self.assertTrue(route(CONFIG, {}, lambda: None, door, model, NOW))
        self.assertEqual(seen, [steps[:2]])
        self.assertEqual([path for _, path, _ in door.calls][1:],
                         [f"/jobs/next-steps/{STEP}/reconcile", "/jobs/proposals"])


if __name__ == "__main__":
    unittest.main()
