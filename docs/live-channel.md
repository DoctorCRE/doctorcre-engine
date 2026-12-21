# Live channel

Current data should reach the partners when a change matters. Idle pages should let the database sleep. The live channel provides invalidations, and each page uses its ordinary authorized read to retrieve the updated content.

## One Durable Object

One Engine Durable Object gives tabs, Doc links and registered jobs a shared connection point with a single order of notices. Hibernating sockets keep idle clients connected without separate page polling, Worker instances tracking their own subscribers or repeated queries to the business database.

The channel orders committed notices for transport. A business change identifier has a different purpose. PostgreSQL can allocate a lower identifier to a transaction that commits later, so a high-water mark on those identifiers can lose a visible change. A reconnect can recover its authorized notices or reread the visible views when the available history cannot cover the gap. [Decision 222](decisions.md#L430)

## Where notices come from

Publish for a committed effect. A transaction can roll back or another transaction can commit while the first is still open. The notice follows the save that produced it. If the send is lost, the read still reflects the committed state when the partner returns. Confirmed work stays confirmed. [Commit-scoped changes](../schema/add-deal-watch-xid8.sql), [publication tests](../engine/live/transactions.test.ts)

A notice is a reason to reread, with only the minimum routing information. A page refreshes the visible data relevant to its subscriptions. Hidden or idle views can catch up when the partner returns. Home gathers the notices heard within two seconds into one read of each tile, and a new day reads at once. Because a notice follows its commit, a read that started after the notice arrived already shows it. Home skips that notice, including the echo of its own save, and gives a notice heard during a read one more read. [Home live refresh](../app/src/ui/home/home.tsx) Presence and readiness communicate current availability without taking the place of record or claim authority.

## Who may connect

Browser tabs receive authorized shared notices and their own private notices. Doc turns, credentials and mail context stay within the authorized owner or linked device. A job receives only notices for its registered audience and role. Opening a link or socket does not grant authority to fetch a record, and an identifier that embeds a private address or provider identifier does not belong in a notice.

Keep the original App origin check on a partner socket. Job and Doc-link credentials are distinct from browser sessions. Revocation reaches the affected subscriber, and reconnecting does not broaden what the actor can replay. [Sign-in ownership](sign-in.md), [Doc link setup](doc-harness/setup.md)

## Deal presence

Presence answers whether the other partner is viewing this exact deal right now. Require current permission to view the deal and expire abandoned presence. Treat a heartbeat as presence evidence only. It is not a view of mail, actions, drafts or unrelated tabs.

## Weekly call presence

During the weekly call each partner sees the other's selected deal, field and pointer. Only a writable partner session can join. Read-only tabs, Macs and jobs neither join nor receive. Each join and 20-second renewal asks the Engine for the open call and its deals. Motion never reads the database. Presence lives only in the hub's memory and never reaches storage, replay or logs. A lease ends 60 seconds after its last confirmation on both sides, even without a close.

A pointer travels as a fraction of a named cell, at most once every 60 ms per partner. It lands at the same fraction of the receiver's own cell, or nowhere when that cell is filtered, scrolled away or covered. After hibernation the hub asks surviving partner tabs to rejoin once. It holds any list that would drop a partner still returning and never restores a pointer. Page bundles import the shell's live channel module, so a tab keeps one socket.

## The Doc link

A connected Mac signals the availability of the configured plan and eligible mail work for its partner. A notice can prompt a claim, but the committed claim decides who can start work. A disappearing Mac or missing readiness is an availability signal. It does not prove that a model never started. [Doc backup](new-database.md#doc-backup), [mail readiness migration](../schema/add-doc-mail-work-ready.sql)

## What stays scheduled

A timer is for work whose cause is time. Midnight in Central, a scheduled reply, a lease expiry, a backup grace deadline and periodic business work depend on a clock. A committed save, a change in readiness or a user returning to a view already supplies an event. New producers should preserve that distinction rather than introducing independent page clocks.
