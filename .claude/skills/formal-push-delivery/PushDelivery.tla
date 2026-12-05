---------------------------- MODULE PushDelivery ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Workers, Reconcilers, MaxAttempt, Combines, SenderTimeoutBelowLease

Terminal == {"delivered", "skipped", "cancelled", "combined"}
Claimable == {"pending", "retry_ready"}

VARIABLES row, worker, recon, sends, settled
vars == <<row, worker, recon, sends, settled>>

Idle == [pc |-> "idle", token |-> 0, outcome |-> "none"]

Init ==
    /\ row = [state |-> "pending", attempt |-> 0, uncertain |-> FALSE, stale |-> FALSE]
    /\ worker = [w \in Workers |-> Idle]
    /\ recon = [r \in Reconcilers |-> Idle]
    /\ sends = 0
    /\ settled = "none"

Live(token) == row.state = "reserved" /\ row.attempt = token

Sending == {w \in Workers : worker[w].pc = "sending" /\ Live(worker[w].token)}

\* Claim: one transaction holding the row lock (for update skip locked).
Settle(w, terminal) ==
    /\ worker[w].pc = "idle"
    /\ row.state \in Claimable
    /\ row' = [row EXCEPT !.state = terminal]
    /\ UNCHANGED <<worker, recon, sends>>

Reserve(w) ==
    /\ worker[w].pc = "idle"
    /\ row.state \in Claimable
    /\ row.attempt < MaxAttempt
    /\ row' = [state |-> "reserved", attempt |-> row.attempt + 1,
               uncertain |-> FALSE, stale |-> FALSE]
    /\ worker' = [worker EXCEPT ![w] = [pc |-> "sending", token |-> row.attempt + 1, outcome |-> "none"]]
    /\ UNCHANGED <<recon, sends>>

\* reserve_attention_sweep moves a pending or retry_ready summary to combined, then sends once.
Combine(w) ==
    /\ Combines
    /\ worker[w].pc = "idle"
    /\ row.state \in Claimable
    /\ row' = [row EXCEPT !.state = "combined", !.uncertain = FALSE, !.stale = FALSE]
    /\ \E landed \in {0, 1} : sends' = sends + landed
    /\ UNCHANGED <<worker, recon>>

\* The sender call. The provider either records the push or not; uncertain hides which.
Deliver(w) ==
    /\ worker[w].pc = "sending"
    /\ \E landed \in BOOLEAN :
         /\ sends' = IF landed THEN sends + 1 ELSE sends
         /\ \E outcome \in (IF landed THEN {"delivered", "uncertain"} ELSE {"refused", "uncertain"}) :
               worker' = [worker EXCEPT ![w].pc = "finishing", ![w].outcome = outcome]
    /\ UNCHANGED <<row, recon>>

\* Each finishing write is a compare-and-set on push_state, push_reserved_at and push_attempt_count.
FinishWrite(w) ==
    LET o == worker[w].outcome
        t == worker[w].token
    IN  IF ~Live(t) THEN row' = row
        ELSE CASE o = "delivered" -> row' = [row EXCEPT !.state = "delivered"]
               [] o = "refused" -> row' = [row EXCEPT !.state = "retry_ready", !.stale = FALSE]
               [] o = "uncertain" -> row' = [row EXCEPT !.uncertain = TRUE]

Finish(w) ==
    /\ worker[w].pc = "finishing"
    /\ FinishWrite(w)
    /\ worker' = [worker EXCEPT ![w] = Idle]
    /\ UNCHANGED <<recon, sends>>

\* Five minutes pass. AtMostOneSend holds only when the sender call settles or aborts before the
\* lease expires (web-push.ts aborts at 10 seconds); then an in-flight reservation never goes stale.
LeaseExpires ==
    /\ row.state = "reserved"
    /\ ~row.stale
    /\ SenderTimeoutBelowLease => Sending = {}
    /\ row' = [row EXCEPT !.stale = TRUE]
    /\ UNCHANGED <<worker, recon, sends>>

\* Reconcile reads only uncertain rows and stale leases, then asks the provider in a later step.
ReconRead(r) ==
    /\ recon[r].pc = "idle"
    /\ row.state = "reserved"
    /\ (row.uncertain \/ row.stale)
    /\ recon' = [recon EXCEPT ![r] = [pc |-> "asking", token |-> row.attempt, outcome |-> "none"]]
    /\ UNCHANGED <<row, worker, sends>>

\* The provider answers by dedupe key, which every attempt of one row shares.
ReconAsk(r) ==
    /\ recon[r].pc = "asking"
    /\ \E outcome \in (IF sends > 0 THEN {"delivered", "unknown"} ELSE {"not_sent", "unknown"}) :
         recon' = [recon EXCEPT ![r].pc = "writing", ![r].outcome = outcome]
    /\ UNCHANGED <<row, worker, sends>>

ReconWrite(r) ==
    LET o == recon[r].outcome
    IN  /\ recon[r].pc = "writing"
        /\ row' = IF ~Live(recon[r].token) \/ o = "unknown" THEN row
                  ELSE IF o = "delivered" THEN [row EXCEPT !.state = "delivered"]
                  ELSE [row EXCEPT !.state = "retry_ready", !.uncertain = FALSE, !.stale = FALSE]
        /\ recon' = [recon EXCEPT ![r] = Idle]
        /\ UNCHANGED <<worker, sends>>

Step ==
    \/ LeaseExpires
    \/ \E w \in Workers :
         \/ Settle(w, "skipped") \/ Settle(w, "cancelled")
         \/ Reserve(w) \/ Combine(w) \/ Deliver(w) \/ Finish(w)
    \/ \E r \in Reconcilers : ReconRead(r) \/ ReconAsk(r) \/ ReconWrite(r)

Next ==
    /\ Step
    /\ settled' = IF settled = "none" /\ row'.state \in Terminal THEN row'.state ELSE settled

Spec == Init /\ [][Next]_vars

TypeOK ==
    /\ row.state \in Claimable \cup Terminal \cup {"reserved"}
    /\ row.attempt \in 0..MaxAttempt
    /\ sends \in Nat

AtMostOneSend == sends <= 1

NoTerminalResurrection == settled # "none" => row.state = settled

ExclusiveClaim ==
    Cardinality({w \in Workers : worker[w].pc # "idle" /\ Live(worker[w].token)}) <= 1

DeliveredMeansSent == row.state = "delivered" => sends >= 1
=============================================================================
