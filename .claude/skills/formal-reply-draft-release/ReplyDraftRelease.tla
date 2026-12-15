-------------------------- MODULE ReplyDraftRelease --------------------------
EXTENDS Naturals, Sequences, FiniteSets

MaxRevision == 4
Revisions == 1..MaxRevision
Tokens == 1..2

Idle == [basis |-> 1, condition |-> "idle"]
Reviewed == [basis |-> 1, condition |-> "clear"]

VARIABLES revision, releases, grants, snapshot
vars == <<revision, releases, grants, snapshot>>

NoLease == [token |-> 0, live |-> FALSE]
EmptyRelease ==
    [outcome |-> "absent", scheduled |-> FALSE, due |-> FALSE,
     cancelled |-> FALSE, reviewRequired |-> FALSE, reviewCurrent |-> FALSE,
     lease |-> NoLease, dispatched |-> FALSE, bound |-> FALSE, sent |-> FALSE]
Approved(scheduled) ==
    [EmptyRelease EXCEPT !.outcome = "pending", !.scheduled = scheduled,
                         !.due = ~scheduled, !.reviewCurrent = TRUE]

Init ==
    /\ revision = 1
    /\ releases = [r \in Revisions |-> IF r = 1 THEN Approved(TRUE) ELSE EmptyRelease]
    /\ grants = <<>>
    /\ snapshot = Idle

Pending(r) ==
    /\ r = revision
    /\ releases[r].outcome = "pending"
    /\ ~releases[r].cancelled

ChangeSchedule(r) ==
    /\ Pending(r)
    /\ releases[r].scheduled
    /\ ~releases[r].dispatched

Waiting(r) ==
    /\ Pending(r)
    /\ releases[r].due
    /\ ~releases[r].reviewRequired

LiveClaim(r, token) ==
    /\ Waiting(r)
    /\ releases[r].lease.live
    /\ releases[r].lease.token = token

ScheduleDue(r) ==
    /\ ChangeSchedule(r)
    /\ ~releases[r].due
    /\ releases' = [releases EXCEPT ![r].due = TRUE]
    /\ UNCHANGED <<revision, grants>>

SendNow(r) ==
    /\ ~releases[r].reviewRequired
    /\ releases[r].reviewCurrent
    /\ ScheduleDue(r)

Cancel(r) ==
    /\ ChangeSchedule(r)
    /\ revision < MaxRevision
    /\ revision' = revision + 1
    /\ releases' = [releases EXCEPT ![r].cancelled = TRUE, ![r].lease = NoLease]
    /\ UNCHANGED grants

Edit ==
    /\ releases[revision].outcome = "absent"
    /\ revision < MaxRevision
    /\ revision' = revision + 1
    /\ UNCHANGED <<releases, grants>>

Freeze(scheduled) ==
    /\ revision < MaxRevision
    /\ revision' = revision + 1
    /\ releases' = [releases EXCEPT ![revision + 1] = Approved(scheduled)]
    /\ UNCHANGED grants

Approve(scheduled) ==
    /\ (releases[revision].outcome = "absent" \/ releases[revision].reviewRequired)
    /\ Freeze(scheduled)

Retry ==
    /\ releases[revision].outcome = "failed"
    /\ Freeze(FALSE)

ReviewChanges(r) ==
    /\ Pending(r)
    /\ releases[r].reviewCurrent
    /\ ~releases[r].dispatched
    /\ releases' = [releases EXCEPT ![r].reviewCurrent = FALSE]
    /\ UNCHANGED <<revision, grants>>

CloseForReview(r) ==
    /\ releases' = [releases EXCEPT ![r].reviewRequired = TRUE, ![r].lease = NoLease]
    /\ UNCHANGED <<revision, grants>>

HoldForReview(r) ==
    /\ ~releases[r].reviewCurrent
    /\ ~releases[r].reviewRequired
    /\ ~releases[r].dispatched
    /\ (ChangeSchedule(r) \/ (\E token \in Tokens : LiveClaim(r, token)))
    /\ CloseForReview(r)

Claim(r) ==
    /\ Waiting(r)
    /\ ~releases[r].dispatched
    /\ ~releases[r].lease.live
    /\ releases[r].lease.token < Cardinality(Tokens)
    /\ releases' = [releases EXCEPT ![r].lease =
                       [token |-> @.token + 1, live |-> TRUE]]
    /\ UNCHANGED <<revision, grants>>

