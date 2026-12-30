# Spec: approval before a filing goes to CBP

## Goal

A broker can require that a licence holder, or a person the licence holder names, approves the exact content of a filing before it goes to CBP. Others prepare and ask. Any change cancels the approval. Every approval and every send without one is recorded.

Done means: with approvals on, no way of sending (app, bulk, public API, correction, cancellation, release, in-bond event) reaches CBP without a valid approval or a recorded emergency send; with approvals off, everything behaves exactly as today.

Decided by the founder, Dec 30 2026: the licence holder and the people they name approve; others prepare; when they are away, an emergency send works only if the broker allowed it, and is always recorded.

## Words

| Word | Meaning |
|---|---|
| Approver | An active member the licence holder named, or the licence holder. Two-step sign-in must be on |
| Content | The CBP records of the filing as built, with filer code and port, without the message envelope (tag, transmission date) and with the contact person blank |
| Approval | One person's yes to one action (send, correct, cancel, release, in-bond event) on one record with one content |

## Rules

1. **Off by default, per broker.** `approvalScope`: `OFF`, `ENTRIES` (entries, releases, in-bond) or `ALL` (also ISF and air). Not possible for an organization on the legacy route, and an organization with approvals on cannot be moved to that route: both changes take the same lock.
2. **Who decides who.** The first licence holder is named by an owner when approvals are turned on. From then on only a licence holder can name or remove approvers, name another licence holder, allow emergency sends, change the scope or turn approvals off. An owner who is not a licence holder cannot. If no active licence holder is left, sends that need approval stop, and our staff can name one with a typed reason. A licence holder cannot be made view-only. When an owner turns approvals on again with a new licence holder, the approvers of the one before are no longer approvers. Every change is in the audit log, written in the same transaction. The right belongs to one person in one organization, not to the account: it ends when they are removed, deactivated, join another organization or register again, and naming them again is a new right. The last licence holder cannot be removed from the team by somebody who is not one; our staff can, with a typed reason.
3. **An approver's own send counts as their approval** of what they send, one filing at a time. It is recorded as one. Bulk send never approves: it sends what is already approved and lists the rest.
4. **The public API never approves.** A send by key that needs approval answers 409 `APPROVAL_NEEDED` and leaves a request in the queue. The request is written after the refused send is undone, in its own transaction, and repeating the call does not make a second one. Sent back with the same content, it answers `APPROVAL_SENT_BACK` with the note. After approval, the same call sends it.
5. **Content, not just the record.** The approval keeps a hash and a copy of the content. At the send, the hash of what is going out must be the same. An edit, another client, another action: a new approval. So does a new tariff or exchange rate that changes the figures: the page then says that the figures changed, not the entry.
6. **Warnings are part of it.** The approval keeps each warning the approver saw, code and text, and which other filings share the bill. The reason typed for a second filing on a bill is kept on the approval, and used without typing it again by the send that uses that approval, if the approver saw every one of those filings. Any other send asks for the reason. A warning at the send that the approver did not see needs a new approval, except the two that come from the clock alone (`DEADLINE_PASSED`, `FDA_PN_TIMING`): lateness never blocks a filing, so it must not void an approval either. They are shown to whoever sends and kept with the send.
7. **Used once.** An approval belongs to the send that used it. If that send provably never left (`FAILED`), a requested approval can be used again. An approver's own send and an emergency send cover that one message only and are never matched later. After CBP has answered, or may have received it (`UNKNOWN`, also when our staff later settle it as not received), the next send needs a new one, also with the same content. A record and action have at most one live approval, asked for or given.
8. **The approver still has to be one at the send.** While their two-step sign-in is off, what they approved does not count. Removed, deactivated or no longer named: the approvals they gave and nobody used are void, and stay void if they are named again: an approval points at the right it was given under.
9. **Emergency send.** Only if the licence holder allowed it; by a person in the app, never by key or in bulk; to send, correct, release or report an in-bond event, never to cancel; with a typed reason. All approvers are told at once: the notices are written with the send, and if they cannot be, or nobody else can review it, it does not go. This notice cannot be switched off. The queue says when the message never left. It stays in the queue until an approver has reviewed it.
10. **Sent back.** An approver can send a request back with a note, also one that is approved and not sent yet. The person who asked is told. Asked again by a person, it is a new request, also with the same content. The person who asked, or an approver, can withdraw a request.

## The one check

Every native filing send runs `transmitNative`, which stores the message and claims the record in one transaction. The check runs there, after the claim, in the same transaction:

- `claim.approval` is a required part of a claim: what the action is, the content, the warnings, who sends, and whether it came by key, in bulk or as an emergency. A new sender does not compile without it.
- `claim.approval` is read after the claim, because other filings for the bill are only known then.
- A send without a claim must say why it needs none: `query` (only CQ and FSQ) or `certification` (refused in production).
- Refused means the transaction is undone: nothing stored, nothing claimed, nothing sent.
- The organization's row is locked first, before anything else in the transaction: shared by a send (`FOR SHARE`), `FOR NO KEY UPDATE` by a change of scope, rights, membership or route. Sends do not wait for each other.
- Next comes a lock on the record and action, before the record is claimed; asking, approving, sending back and withdrawing take the same two in the same order.
- The message row keeps which approval, or which emergency send, let it go.

Outside `transmitNative`:

