---- MODULE DocWork ----
EXTENDS Naturals

CONSTANTS Owner, Other, LastTick, Lease, RunLimit, SpendLimit, Moment, MaxAttempts
VARIABLES work, now, peerWorking

vars == <<work, now, peerWorking>>
Decisions == {"approved", "rejected"}
Reasons == {"already_handled", "not_needed", "wrong_record", "too_early", "other"}

Init ==
    /\ now = 0
    /\ peerWorking = FALSE
    /\ work = [state |-> "queued", claim |-> 0, serial |-> 0,
               until |-> 0, started |-> 0, runner |-> "none",
               attempts |-> 0, spent |-> 0, result |-> FALSE,
               decidedBy |-> "none", rejection |-> "none",
               failure |-> "none", staleRequeued |-> FALSE]

Tick ==
    /\ now < LastTick
    /\ now' = now + 1
    /\ UNCHANGED <<work, peerWorking>>

Peer ==
    /\ work.state # "working"
    /\ peerWorking' = ~peerWorking
    /\ UNCHANGED <<work, now>>

Claim(runner) ==
    /\ work.state = "queued"
    /\ now < Moment
    /\ ~peerWorking
    /\ work.attempts < MaxAttempts
    /\ work' = [work EXCEPT !.state = "working", !.claim = work.serial + 1,
                !.serial = @ + 1, !.until = now + Lease, !.started = now,
                !.runner = runner, !.attempts = @ + 1, !.spent = 0]
    /\ UNCHANGED <<now, peerWorking>>

Live(token) == work.state = "working" /\ work.claim = token /\ now < work.until
WithinCeilings == now < work.started + RunLimit /\ work.spent <= SpendLimit

Renew(token, cents) ==
    /\ Live(token)
    /\ WithinCeilings
    /\ work.spent + cents <= SpendLimit
    /\ work' = [work EXCEPT !.until = now + Lease, !.spent = @ + cents]
    /\ UNCHANGED <<now, peerWorking>>

EndAttempt(state, failure) ==
    [work EXCEPT !.state = state, !.claim = 0, !.until = 0,
     !.result = (state = "ready"), !.failure = failure]

Ceiling(token, cents) ==
    /\ Live(token)
    /\ (~WithinCeilings \/ work.spent + cents > SpendLimit)
    /\ work' = EndAttempt("failed", "ceiling")
    /\ UNCHANGED <<now, peerWorking>>

Lapse ==
    /\ work.state = "working"
    /\ now >= work.until
    /\ work' = IF now >= Moment THEN EndAttempt("expired", "none")
               ELSE IF work.attempts = MaxAttempts THEN EndAttempt("failed", "lapsed")
               ELSE EndAttempt("queued", "none")
    /\ UNCHANGED <<now, peerWorking>>

Finish(token, outcome) ==
    /\ Live(token)
    /\ WithinCeilings
    /\ work' = EndAttempt(outcome, IF outcome = "failed" THEN "runner" ELSE "none")
    /\ UNCHANGED <<now, peerWorking>>

StaleSource(token) ==
    /\ Live(token)
    /\ WithinCeilings
    /\ ~work.staleRequeued
    /\ work.attempts < MaxAttempts
    /\ now < Moment
    /\ work' = [EndAttempt("queued", "none") EXCEPT !.staleRequeued = TRUE]
    /\ UNCHANGED <<now, peerWorking>>

Expire ==
    /\ work.state = "queued"
    /\ now >= Moment
    /\ work' = EndAttempt("expired", "none")
    /\ UNCHANGED <<now, peerWorking>>

Retry ==
    /\ work.state = "failed"
    /\ now < Moment
    /\ work' = [EndAttempt("queued", "none") EXCEPT !.attempts = 0]
    /\ UNCHANGED <<now, peerWorking>>

Decide(partner, state, reason) ==
    /\ work.state = "ready"
    /\ partner = Owner
    /\ work' = [work EXCEPT !.state = state, !.decidedBy = partner, !.rejection = reason]
    /\ UNCHANGED <<now, peerWorking>>

Next ==
    \/ Tick \/ Peer \/ Lapse \/ Expire \/ Retry
    \/ \E runner \in {"mac", "backup"} : Claim(runner)
    \/ \E token \in 1..work.serial :
           \/ \E cents \in 0..(SpendLimit + 1) : Renew(token, cents) \/ Ceiling(token, cents)
           \/ \E outcome \in {"ready", "nothing_to_do", "failed"} : Finish(token, outcome)
           \/ StaleSource(token)
    \/ \E partner \in {Owner, Other} :
           \/ Decide(partner, "approved", "none")
           \/ \E reason \in Reasons : Decide(partner, "rejected", reason)

Spec == Init /\ [][Next]_vars
BoundedClaims == work.serial <= 6
KnownState ==
    /\ work.state \in ({"queued", "working", "ready", "nothing_to_do", "expired", "failed"} \cup Decisions)
    /\ work.attempts \in 0..MaxAttempts
OneClaimPerLane == ~(peerWorking /\ work.state = "working")
ClaimShape ==
    IF work.state = "working"
    THEN work.claim = work.serial /\ work.claim > 0 /\ work.until > work.started
         /\ work.runner \in {"mac", "backup"}
    ELSE work.claim = 0 /\ work.until = 0
SpendBound == work.spent <= SpendLimit
ResultShape ==
    /\ work.result = (work.state \in ({"ready"} \cup Decisions))
    /\ (work.state = "failed") = (work.failure # "none")
OwnerDecides ==
    /\ (work.state \in Decisions) = (work.decidedBy = Owner)
    /\ (work.state = "rejected") = (work.rejection \in Reasons)

====
