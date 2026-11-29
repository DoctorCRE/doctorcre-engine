----------------------------- MODULE DocChatClaims -----------------------------
EXTENDS Naturals

CONSTANT MaxClaims
VARIABLES turn, claim, lease, runner, promptReleased, backupStage, starts
vars == <<turn, claim, lease, runner, promptReleased, backupStage, starts>>

Init ==
    /\ turn = "queued"
    /\ claim = 0
    /\ lease = "none"
    /\ runner = "none"
    /\ promptReleased = "unset"
    /\ backupStage = "none"
    /\ starts = 0

Claim(r) ==
    /\ turn = "queued"
    /\ claim < MaxClaims
    /\ turn' = "working"
    /\ claim' = claim + 1
    /\ lease' = "start allowed"
    /\ runner' = r
    /\ promptReleased' = IF r = "mac" THEN "no" ELSE "unset"
    /\ backupStage' = IF r = "backup" THEN "before request" ELSE "none"
    /\ UNCHANGED starts

ReleaseMacPrompt(token) ==
    /\ turn = "working" /\ runner = "mac" /\ token = claim
    /\ lease = "start allowed" /\ promptReleased = "no"
    /\ promptReleased' = "yes"
    /\ starts' = starts + 1
    /\ UNCHANGED <<turn, claim, lease, runner, backupStage>>

BackupFirstRequest(result) ==
    /\ turn = "working" /\ runner = "backup"
    /\ backupStage = "before request"
    /\ backupStage' = result
    /\ starts' = IF result = "first credit refusal" THEN starts ELSE starts + 1
    /\ UNCHANGED <<turn, claim, lease, runner, promptReleased>>

BackupContinuationRefused ==
    /\ turn = "working" /\ runner = "backup" /\ backupStage = "accepted or uncertain"
    /\ backupStage' = "later credit refusal"
    /\ UNCHANGED <<turn, claim, lease, runner, promptReleased, starts>>

ClearClaim(newTurn) ==
    /\ turn' = newTurn
    /\ lease' = "none"
    /\ runner' = "none"
    /\ promptReleased' = "unset"
    /\ backupStage' = "none"
    /\ UNCHANGED <<claim, starts>>

FinishMac(token, result) ==
    /\ turn = "working" /\ runner = "mac" /\ token = claim /\ lease # "expired"
    /\ IF result = "blocked"
       THEN ClearClaim(IF promptReleased = "yes" THEN "failed" ELSE "queued")
       ELSE /\ result = "failed" \/ promptReleased = "yes"
            /\ ClearClaim(result)

FinishBackup(token, result) ==
    /\ turn = "working" /\ runner = "backup" /\ token = claim /\ lease # "expired"
    /\ CASE backupStage = "first credit refusal" -> ClearClaim("queued")
         [] backupStage = "later credit refusal" -> ClearClaim("failed")
         [] backupStage = "accepted or uncertain" -> ClearClaim(result)
         [] OTHER -> result = "failed" /\ ClearClaim("failed")

Clock ==
    /\ turn = "working" /\ lease # "expired"
    /\ lease' = IF lease = "start allowed" THEN "finish only" ELSE "expired"
    /\ UNCHANGED <<turn, claim, runner, promptReleased, backupStage, starts>>

Expire ==
    /\ turn = "working" /\ lease = "expired"
    /\ ClearClaim(IF promptReleased = "no" THEN "queued" ELSE "failed")

Next ==
    \/ \E r \in {"mac", "backup"} : Claim(r)
    \/ \E token \in 1..MaxClaims :
          \/ ReleaseMacPrompt(token)
          \/ \E outcome \in {"blocked", "answered", "failed"} : FinishMac(token, outcome)
          \/ \E outcome \in {"answered", "failed"} : FinishBackup(token, outcome)
    \/ \E result \in {"first credit refusal", "accepted or uncertain"} : BackupFirstRequest(result)
    \/ BackupContinuationRefused
    \/ Clock
    \/ Expire

Spec == Init /\ [][Next]_vars

NoAutomaticSecondStart == starts <= 1 /\ (starts = 1 => turn # "queued")
=============================================================================
