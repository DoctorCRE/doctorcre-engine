---------------------------- MODULE PortalUploads ----------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Attempts, Reviewers

NoOne == "none"
Decisions == {"accepted", "needs_reupload"}

VARIABLES request, upload, revoked, client, reviewer, decisions, settled, lateUpload
vars == <<request, upload, revoked, client, reviewer, decisions, settled, lateUpload>>

Init ==
    /\ request = "requested"
    /\ upload = [a \in Attempts |-> "absent"]
    /\ revoked = FALSE
    /\ client = [a \in Attempts |-> "idle"]
    /\ reviewer = [r \in Reviewers |-> [pc |-> "idle", target |-> NoOne, decision |-> NoOne]]
    /\ decisions = [a \in Attempts |-> 0]
    /\ settled = [a \in Attempts |-> NoOne]
    /\ lateUpload = FALSE

\* Preflight: a live client sees the request open for upload, then streams the file to quarantine outside any transaction.
Preflight(a) ==
    /\ client[a] = "idle"
    /\ ~revoked
    /\ request = "requested"
    /\ client' = [client EXCEPT ![a] = "stored"]
    /\ UNCHANGED <<request, upload, revoked, reviewer, decisions, lateUpload>>

\* portal_record_upload locks the request row. A new attempt needs a live writer and an open request.
Record(a) ==
    /\ client[a] = "stored"
    /\ client' = [client EXCEPT ![a] = "done"]
    /\ IF ~revoked /\ request = "requested"
         THEN /\ upload' = [upload EXCEPT ![a] = "in_review"]
              /\ request' = "in_review"
              /\ lateUpload' = revoked
         ELSE UNCHANGED <<upload, request, lateUpload>>
    /\ UNCHANGED <<revoked, reviewer, decisions>>

Revoke ==
    /\ ~revoked
    /\ revoked' = TRUE
    /\ UNCHANGED <<request, upload, client, reviewer, decisions, lateUpload>>

\* reviewUpload reads the upload's request outside the lock, then decides under the request row lock.
Pick(r) ==
    /\ reviewer[r].pc = "idle"
    /\ \E a \in Attempts, d \in Decisions :
         /\ upload[a] # "absent"
         /\ reviewer' = [reviewer EXCEPT ![r] = [pc |-> "picked", target |-> a, decision |-> d]]
    /\ UNCHANGED <<request, upload, revoked, client, decisions, lateUpload>>

Review(r) ==
    LET a == reviewer[r].target
        d == reviewer[r].decision
    IN  /\ reviewer[r].pc = "picked"
        /\ reviewer' = [reviewer EXCEPT ![r].pc = "done"]
        /\ IF upload[a] = "in_review" /\ request = "in_review"
             THEN /\ upload' = [upload EXCEPT ![a] = d]
                  /\ request' = IF d = "accepted" THEN "accepted" ELSE "requested"
                  /\ decisions' = [decisions EXCEPT ![a] = @ + 1]
             ELSE UNCHANGED <<upload, request, decisions>>
        /\ UNCHANGED <<revoked, client, lateUpload>>

Step ==
    \/ Revoke
    \/ \E a \in Attempts : Preflight(a) \/ Record(a)
    \/ \E r \in Reviewers : Pick(r) \/ Review(r)

Next ==
    /\ Step
    /\ settled' = [a \in Attempts |-> IF settled[a] = NoOne /\ upload'[a] \in Decisions
                                        THEN upload'[a] ELSE settled[a]]

Spec == Init /\ [][Next]_vars

InReview == {a \in Attempts : upload[a] = "in_review"}
Accepted == {a \in Attempts : upload[a] = "accepted"}

\* The request shows the state of exactly the uploads it points at.
CoupledState ==
    /\ request = "in_review" <=> Cardinality(InReview) = 1
    /\ request # "in_review" => InReview = {}
    /\ request = "accepted" <=> Cardinality(Accepted) = 1
    /\ Cardinality(InReview) + Cardinality(Accepted) <= 1

DecidedOnce == \A a \in Attempts : decisions[a] <= 1

NoTerminalResurrection == \A a \in Attempts : settled[a] # NoOne => upload[a] = settled[a]

NoUploadAfterRevoke == ~lateUpload
=============================================================================
