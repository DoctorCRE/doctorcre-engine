----------------------------- MODULE NextStepSaves -----------------------------
EXTENDS Naturals, Sequences

Requests == {"date", "retry", "wording", "reuse"}
Keys == {"shared", "wording"}
Key(r) == IF r = "wording" THEN "wording" ELSE "shared"
Field(r) == CASE r = "wording" -> "what"
              [] r = "reuse" -> "hold_until"
              [] OTHER -> "due_on"
RequestHash(r) == Field(r)

VARIABLES phase, history, receipt, receiptAtLock, reply, seenVersion
vars == <<phase, history, receipt, receiptAtLock, reply, seenVersion>>

Answer(kind, version) == [kind |-> kind, version |-> version]
NoReceipt == [hash |-> "", version |-> 0]
Version == Len(history)

Init ==
    /\ phase = [r \in Requests |-> IF r = "wording" THEN "unread" ELSE "ready"]
    /\ history = <<>>
    /\ receipt = [k \in Keys |-> NoReceipt]
    /\ receiptAtLock = [r \in Requests |-> NoReceipt]
    /\ reply = [r \in Requests |-> Answer("", 0)]
    /\ seenVersion = [r \in Requests |-> 0]

ReadWordingVersion ==
    /\ phase["wording"] = "unread"
    /\ seenVersion' = [seenVersion EXCEPT !["wording"] = Version]
    /\ phase' = [phase EXCEPT !["wording"] = "ready"]
    /\ UNCHANGED <<history, receipt, receiptAtLock, reply>>

LockKey(r) ==
    /\ phase[r] = "ready"
    /\ \A other \in Requests :
          Key(other) = Key(r) => phase[other] \in {"ready", "done", "aborted"}
    /\ phase' = [phase EXCEPT ![r] = "key locked"]
    /\ receiptAtLock' = [receiptAtLock EXCEPT ![r] = receipt[Key(r)]]
    /\ UNCHANGED <<history, receipt, reply, seenVersion>>

ReadReceipt(r) ==
    /\ phase[r] = "key locked"
    /\ LET prior == receipt[Key(r)] IN
       IF prior = NoReceipt
          THEN /\ phase' = [phase EXCEPT ![r] = "waiting for row"]
               /\ UNCHANGED reply
          ELSE /\ phase' = [phase EXCEPT ![r] = "done"]
               /\ reply' = [reply EXCEPT ![r] =
                     IF prior.hash = RequestHash(r)
                     THEN Answer("replayed", prior.version)
                     ELSE Answer("key_reuse", 0)]
    /\ UNCHANGED <<history, receipt, receiptAtLock, seenVersion>>

LockStep(r) ==
    /\ phase[r] = "waiting for row"
    /\ \A other \in Requests : phase[other] \notin {"row locked", "checked"}
    /\ phase' = [phase EXCEPT ![r] = "row locked"]
    /\ UNCHANGED <<history, receipt, receiptAtLock, reply, seenVersion>>

CheckVersion(r) ==
    /\ phase[r] = "row locked"
    /\ LET crossed == \E v \in (seenVersion[r] + 1)..Version :
                        Field(history[v]) = Field(r)
       IN IF seenVersion[r] # Version \/ crossed
          THEN /\ phase' = [phase EXCEPT ![r] = "done"]
               /\ reply' = [reply EXCEPT ![r] = Answer("version_conflict", Version)]
          ELSE /\ phase' = [phase EXCEPT ![r] = "checked"]
               /\ UNCHANGED reply
    /\ UNCHANGED <<history, receipt, receiptAtLock, seenVersion>>

Commit(r) ==
    /\ phase[r] = "checked"
    /\ receipt[Key(r)] = NoReceipt
    /\ history' = Append(history, r)
    /\ receipt' = [receipt EXCEPT ![Key(r)] = [hash |-> RequestHash(r), version |-> Version + 1]]
    /\ phase' = [phase EXCEPT ![r] = "done"]
    /\ reply' = [reply EXCEPT ![r] = Answer("saved", Version + 1)]
    /\ UNCHANGED <<receiptAtLock, seenVersion>>

RollBack(r) ==
    /\ phase[r] \in {"key locked", "waiting for row", "row locked", "checked"}
    /\ phase' = [phase EXCEPT ![r] = "aborted"]
    /\ reply' = [reply EXCEPT ![r] = Answer("aborted", 0)]
    /\ UNCHANGED <<history, receipt, receiptAtLock, seenVersion>>

Next ==
    \/ ReadWordingVersion
    \/ \E r \in Requests :
          LockKey(r) \/ ReadReceipt(r) \/ LockStep(r) \/ CheckVersion(r) \/ Commit(r) \/ RollBack(r)

Spec == Init /\ [][Next]_vars

StrictVersion == \A v \in 1..Version : seenVersion[history[v]] = v - 1

ReceiptSafety ==
    /\ \A i, j \in 1..Version : Key(history[i]) = Key(history[j]) => i = j
    /\ \A r \in Requests :
          LET prior == receiptAtLock[r] IN
          phase[r] = "done" /\ prior # NoReceipt => reply[r] =
              IF prior.hash = RequestHash(r)
              THEN Answer("replayed", prior.version)
              ELSE Answer("key_reuse", 0)
=============================================================================