- **Legacy route.** It cannot carry an approval, so it refuses while approvals cover the filing, inside its own claim. This includes cancelling an old ISF that CustomsCity still holds after the organization moved to the native route.
- **Certification console.** Staff only and refused in production; the one named exception.

A test lists the only files that may import `transmitNative`, the transport, the legacy gateway or its client, and that every sending route of the console is refused in production.

The approval also keeps a copy of the record's data, so that the approver, and later an auditor, can read what was approved. The copy is for people; the hash decides.

An ISF correction is not saved on the ISF until CBP accepts it, so the request itself keeps the proposed changes and the approver sees them against what CBP holds.

## Asking

Asking goes through the send route of the filing itself, with `askApproval`. Everything is checked and built as for a send; then the transaction is undone and the request is written, with exactly what would have gone. Any value but `false` asks, so a mistake does not send. When nothing needs approval, or the route is the legacy one, the answer is `APPROVAL_NOT_NEEDED` and nothing is sent. Bulk send and the public API take `askApproval` too. `emergencyReason` on the same route is the emergency send.

`/api/v1/approvals`: `queue`, `requests/:id`, `history/:filingId`, and `requests/:id/approve`, `/send-back`, `/withdraw`, `/review`. Approving sends nothing.

## Data (additive)

- `organizations`: `approval_scope` (default `OFF`), `approval_scope_since` (what was asked for or approved before it does not count), `emergency_send` (default false; false again when the last licence holder leaves).
- `filing_approvers`: organization, person, licence holder or not, licence number, who named them and when, when and why it ended. At most one live right per person.
- `filing_approvals`: organization, record type and id, action, content hash, content copy, warnings, status (`REQUESTED`, `APPROVED`, `USED`, `RETURNED`, `CANCELLED`), kind (`REQUESTED`, `OWN_SEND`, `EMERGENCY`), who asked and when, who decided, when and under which right, names as they were then, note or reason, reviewed by and when, and why a cancelled one ended (withdrawn and by whom, asked again, sent by an approver or as an emergency, settings changed).
- `cbp_transmissions.approval_id`.

Rows are never deleted by the app and do not go with the record. A unique index allows one `REQUESTED` or `APPROVED` row per record and action.

The off-site copy of a message carries its approval, and a restore puts the approval back before the message, as used.

## Screens

1. Settings, Approvals: scope, licence holder, approvers, emergency send. Read-only for everybody else.
2. Entry, ISF, in-bond and air pages: **Send** becomes **Ask for approval** for people who prepare. The page says who approved what and when, or why the approval no longer counts. Approvers see **Approve and send**, **Approve**, **Send back**. A record that changed since it was asked for says so and cannot be approved (`CHANGED_SINCE`): it has to be asked for again. A correction of an ISF is not on the shipment until CBP accepts it, so its page shows the asked-for changes next to what CBP holds, and sends exactly those. Several ISFs at once: the approved ones go, and for the others approval is asked.
3. A queue, newest first, with the importer: waiting for approval, approved and not sent, sent back, emergency sends to review. A line on the dashboard.

`APPROVALS` = off, staff or all, like the other staged features, decides who can see and turn on the feature. It does not switch off a protection a broker turned on: the check follows the organization's setting.

## Tasks

| # | Task | Done when |
|---|---|---|
| 1 | Table, columns, the rule as a function, content hash | Every rule above has a test; the migration only adds |
| 2 | The check inside `transmitNative`, all senders, the legacy route, the off-site copy and restore | Database tests: each way of sending refused without approval and let through with one; off changes nothing; a used approval is still used after a restore |
| 3 | Settings, who may change them, and every way a right ends. Every change of the scope cancels the open requests and approvals: one from before must not count after a time without the check | Tests for every "only a licence holder", removal, deactivation, invitation, new registration, route change |
| 4 | Ask, approve, send back, emergency, review; notices | Route and database tests, two people at the same moment |
| 5 | Entry and release screens, queue | Browser check at three widths, keyboard, both themes |
| 6 | ISF, in-bond and air screens, bulk, public API documents | The same |
| 7 | Settings screen, dashboard | Browser check |

## Boundaries

- Always: approvals off means today's behaviour, byte for byte.
- Ask first: turning it on for anyone, production.
- Never: say that the feature makes a broker compliant. What a licence holder must review is the broker's to decide.

## Open questions

1. Are ISFs covered by default when a broker turns approvals on? Built as a choice; suggested: entries only, because an ISF has a deadline before loading.
2. For a customs lawyer: may a person without a licence approve on the licence holder's behalf?

## Added after the review

- An approval is for the version on the approver's page. If the record changed since the page was opened, approving is refused (`STALE_VERSION`), also when a new request for the newer version was made meanwhile. In-bond and air sends check the shown version too, as ISF and entries did.
- An approval to delete ends when a correction is sent.
- Making an approver view-only ends their right. A licence holder has to give theirs up first.
- One of several filings that is sent alone after a question still counts as bulk, so it is never an approver's own approval.
- The queue says which requests and approvals no longer count.

### Going back to an older version of the server

An older version does not know the setting: a company that has approvals on would send without them, and nobody would be told. So before going back while any company has approvals on: tell those companies. Before going forward again: end the rights of everybody who was deactivated or removed in between. Going back while every company has them off changes nothing.
