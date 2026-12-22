# Collaboration task boundaries

Collaboration manages human responsibility, discussion, delivery and acceptance.
Shared AI execution has been removed: there is no resource registration, offer,
consent, Switch, command dispatch, Resume or administrator reopen. Ordinary
workspace Agent/Squad execution and independent project knowledge remain separate.

Use the human product workflow for collaboration. Ordinary issue/task APIs cannot
substitute for it. A collaboration parent or source reference grants no access to
private content. A completed collaboration child may notify its ordinary parent
through the existing committed child-wakeup barrier.

## Human creation and delivery

Creation checks current source membership and the independent creation gate.
The source workspace owns the issue; external participants do not become members.
New tasks have no AI policy. Historical `manual` values only retain their original
exclusion from automatic knowledge extraction; they never grant execution rights.

Creation-options and details declare `human_delivery_version: 1`. A new client
connected to a server missing this contract keeps collaboration read-only and
preserves drafts. A legacy create request may retain its deprecated valid policy
field at the API boundary. An explicit structured AI target/test request is
refused atomically; an old AI mention pasted as text does not execute anything.

Human comments publish once and remain discussion. Mentioning a person can notify
them but does not transfer responsibility, return requested information or submit
a result. Private draft files become shared only after the owning action commits.
Removing a comment reference preserves already delivered files and result evidence.

The current handler submits a nonblank result and basis, each at most 65,536 UTF-8
bytes, with optional retained issue files and source comment. The initiator accepts
the exact pending submission or returns it to an explicitly chosen recipient with
a reason. An initiator handling their own task records and accepts a result
atomically, with an optional basis. Earlier results survive comment edits, resubmission and reopening.
Human delivery requires neither shared-run reports nor managed collaboration-stage
execution. Ordinary project/child completion contracts remain in force.

Human authority derives from active account, participation, role and lifecycle.
Only source membership does not grant transfer, acceptance or participant control.
Active participants may edit handoff notes (the existing versioned Markdown document) while the task is open. Historical
context versions preserve their original authors, including old Agent authors.

## Conversion

A current human source member can convert an unfinished ordinary issue or accept
and convert a pending triage issue through the dedicated human conversion flow.
Issue ID, number and original authorship remain unchanged. Ordinary conversion
preserves project, iteration and commitment; triage applies the confirmed
acceptance fields atomically. The authenticated dispatcher becomes the independent
collaboration initiator and acceptance owner, even when an Agent authored the issue.

The human reviews and confirms the entire description, historical comments and
attachments. Protected files are prepared in bounded batches before one atomic
commit; changed materials require a new review. Execution logs, private development
associations and unrelated child details are outside that grant. Active/deferred
execution, in-flight source work, private development targets and terminal issues
are ineligible. Completed execution history remains ordinary protected history.

Conversion never starts shared AI. Once converted, ordinary comment/file writes,
enqueue, retry and late callbacks must recheck classification and respect the
collaboration boundary. Use the dedicated human workflow; do not emulate conversion
with ordinary PATCH, a second issue, Agent credentials or a nonexistent CLI command.
Existing collaboration uses handoff; reverse and batch conversion are unavailable.

Preparation create/advance/cancel/commit share one actor/source/issue/request key
namespace. Unknown results retain the exact operation kind and frozen payload.
Close, Escape and refresh do not revoke a submitted request. Recover the original
result with GET; a strictly absent result permits only explicit same-request
continuation. Source loss removes content but preserves the actor's content-free
receipt lookup. Older servers without conversion capability retain ordinary work.

## Personal development

A current human handler can use the Web/Desktop personal Agent entry to create
one ordinary issue in an authorized workspace. The private association is not
an execution credential, a parent relationship or shared collaboration content.
Agents work on that ordinary issue using its existing permissions, comments and
execution rules. Do not infer or query a private collaboration source from it.

The human explicitly chooses a target project and any exact handoff-note/comment versions, reviews full source text and the final description, then confirms copying. Cross-workspace creation never inherits the source project ID. Private source references belong only to the association metadata, never ordinary task output. Source changes do not synchronize copied text. Basic personal-work v1 and its canonical digest remain stable; extended inputs require their independent capability/header. All writers share the original-request fence, including during rollback. A sealed refusal cannot be bypassed by reusing its key through another protocol.

The human reviews selected result text and links, confirms any draft append,
and submits the collaboration delivery. An Agent reply or ordinary issue
completion never performs that submission. Returned feedback enters an editable
ordinary comment draft; only the human's explicit send can continue execution.
Handoffs retain the same collaboration, and each handler uses their own ordinary
issue. The original initiator remains responsible for acceptance.

The human-only association API uses exact request recovery and current authority
checks on both sides. Replays cannot enqueue again. Missing/deleted targets retain
their original identity and do not authorize replacement work.

## Original request recovery

Keep the exact request identity and payload while its outcome is unknown. Use the
original-result GET before retrying. A missing result is not permission to rewrite
the payload under the same key. A confirmed rejection seals that intent; preserve
editable human content before creating a new explicit request.

Retired execution drafts cannot be replayed or block human operations. Old comments
with AI intent retain their text/files for explicit editing, never automatic send.
Old machine credentials cannot create comments, files, context or reports. Narrow
original-result reads and termination confirmation do not authorize new writes.

## Retained termination

An earlier launch permit may have reached a disconnected daemon. Stop requested
is not exit proven. Retain the original ledger, termination identity and capacity
reservation until valid evidence proves termination; never erase these to report
success. A run proved under lock never to have received launch authorization can
settle through the existing never-launched proof. Settlement cannot requeue input
or spawn a squad continuation. Every descendant needs its own proof.

Old collaboration environment/token credentials must fail explicitly, without
falling back to a user's ordinary credentials. There are no admitted new shared
runs and no Agent CLI workflow for continuing one.

## Managed knowledge

Formal accepted project delivery can trigger independent server-model extraction
and rule adoption. Existing project policy and human review remain authoritative;
background failure cannot undo acceptance. No-project and historical manual tasks
stay excluded, including manual drafts first submitted after upgrade. Reopen,
retry or migration must not silently remove that historical exclusion.

A source-authorized creator/current handler can propose exact handoff-note,
comment or retained historical sources. A target project lead or workspace
owner/admin with source access reviews the exact version. Corrections create a
reviewed replacement; withdrawals, expiry and source access loss suppress future
use. Human decisions prevail over background automation.

Ordinary authorized Agent execution may consume valid managed knowledge under
its existing runtime and per-launch checks. Managed project/collaboration
knowledge does not authorize collaboration shared execution, human acceptance,
policy changes or copying private material into base files. (Separate from
collaboration-managed knowledge, read-only lookup of a user's account-level
personal knowledge notes is covered by the `multica-knowledge` skill and
`multica kb` CLI.)

Human ordinary execution details may show exact historical knowledge preparation and launch facts under current source access. Preparation, started processes and observed sessions never prove model receipt or adoption. Missing or unreadable records are not zero knowledge; restricted preparation groups hide material metadata and counts. Input submission receipts are not part of this feature.
