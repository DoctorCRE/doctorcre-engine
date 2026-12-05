--------------------------- MODULE ProposalStatus ---------------------------
EXTENDS Naturals, FiniteSets

CONSTANTS Clicks, Jobs, Todos, MaxProposals

Ids == 1..MaxProposals
Decided == {"accepted", "dismissed", "withdrawn"}
NoOne == "none"

VARIABLES status, todo, step, decided, rowLock, dealLock, click, job, decisions, settled, staleAccept
vars == <<status, todo, step, decided, rowLock, dealLock, click, job, decisions, settled, staleAccept>>

Init ==
    /\ status = [i \in Ids |-> IF i = 1 THEN "pending" ELSE "absent"]
    /\ todo = [i \in Ids |-> IF i = 1 THEN CHOOSE t \in Todos : TRUE ELSE NoOne]
    /\ step = todo[1]
    /\ decided = {}
    /\ rowLock = [i \in Ids |-> NoOne]
    /\ dealLock = NoOne
    /\ click = [c \in Clicks |-> [pc |-> "idle", id |-> 0, accept |-> FALSE]]
    /\ job = [j \in Jobs |-> [pc |-> "idle", held |-> {}, target |-> 0]]
    /\ decisions = [i \in Ids |-> 0]
    /\ settled = [i \in Ids |-> NoOne]
    /\ staleAccept = FALSE

Pending == {i \in Ids : status[i] = "pending"}
NextSteps(finished) == (Todos \ finished) \cup {NoOne}

\* lockDecision: the clicked proposal row is locked before anything else.
ClickLock(c) ==
    /\ click[c].pc = "idle"
    /\ \E i \in Ids, accept \in BOOLEAN :
         /\ status[i] # "absent"
         /\ rowLock[i] = NoOne
         /\ rowLock' = [rowLock EXCEPT ![i] = c]
         /\ click' = [click EXCEPT ![c] = [pc |-> "row", id |-> i, accept |-> accept]]
    /\ UNCHANGED <<status, todo, step, decided, dealLock, job, decisions, staleAccept>>

\* A workflow_step decision then locks the deal, rechecks status and the current to-do, and commits.
ClickCommit(c) ==
    LET i == click[c].id
        decidable == status[i] = "pending" /\ todo[i] = step
    IN  /\ click[c].pc = "row"
        /\ dealLock = NoOne
        /\ IF decidable
             THEN /\ status' = [status EXCEPT ![i] = IF click[c].accept THEN "accepted" ELSE "dismissed"]
                  /\ decisions' = [decisions EXCEPT ![i] = @ + 1]
                  /\ staleAccept' = (staleAccept \/ (click[c].accept /\ todo[i] # step))
                  \* The fallback checklist skips accepted and dismissed to-dos alike.
                  /\ decided' = decided \cup {todo[i]}
                  /\ step' \in NextSteps(decided \cup {todo[i]})
             ELSE UNCHANGED <<status, decisions, staleAccept, decided, step>>
        /\ rowLock' = [rowLock EXCEPT ![i] = NoOne]
        /\ click' = [click EXCEPT ![c].pc = "done"]
        /\ UNCHANGED <<todo, dealLock, job>>

\* propose: lock pending workflow suggestions, skipping rows a decision holds.
JobLockPending(j) ==
    LET free == {i \in Pending : rowLock[i] = NoOne}
    IN  /\ job[j].pc = "idle"
        /\ rowLock' = [i \in Ids |-> IF i \in free THEN j ELSE rowLock[i]]
        /\ job' = [job EXCEPT ![j] = [pc |-> "locked", held |-> free, target |-> 0]]
        /\ UNCHANGED <<status, todo, step, decided, dealLock, click, decisions, staleAccept>>

\* Then lock the deal and read its pending suggestion. Withdraw only a stale suggestion this job holds.
JobLockDeal(j) ==
    /\ job[j].pc = "locked"
    /\ dealLock = NoOne
    /\ dealLock' = j
    /\ LET stale == {i \in Pending : todo[i] # step /\ i \in job[j].held}
       IN  job' = [job EXCEPT ![j].pc = "deal",
                              ![j].target = IF stale = {} THEN 0 ELSE CHOOSE i \in stale : TRUE]
    /\ UNCHANGED <<status, todo, step, decided, rowLock, click, decisions, staleAccept>>

FreeSlot == {i \in Ids : status[i] = "absent"}

Insert(base) ==
    IF step # NoOne /\ {i \in Ids : base[i] = "pending"} = {} /\ FreeSlot # {}
    THEN LET slot == CHOOSE i \in FreeSlot : \A k \in FreeSlot : i <= k
         IN  /\ status' = [base EXCEPT ![slot] = "pending"]
             /\ todo' = [todo EXCEPT ![slot] = step]
    ELSE /\ status' = base
         /\ UNCHANGED todo

Release(j) ==
    /\ dealLock' = NoOne
    /\ rowLock' = [i \in Ids |-> IF rowLock[i] = j THEN NoOne ELSE rowLock[i]]
    /\ job' = [job EXCEPT ![j] = [pc |-> "done", held |-> {}, target |-> 0]]

\* The withdrawal waits for the row lock. withdraw_workflow_suggestion refuses a row that is no longer pending.
JobWrite(j) ==
    LET t == job[j].target
    IN  /\ job[j].pc = "deal"
        /\ IF t = 0 THEN TRUE ELSE rowLock[t] \in {NoOne, j}
        /\ IF t = 0 \/ status[t] = "pending"
             THEN Insert(IF t = 0 THEN status ELSE [status EXCEPT ![t] = "withdrawn"])
             ELSE UNCHANGED <<status, todo>>
        /\ Release(j)
        /\ UNCHANGED <<step, decided, click, decisions, staleAccept>>

\* Other deal writers change which checklist to-do is next under the deal lock.
StepMoves ==
    /\ dealLock = NoOne
    /\ step' \in NextSteps(decided) \ {step}
    /\ UNCHANGED <<status, todo, decided, rowLock, dealLock, click, job, decisions, staleAccept>>

Step ==
    \/ StepMoves
    \/ \E c \in Clicks : ClickLock(c) \/ ClickCommit(c)
    \/ \E j \in Jobs : JobLockPending(j) \/ JobLockDeal(j) \/ JobWrite(j)

Next ==
    /\ Step
    /\ settled' = [i \in Ids |-> IF settled[i] = NoOne /\ status'[i] \in Decided
                                   THEN status'[i] ELSE settled[i]]

Spec == Init /\ [][Next]_vars

AtMostOnePending == Cardinality(Pending) <= 1

DecidedOnce == \A i \in Ids : decisions[i] <= 1

NoTerminalResurrection == \A i \in Ids : settled[i] # NoOne => status[i] = settled[i]

AcceptOnlyCurrentStep == ~staleAccept

NeverReproposeDecided ==
    \A i \in Pending, k \in Ids : status[k] \in {"accepted", "dismissed"} => todo[k] # todo[i]

\* Postgres would abort one side of this wait cycle with a deadlock error.
NoLockCycle ==
    ~\E j \in Jobs, c \in Clicks :
        /\ job[j].pc = "deal"
        /\ job[j].target # 0
        /\ rowLock[job[j].target] = c
        /\ click[c].pc = "row"
=============================================================================