LeaseExpires(r) ==
    /\ releases[r].lease.live
    /\ releases' = [releases EXCEPT ![r].lease.live = FALSE]
    /\ UNCHANGED <<revision, grants>>

OwnerPreflight(r, token) ==
    /\ LiveClaim(r, token)
    /\ ~releases[r].dispatched
    /\ releases[r].reviewCurrent
    /\ snapshot' = Reviewed
    /\ UNCHANGED <<revision, releases, grants>>

UpdateConditions ==
    /\ snapshot = Reviewed
    /\ snapshot' \in { [Reviewed EXCEPT !.basis = 2] }
                   \cup { [Reviewed EXCEPT !.condition = c] :
                          c \in {"recipientChanged", "quietHours", "competingDraft", "pausedWatch"} }
    /\ UNCHANGED <<revision, releases, grants>>

GrantAllowed ==
    /\ snapshot.basis = Reviewed.basis
    /\ snapshot.condition = "clear"

Dispatch(r) ==
    /\ GrantAllowed
    /\ releases' = [releases EXCEPT ![r].dispatched = TRUE]
    /\ grants' = Append(grants, [release |-> r, draft |-> revision,
                       currentReview |-> releases[r].reviewCurrent,
                       held |-> releases[r].reviewRequired, atGrant |-> snapshot])
    /\ UNCHANGED revision

Bind(r) ==
    /\ Pending(r)
    /\ releases[r].dispatched
    /\ ~releases[r].bound
    /\ releases' = [releases EXCEPT ![r].bound = TRUE]
    /\ UNCHANGED <<revision, grants>>

Send(r) ==
    /\ Pending(r)
    /\ releases[r].bound
    /\ ~releases[r].sent
    /\ releases' = [releases EXCEPT ![r].sent = TRUE]
    /\ UNCHANGED <<revision, grants>>

FailBeforeSend(r) ==
    /\ Pending(r)
    /\ ~releases[r].sent
    /\ (releases[r].dispatched \/ (\E token \in Tokens : LiveClaim(r, token)))
    /\ releases' = [releases EXCEPT ![r].outcome = "failed"]
    /\ UNCHANGED <<revision, grants>>

CaptureSend(r) ==
    /\ Pending(r)
    /\ releases[r].sent
    /\ releases' = [releases EXCEPT ![r].outcome = "confirmed_sent"]
    /\ UNCHANGED <<revision, grants>>

ConflictingCapture(r) ==
    /\ releases[r].outcome = "confirmed_sent"
    /\ releases' = [releases EXCEPT ![r].outcome = "pending"]
    /\ UNCHANGED <<revision, grants>>

ReleaseStep ==
    \/ Edit \/ Approve(TRUE) \/ Approve(FALSE) \/ Retry
    \/ \E r \in Revisions :
          ScheduleDue(r) \/ SendNow(r) \/ Cancel(r)
          \/ ReviewChanges(r) \/ HoldForReview(r) \/ Claim(r) \/ LeaseExpires(r)
          \/ Bind(r) \/ Send(r) \/ FailBeforeSend(r) \/ CaptureSend(r) \/ ConflictingCapture(r)

\* The draft stays locked across owner review and the grant statement.
Next ==
    IF snapshot = Idle
    THEN (ReleaseStep /\ UNCHANGED snapshot)
         \/ (\E token \in Tokens : OwnerPreflight(revision, token))
    ELSE UpdateConditions
         \/ (/\ snapshot' = Idle
             /\ \/ Dispatch(revision)
                \/ (~GrantAllowed /\ CloseForReview(revision))
                \/ LeaseExpires(revision))

Spec == Init /\ [][Next]_vars

AtMostOneSend ==
    /\ \A i, j \in 1..Len(grants) : grants[i].release = grants[j].release => i = j
    /\ Cardinality({r \in Revisions : releases[r].sent}) <= 1

NeverSendCancelled ==
    \A i \in 1..Len(grants) : ~releases[grants[i].release].cancelled

NeverSendStaleRevision ==
    \A i \in 1..Len(grants) :
       /\ grants[i].release = grants[i].draft
       /\ grants[i].currentReview
       /\ ~grants[i].held

NeverGrantStaleOrWithheld ==
    \A i \in 1..Len(grants) : grants[i].atGrant = Reviewed

StableCopyCanDispatch ==
    snapshot = Reviewed => ENABLED (Next /\ Len(grants') = Len(grants) + 1)
=============================================================================
