---
name: multica-working-on-issues
description: "Use for Multica issue work: human collaboration authority and delivery, project knowledge, triage, PR linking and close intent, linked-PR state, metadata, comment revisions, status side effects, and sub-issue staging."
user-invocable: false
allowed-tools: Bash(multica *), Bash(git *), Bash(gh *)
---

# Working on Multica issues

Product contracts the runtime brief does not fully encode: PR linking vs close intent, linked-PR state, metadata keys, triage admission, status side effects, and sub-issue enqueue behavior.

For building mention links, load `multica-mentioning` instead — not this skill.

Every contract below is traced to source in `references/working-on-issues-source-map.md`. Read the [completion and batch contract](references/working-on-issues-source-map.md#completion-authority-and-partial-batch-outcomes): enforce needs exact human authorization; unknown never retries, skip is unsupported, and batch success is per item. The source map also documents the explicit ordinary completion CLI flow; hints never authorize. Before report snapshot capture, reads, or withdrawal, read [Frozen report snapshots](references/report-snapshots.md): Reporter is GET-only; human writes require explicit original intent. `multica issue budget` is for people only, a workspace owner or admin using their own credentials: the command and the server (403 `budget_forbidden`) refuse agent and task credentials, reads included, so never call it from a task ([why](references/report-snapshots.md#issue-budget-commands-are-for-people-only)).

## Collaboration tasks require their own workflow

Before collaboration delivery, files, recovery or knowledge proposals, read `references/collaboration-workflow.md` (human responsibility, exact-request recovery, retained history; shared AI execution is removed and old credentials cannot fall back to ordinary/human paths). For converted issues, read [Conversion](references/collaboration-workflow.md#conversion): recheck current classification before ordinary writes or execution. For personal development issues, use ordinary issue commands and read [Personal development](references/collaboration-workflow.md#personal-development) before copying handoff materials, choosing a target project, or recovering requests. For server-side knowledge adoption on project acceptance, read [Managed knowledge](references/collaboration-workflow.md#managed-knowledge).

## Triage admission precedes formal issue work

An issue's `admission_status` is separate from workflow `status`: only `not_required` and `accepted` permit formal work; `pending`, `rejected`, `duplicate`, and unknown values block protected writes with HTTP 409 `triage_review_required`. There is no `multica triage` CLI command; human review is required to admit issues, and plain **accept** never starts an agent. Before submitting triage intake or troubleshooting admission/Inbox pin rules, read [references/triage-admission.md](references/triage-admission.md).

## Iteration fields require a confirmed operation

Ordinary issue update and batch-update preserve existing iteration membership when iteration fields are omitted; client-written `iteration_rollover_count` and generic batch/Plugin iteration writes return HTTP 428. Period lifecycle operations require human preview-and-confirm with one stable `request_id` and never start execution. Before touching `current_iteration_id` or period APIs, read [references/iterations.md](references/iterations.md).

## PR linking and close intent are two distinct contracts

The GitHub webhook scans different PR fields for linking and close intent.

**Linking** scans the PR **title, body, OR branch** for a routable issue key
(`PREFIX-NUMBER`, e.g. `MUL-2759`). Each match writes an issue ↔ PR link row.
This is the link that `multica issue pull-requests` reads back — but see the
reference-only rule below: a key that appears **only** as a bare mention in the
body is linked yet hidden from that list.

```text
MUL-2759: add built-in issue working skill        # title prefix → links, shown
agent/matt/mul-2759-working-on-issues             # branch ref   → links, shown
```

**Close intent** is stricter and is a separate scan over **title or body only —
never the branch**. It fires only for a key placed immediately after a closing
keyword (`Closes` / `Fixes` / `Resolves`, optional `:` then whitespace). That
adjacency is what sets the link row's close-intent flag, the gate that
auto-advances the issue to `done` when the PR merges.

```text
Closes MUL-2759                                    # links AND records close intent
Fixes MUL-2759
Resolves MUL-2759
Fix login MUL-2759                                 # links only — keyword not adjacent
```

A bare title prefix or branch reference links the PR without closing the issue
on merge; only close intent can advance it to `done`.

The advance runs shortly after the webhook is acknowledged, not inside it.
Transient refusals are retried for up to 24 hours. If the merge cannot complete
the issue, the issue keeps its status and gets a system comment naming the PR
and the reason code; check the delivery evidence and mark it done yourself only
when the project's delivery policy allows it.

**Reference-only links (hidden from the PR list).** A key that appears **only**
as a bare mention in the body — no closing keyword, and not in the title or
branch — still writes a link row, but the row is flagged `reference_only` and
**excluded from `multica issue pull-requests`** (and the issue's right-side PR
list in the UI). This keeps passing mentions like `Related MUL-2759` or
`Follow up in MUL-2759` from surfacing an unrelated PR as if it were working on
that issue. To make a PR show up for an issue, put the key in the title, the
branch, or after a closing keyword in the body — not as a loose body reference.

```text
Closes MUL-2759 in the body                        # links and shown
Related to MUL-2759 in the body (no title/branch)  # links but reference_only → hidden
```

### Default for code-changing issue work

When an issue run changes code in a checked-out GitHub repo, the default handoff
is to open or update a PR before posting the final Multica issue comment, unless
the user explicitly asked for a local-only change or no PR. This is a default, not
an unconditional command: if no code changed, say no PR is needed; if PR creation
is blocked by auth, failing tests, or missing remote state, report that blocker
instead of pretending the run is complete.

Use a routable issue key in the PR title, body, or branch so the webhook can link
the PR back to the issue. If the PR should close the issue on merge, put the key
immediately after a closing keyword in the title or body, for example:

```text
MUL-2759: fix login redirect        # links only
Closes MUL-2759                     # links and records close intent
```

In the final issue comment, include the PR URL when a PR exists. If the task did
not produce a PR because no code changed or the user asked not to create one, say
that explicitly.

## Reading a linked PR's real state

When a step depends on PR state, query Multica's link table — do not infer it
from branch names, GitHub search, memory, or `pr_url` metadata (which can be
stale).

```bash
multica issue pull-requests <issue-id> --output json
```

Returns `{"pull_requests": [...]}`. Each element exposes:

- `number`, `html_url`, `title`
- `state` — the PR lifecycle as a **single enum**, one of `merged`, `closed`,
  `draft`, `open`. There is no separate `draft` or `merged` boolean in the
  response; the server folds them into `state` (merged wins, then closed, then
  draft, else open).
- `merged_at` — non-null once merged; a second confirmation of `state: merged`.
- `provider` — `github`, `forgejo`, `gitea`, or `gitlab`.
- `mergeable_state` — mirrors GitHub (`clean` / `dirty` surfaced; other values
  round-trip as unknown; retained for compatibility).
- GitHub API snapshot fields: `snapshot_available`, `mergeable`,
  `merge_state_status`, `checks_rollup`, `checks_total`, `checks_passed`,
  `checks_failed`, `checks_running`, `failed_check_names`,
  `snapshot_fetched_at`, and `snapshot_stale`. `snapshot_available == true`
  means the feature is enabled and the snapshot matches the PR's current head.
  Only then does `checks_rollup == null` mean "no checks"; false means the
  snapshot feature is disabled, has not fetched yet, or only has an old head.
- `checks_conclusion` — coarse CI compatibility status: `passed`, `failed`,
  `pending`, or `null`. GitHub derives it from the current API snapshot;
  Forgejo/Gitea/GitLab derive it from webhook commit statuses. Backed by the
  provider-appropriate check counts.

So "is it merged?" is `state == "merged"` (or `merged_at != null`); "is it still
a draft?" is `state == "draft"`; coarse CI status is `checks_conclusion`.

If the command returns no linked PRs after a PR was opened, the link scanner did
not observe a routable issue key in the PR title/body/branch — or the only match
was a bare body mention, which links as `reference_only` and is hidden from this
list (see the reference-only rule above).

## Recoverable delegation comments

For attachment-free ordinary delegation, retain one canonical nonzero UUID with `issue comment add <issue-id> --idempotency-key <key>`; this is separate from collaboration `--request-id`.
Inspect `trigger_outcomes` and matching `delegation_receipt`: `recorded` retains explicit agent/squad target/task identities, never completion or an implicit follow-up guarantee. Offline runtimes may queue work to wait; unbound/unusable runtimes are refused. `runtime_observation` is historical, not current availability. Recover with `multica issue comment receipt <issue-id> <key>` under the same actor/originator and current authority; recovery never recomputes that observation.
Unknown or missing receipts never permit reposting or a new key; older servers may ignore the key. Attachments, unkeyed creates and edits remain immediate-only. See `multica-mentioning` for the complete receipt contract.

## Editing an existing comment

Use `multica issue comment update --help` for the command's input flags and
side effects. It takes a **comment ID**, not an issue ID, and requires the
positive `revision` from a fresh, full read:

```bash
multica issue comment list <issue-id> --thread <comment-id> --full --output json
multica issue comment update <comment-id> --content-file comment.md --expected-revision <revision>
```

Read the complete body before replacing it; do not edit from a `--summary`
preview. Authors may edit their own comments; agent authors require a verified task credential, never agent/task header hints. Managing another author's comment requires a human JWT/session or personal access token and a current workspace owner/admin role; task and Cloud credentials cannot borrow that role for edits, attachment replacement or deletion. An agent's delivery report (an agent comment with its source task and a `multica-delivery` block) is gate evidence: only the authoring agent, through its verified task credential, may edit or delete it, and deleting a comment whose replies include one is refused too (409 `delivery_report_protected`). To correct your own report, edit it; a second report from the same task makes the gate read neither.
A revision conflict returns an error without retrying: read the newest body and merge your change before using its revision. Merely resending with the newer number would overwrite another editor's work.

Changing a dispatch-eligible comment cancels its old in-flight runs and
re-evaluates triggers under the editor's current invocation permissions. Use
`--output json`; match every intended target's type/UUID in `trigger_outcomes`.
`queued`/`coalesced`/`deferred` confirm admission, not completion; blocked, missing or
unknown receipts leave delegation unconfirmed. The CLI warns without failing a
saved write. Do not blindly repost; comment reads cannot recover that receipt.
Existing attachments stay; attach new files with `issue comment add --attachment`.

## Metadata: durable custom state

Metadata is a free-form KV bag of durable issue state. Reading metadata is safe.
Writing a metadata key is a state mutation and should be tied to an explicit
task requirement to record that state for later readers or runs. Keys are
whatever your workflow needs — the platform curates no vocabulary; pick short
snake_case names and reuse them consistently within your workspace.

Never store secrets, tokens, or API keys in metadata.
Not metadata: logs or summaries; runtime bookkeeping such as timestamps,
attempt counts, or agent IDs; or other single-run details such as
files touched and investigation notes — those belong in the result comment.

```bash
multica issue metadata set <issue-id> --key <key> --value <value>
multica issue metadata delete <issue-id> --key <stale-key>
```

`--value` is JSON-parsed by default (bool/number are sniffed); pass `--type
string|number|bool` to force a type.

## Custom properties: typed workflow state

Workspaces may define custom issue properties (Severity, Environment, QA
Status, Reviewer, ...). Properties are the typed, user-visible sibling of
metadata: values are validated against the definition (select options, date
format, http(s) URL, member reference), visible in the issue sidebar, and
addressed by name.

- Read what exists before writing: `multica property list` shows the catalog;
  `multica issue property list <issue-id>` shows values set on the issue.
- Set values by property name and option name — the CLI translates to ids:

```bash
multica issue property set <issue-id> --name Environment --value staging
multica issue property set <issue-id> --name Platforms --value "iOS,Android"
multica issue property set <issue-id> --name Reviewer --value Bohan
multica issue property unset <issue-id> --name Environment
```

- A validation error lists the legal options — fix the value and retry.
- `actor` / `multi_actor` properties (Reviewer, Escalation contact, ...) hold
  workspace members only. `--value` takes a member name, email, UUID, short id,
  or an explicit `member:<uuid>`; `multi_actor` takes a comma-separated list
  (duplicates dropped, order kept, max 20).
- Definitions may include an optional catalog icon for visual identification;
  it does not change the property's type or value validation.
- Agents cannot create or edit property definitions (owner/admin humans only).
  If a needed property does not exist, propose it in a comment instead.
- Property vs metadata: if the value is workflow state a human should see and
  filter by, and a definition exists, prefer the property. Metadata stays the
  free-form bag for durable custom issue state.

## Delivery verification target

Only for a QA or review/gate run (`qa-engineer`, `code-reviewer`, `security-reviewer`, `migration-reviewer`, `experience-validation-engineer`, `agent-evaluator`) with this runtime heading. Check the assigned resource, commit and tree against the actual checkout. Keep the pinned worktree unchanged. If you cannot verify the version or coverage, report the gap without claiming a pass. Never infer a target from quoted comments.
Post one explicit result comment on the current issue. Describe coverage against each requirement, cite raw results or findings, then end the comment with exactly one matching block below. Keep the JSON on a single line. Replace all sample values with your own observations and the full lowercase commit ID. No blocks on progress updates, implementer self-checks, or ordinary runs.

QA (`qa-engineer`) must report the actual command and counts, with the exit code in prose. Use `fail` on failure. A pass requires at least one passing test, no skipped or failed tests and complete coverage of the required checks.
```multica-delivery
{"commit":"<commit>","verdict":"pass","command":"go test -count=1 ./retry","passed":2,"failed":0,"skipped":0}
```

Review and specialist gate roles (`code-reviewer`, `security-reviewer`, `migration-reviewer`, `experience-validation-engineer`, `agent-evaluator`) use `fail` with stable open IDs in `must_fix` and give locations and reproductions in prose. Only list prior IDs actually verified fixed on a newer commit in `resolved`; a finding raised on this same commit stays open even if listed. Never list one ID in both arrays. Use empty arrays if none. A revision change alone never resolves a finding.
```multica-delivery
{"commit":"<commit>","verdict":"pass","must_fix":[],"resolved":["F1"]}
```

## Structured lifecycle handoffs

For `rca`, `incident-learning`, `rollout`, `agent-evaluation`, and `governance` handoffs, submit structured evidence with `multica issue lifecycle-handoff <issue-id> --file <json> --output json` (or `--stdin`). This endpoint requires `Contributor` autonomy or higher: `Observer` and comment-restricted roles must instead output the schema-aligned evidence in their issue comment for a coordinator or human to submit. Read [references/lifecycle-handoffs.md](references/lifecycle-handoffs.md) for the exact per-kind JSON schemas and fail-closed decision rules.

## Status changes have server side effects

A status change is not cosmetic — the server enqueues or skips agent work based
on it. The contracts below apply to formal issues after the triage admission
boundary above; a pending issue cannot be admitted by changing its status.

A workspace may define custom statuses beyond the seven built-ins; when any
exist, the runtime brief's Available Commands section lists this workspace's
catalog. A custom status inherits its category's behavior in full, and each
built-in key below is also the name of its category — so read these bullets as
category rules. Two writes are literal-key exceptions, not category rules: the
failed-task rollback below writes the literal `todo` key, and a merged PR with
close intent writes the literal `done` key.

- **`backlog`** parks an agent-assigned issue: the assignee is set but no task
  fires. Moving `backlog → todo` (or any non-done/non-cancelled status) enqueues
  the assigned agent then.
- **`in_progress` / `in_review`** are explicit status writes. Follow the
  runtime workflow within your role and current permissions. Start work on
  the requested deliverable in `in_progress`, record blockers as `blocked`
  and move to `in_review` only when the whole deliverable awaits acceptance.
  Keep partial work in progress. Pure discussion or advice changes no status.
  Decide by what the issue asks for, not the trigger, lifecycle or assignee.
  In a gated project, submit only the verified candidate. Stale CI refreshes once on submission or acceptance. Follow the refusal’s recovery action. Recheck any changed head and never self-accept.
  Squad leaders: dispatching members is not delivery — a dispatch turn
  leaves the parent `in_progress`, and it moves to `in_review` only when a
  later re-trigger confirms the overall goal is met.
- **`in_review`** records delivery awaiting acceptance; moving to it is an
  explicit mutation. A child in `in_review` still awaits acceptance and does not close the stage.
- **`done`** is confirmed by a human or existing integration; status-only CLI done/custom writes first read the non-authorizing hint (`evaluation_key:null`) and only the actual PUT decides success.
- A merged PR with close intent (`Closes MUL-XXXX`) can advance the issue to `done`;
  child `done`/`cancelled` transitions notify the parent only when the stage closes.
- **`cancelled`** is a terminal, user-driven decision to close the issue. Like
  `done`, it starts no new work on the closed issue; a child may close its parent's
  stage. It does **not** stop tasks already in flight (MUL-4465); cancel the running task itself.
- **Failed issue-triggered tasks** may roll an issue from `in_progress` back to
  `todo` when no active task / retry remains — that is the main server-owned
  status write on the agent-run path.

## Claim ownership without duplicating a run

Assigning an active issue to an agent normally starts a run. When the work is
already underway and the write only records ownership or progress, pass
`--no-start` on every command in that flow — suppressing the assignment alone
does not suppress a later status update:

```bash
multica issue assign <issue-id> --to-id <agent-id> --no-start
multica issue update <issue-id> --assignee-id <agent-id> --no-start
multica issue status <issue-id> in_progress --no-start
```

Before self-assigning, check the target issue's comment history for an existing
claim and any `## Active sibling runs` block (its `run-messages` commands show
work in flight). The server also suppresses a trusted self-assignment when the
exact target `(issue, agent)` pair already has a non-terminal task, but it
deliberately keeps same-agent handoffs to a fresh issue starting runs: cross-issue
serial chains and cross-issue handoff batches rely on that. A triage batch's
ordinary acceptance remains non-executing.

## Sub-issues: `todo` starts work now, `backlog` parks it

On a formal agent-assigned issue, create status decides whether the assignee fires
immediately. A non-backlog status (e.g. `todo`) enqueues the agent at create
time; `backlog` sets the assignee without triggering.

Parallel children — all start now:

```bash
multica issue create --title "..." --parent <issue-id> --assignee <agent> --status todo
```

Strictly serial children — park later steps, promote one at a time:

```bash
multica issue create --title "Step 2: ..." --parent <issue-id> --assignee <agent> --status backlog
multica issue status <child-id> todo   # promote when the previous step is truly done
```

Creating every serial step as `todo` enqueues the whole chain at once.

### Stages: order sub-issues into barrier groups

`--stage <N>` (N ≥ 1) groups sub-issues under the same parent into ordered
stages. The parent assignee is woken **once, when a whole stage finishes** —
i.e. every sub-issue in the lowest unfinished stage has reached a terminal
status (`done`/`cancelled`). Delivery at `in_review` leaves that barrier open.
A completion that does not close a stage is silent
(no comment, no wake). A sibling set with **no** stages is one implicit stage,
so the parent is woken once when the *last* sub-issue finishes — not on every
child.

Human completion/cancellation of a collaboration child uses this same barrier
after commit. Its ordinary agent/squad parent can wake; a collaboration parent
retains its human lifecycle and never starts shared AI. The wake carries only the shared child's identifier
and title, without granting the parent agent access to its private content.
Advancement is agent-driven: the server only detects the closed barrier and
wakes the parent assignee, who then decides whether to promote the next stage's
`backlog` sub-issues to `todo`.

```bash
# Stage 1 runs now; later stages parked until promoted
multica issue create --title "Research A" --parent <id> --assignee <agent> --stage 1 --status todo
multica issue create --title "Research B" --parent <id> --assignee <agent> --stage 1 --status todo
multica issue create --title "Build"      --parent <id> --assignee <agent> --stage 2 --status backlog
multica issue create --title "Ship"       --parent <id> --assignee <agent> --stage 3 --status backlog
```

When both Stage 1 sub-issues finish you (the parent assignee) are woken with a
"Stage 1 complete" comment. Inspect the layout, then promote the next stage:

```bash
multica issue children <parent-id>             # sub-issues grouped by stage
multica issue status <stage-2-child-id> todo   # promote when its deps are met
```

`issue children --output json` reports per-stage `done` counts. A workspace may
define custom statuses beyond the 7 built-ins; a custom status counts as done
here when its category is `done` or `cancelled`, which is what `status_category`
on each child carries. Read `status_category` rather than matching `status`
against the built-in names.

Read each sub-issue's description before promoting and only promote items whose
stated dependencies are met; if a description conflicts with the parent's
breakdown, leave it `backlog` and comment to confirm first.

## Incorrect → correct

PR title (link the issue):

```text
Fix login redirect                  # incorrect — no issue key, won't link
MUL-2759: fix login redirect        # correct — links the PR
```

Serial / phased sub-issues (don't start the whole chain at once):

```bash
# incorrect — all fire immediately, no ordering
multica issue create --title "Step 2" --parent <issue-id> --assignee <agent> --status todo
multica issue create --title "Step 3" --parent <issue-id> --assignee <agent> --status todo

# correct — stage them; Stage 1 runs, later stages park and are promoted as
# each stage's barrier closes
multica issue create --title "Step 1" --parent <issue-id> --assignee <agent> --stage 1 --status todo
multica issue create --title "Step 2" --parent <issue-id> --assignee <agent> --stage 2 --status backlog
multica issue create --title "Step 3" --parent <issue-id> --assignee <agent> --stage 3 --status backlog
```

## References

- `references/working-on-issues-source-map.md` maps triage/retry, PR links and close intent, backlog enqueue, child-done/stage barriers, lifecycle handoffs, and issue/metadata CLI contracts to source.
- `references/lifecycle-handoffs.md` — CLI usage, authority split, and per-kind schemas for `POST /api/issues/{id}/lifecycle-handoffs`.
- `references/triage-admission.md` & `references/iterations.md` — full triage intake/review rules and iteration preview-and-confirm contracts.
