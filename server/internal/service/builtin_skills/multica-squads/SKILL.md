---
name: multica-squads
description: "Use when creating, inspecting, updating, assigning to, or debugging a Multica squad, including how leader routing picks who runs."
user-invocable: false
allowed-tools: Bash(multica *)
---

# Multica Squads

## Quick start

If debugging why a squad did or did not run, inspect first:

```bash
multica issue get <issue-id> --output json
multica squad get <squad-id> --output json
multica squad member list <squad-id> --output json
multica issue comment list <issue-id> --roots-only --summary --output json
multica issue comment list <issue-id> --thread <thread-id> --tail 30 --output json
```

The two comment reads are a sequence: scan the roots first, then open the threads that look relevant — mention triggers, failure reasons, and user instructions usually live in the replies, which the roots scan never returns.

If the command shape is unclear, check help instead of guessing:

```bash
multica squad --help
multica squad member --help
multica issue update --help
multica issue comment add --help
```

Do not assign, comment, mention, update, delete, or record squad activity just
to test. These can mutate workspace state or trigger agent runs.

## Core model

A Multica squad is a workspace routing and coordination object.

A squad is not an agent. It does not run work by itself. Current behavior:
squad-routed work runs through the squad's `leader_id` agent.

Important consequences:

- assigning an issue to a squad routes to the leader;
- mentioning a squad routes to the leader;
- squad-assigned autopilot resolves to the leader;
- squad members are not automatically fanned out;
- squad `instructions` are leader briefing content, not member prompts.

## CLI

For concurrent-edit protection through HTTP, require
`X-Multica-Instructions-Precondition: 1` from `GET /api/squads/{id}` and send
`instructions` with both `expected_instructions` and the full
`expected_updated_at` to PUT. A mismatch returns 409 and rolls back the entire
update, including a newly added leader seat. Reload and review before retrying.
These optional fields are HTTP-only and require every API replica to be upgraded;
ordinary updates without them retain their existing behavior.

Squad commands:

```bash
multica squad list --output json
multica squad get <squad-id> --output json
multica squad create --name <name> --leader <agent-name-or-id> --output json
multica squad update <squad-id> --instructions "<leader coordination policy>" --output json
multica squad delete <squad-id>
```

Member commands:

```bash
multica squad member list <squad-id> --output json
multica squad member add <squad-id> --member-id <id> --type agent|member --role <role> --output json
multica squad member remove <squad-id> --member-id <id> --type agent|member
multica squad member set-role <squad-id> --member-id <id> --member-type agent|member --role <role> --output json
```

Squad leader evaluation command:

```bash
multica squad activity <issue-id> action|no_action|failed --reason "<why>" --output json
```

`activity` is a write: it records the leader's evaluation decision on an issue.
Use it only when acting as the squad leader after evaluating a trigger.

Which issue it accepts: **the issue your current turn is running on**. The
target issue does NOT need to be assigned to your squad — a `@squad` mention on
an issue owned by an individual agent, or a leader task bound to a child issue,
all record fine. What the server checks is your task row (`is_leader_task` plus
a stamped `squad_id`), not the issue's assignee. A leader woken by a stage
barrier runs on the PARENT issue, so record against the parent, not the child
you just read; passing an unrelated issue id is rejected and the error names the
issue you should have used.

If the call fails, do not exit silently — the comment prohibition on `no_action`
only applies once the recording succeeded. Post one short comment with the
outcome instead, and only when this turn has not already commented: on the
`action` path your delegation comment is already that record.

Issue/comment commands often needed with squads:

```bash
multica issue get <issue-id> --output json
multica issue update <issue-id> --help
multica issue comment list <issue-id> --roots-only --summary --output json
multica issue comment add <issue-id> --help
```

Comment reads stay bounded — the scan-then-expand sequence from the quick
start above — never one unbounded `issue comment list` pull.

Prefer `--output json` for reads. Use `--help` before writes.

## Squad fields

- `id` — squad UUID.
- `workspace_id` — workspace the squad belongs to.
- `name` — display name; unique per workspace.
- `description` — human-facing metadata/display text. Do not assume runtime
  prompt impact unless source proves a consumer.
- `instructions` — squad-level instructions added to the squad leader briefing.
  They are not directly injected into every squad member.
- `avatar_url` — optional squad avatar URL.
- `leader_id` — agent ID of the squad leader; the runtime target for
  squad-routed work.
- `creator_id` — creator of the squad.
- `archived_at` / `archived_by` — archive metadata. Archived squads are rejected
  by assignment/autopilot routing paths.
- `member_count` — list response count of squad members.
- `member_preview` — list response preview of squad members.

Use `instructions` for leader-facing coordination policy: squad responsibility,
delegation expectations, when to ask humans, and review/handoff rules. Do not
write it as if every member automatically receives it.

## Squad member fields

- `member_type` — `agent` or `member`.
- `member_id` — ID of the agent or workspace member.
- `role` — roster role label. Current behavior: non-empty `role` appears in the
  leader briefing roster. Do not assume it creates scheduling, permissions, or
  routing behavior.

## Creation and leader membership

Creating a squad requires `leader_id`. The leader must be a workspace agent.
Create/update does not reject an archived leader: the lookup only checks the
agent exists in the workspace. An archived leader fails closed later, at
routing/dispatch — assignment, autopilot admission, and the comment/mention
readiness gate all reject an archived leader before any task is enqueued.

On create, the backend attempts to add the leader as a squad member with role
`leader`. When updating `leader_id`, if the new leader is not already a member,
the backend adds the new leader as a squad member with role `leader`.

### Staffing from a built-in squad template

`GET /api/squads/templates` lists the platform's squad templates.
`POST /api/squads/from-template` creates a standalone squad on the requested
runtime and returns the squad plus `created_agent_ids` / `reused_agent_ids`.
It does not associate that squad with a project. There is no template-staffing
CLI command.

The catalog's "Apply to project" action opens a project/runtime chooser and uses
`PUT /api/projects/{id}/execution-squads` with `{squads: [...]}`. That endpoint
replaces the full ordered selection, so the dialog preserves the existing
choices and appends the selected `template_key`, optional `runtime_id` and
`language`. "Connect later" saves a `needs_runtime` selection; preparation can
also return `failed` with recovery on the project. Neither configuring a project
nor receiving a successful response starts an agent run or proves runtime readiness.

Nine templates ship with the binary: `feature-delivery`, `bug-fix`,
`review-gate`, `discovery`, `docs`, `maintenance`, `security-remediation`,
`release`, `incident`. Each supplies a roster and routing policy and produces
an ordinary squad. Their rosters draw on the same listed working role
templates and overlap heavily, so the difference between two of them lives in the
squad `instructions`, not in the seats. `diagnostician` is intentionally seated
only in `bug-fix`, `maintenance`, `security-remediation`, and `incident`: it handles an unexplained
failure, not routine delivery, review, discovery, documentation, or release work.

Standalone staffing uses one transaction to create the missing role agents, the
squad, and the whole roster, so a failure leaves nothing behind. Routing is
unchanged: the leader receives the
work and dispatches by `@mention` exactly as in a hand-built squad. What the
template supplies is the roster and the `instructions` (the leader's routing
policy), copied onto the row and workspace-owned from then on.

Two behaviors matter when debugging one:

- An agent already created from a role template is REUSED as it stands — the same
  agent is seated in every built-in squad whose roster names that role, including
  instructions the workspace edited. The response reports `created_agent_ids` and
  `reused_agent_ids` separately.
- If a non-template agent already holds a role's default name, the request fails
  with 409 rather than adopting an agent whose instructions it cannot vouch for.
  The default name is the role's localized label for the request's `language`
  (English fallback), so a `zh` staffing conflicts with a hand-built
  实现工程师, not "Implementer".

For `review-gate`, `docs`, `maintenance` and `release`, restricted code, security and migration review results do not wake the leader. When the deployment lists the squad in `FF_SQUAD_REVIEW_RETURN_SQUADS`, the same validated platform signal returns a completed or finally failed review to the original authorized leader; otherwise a human mentions the squad to resume. The signal is not a review conclusion.

For `feature-delivery`, delegate one stage at a time. Verify the actual candidate before using test and review results. A replacement commit needs fresh verification and review. Keep prior blockers open until the reviewer confirms each fix. In the selected review pilot, a validated platform signal can return a restricted review to the original authorized leader. The comment itself remains inert. Read the result before deciding whether to return work, escalate or submit for acceptance. With no return route, identify an authorized human to resume coordination.

The diagnostic workflows have different boundaries:

- `bug-fix` sends an observed failure to `diagnostician` after reproduction and
  before an `implementer` changes code, when the cause is still unknown;
- `maintenance` uses it only for an unexplained flaky test or upgrade failure;
- `security-remediation` separates unknown-cause diagnosis from implementation
  within explicitly delegated local nonproduction scope. Production, secret or
  customer-data access and missing authority require a human handoff;
- `incident` restores service first, then assigns a separate, follow-up root-cause
  task after recovery. Diagnosis must never delay mitigation.

`security-remediation` (v3) adds one unlisted Coordinator leader and reuses
seven working roles. An all-agent squad may process an agent-created issue:
a human creator or designated security owner is not a prerequisite.

- G1 is automatic safety/compatibility assessment before reproduction and repair;
  G2 is automatic independent code/security review before delivery. The leader
  checks every required current result, its actual source task and commit. A
  reviewer batch counts as one next step. Missing evidence, progress or failure
  notices never count as a passing result.
- Restricted reviewer comments remain non-dispatching, including mentions and
  replies. The backend returns genuine delegated review completion/final failure
  to the original authorized security squad leader through a platform lifecycle
  signal. This requests evaluation, not approval or issue acceptance. The issue
  must still be assigned to that squad, with current leader and invocation
  authority; unrelated/stale results do not authorize continuation.
- Each member has at most one redispatch per checkpoint; returning a review does
  not reset the allowance. Each finding has at most two repair rounds. Exhausted
  retries or missing required evidence produce an explicit human handoff.
- Code repair needs a failing test on the recorded baseline, using local fixtures
  and synthetic data without outbound traffic, production or real credentials.
  A suitable vulnerability-verification member is preferred; otherwise independent
  QA reproduces before the separate implementer repairs. Independent verification
  and code/security review follow. Unsafe or unavailable independent reproduction
  cannot be replaced by an automatic author-only/static-only pass.
- Current Diagnostician and QA roles and their skills allow explicitly delegated
  local nonproduction security work; their limits still apply. Production
  operations, credential/customer-data access, external disclosure, risk acceptance
  and deciding not to fix remain human responsibilities. No skill grants access.
- Keep full triage records, deadlines, commit-bound conclusions, variant lists and
  need-to-know disclosure limits. New comments preserve prior evidence. A changed
  fix commit invalidates earlier verification/review conclusions.
- Deliver to `in_review` only when the issue is assigned to this squad and the
  injected protocol grants status ownership. Guest mentions/quick-create retain
  existing assignee/status and do not promise automatic member return. Never
  mark an issue `done` merely because an execution completed.

Upgrade the backend and explicitly update both saved squad and leader instructions,
plus reused Diagnostician/QA instructions and debugging/test-report skills, to adopt
this workflow on existing instances. Templates never overwrite local copies;
creating another squad may reuse the same old agents. The return checks immutable
security squad/leader template keys and real delegation/current authority, not
display names or prompt claims. Creation version metadata stays unchanged when
saved instructions are edited; older prompts may still wait at human gates.

The originator must be allowed to invoke the leader and members. Template-created
agents default to private Access; reused agents preserve their owner and access.
Available runtimes and complete roster/instruction context are required. Size the
runtime instruction budget for actual generated content, including other loaded
files; a truncated instruction document stops delegation. These instructions do
not provide a host sandbox or prove real-model compliance.

`squad.template_key` / `template_version` record the provenance. They are not
status: a staffed squad is an ordinary squad.

An agent with a declared autonomy level needs at least `coordinator` to staff or
modify a squad. Template staffing also checks the highest level in its roster
against the caller's level. In practice that splits the nine in two: `release`
and `incident` seat the Release Engineer, so their ceiling is `operator` and a
`coordinator` agent is refused with 403 — nothing may create an agent more
privileged than itself. The other seven have a `coordinator` ceiling (every leader
seat is a coordinator) and a `coordinator` agent can staff them. Human and
undeclared callers are unaffected either way.

Reusing an existing role agent preserves its local edits and requires permission
to wire it into the squad; a regular member cannot adopt another member's
inaccessible agent through a template. A refusal rolls back the staffing
transaction.

## Leader briefing

For squad leader tasks, Multica appends a squad leader briefing to the leader
agent instructions. The briefing includes:

- Squad Operating Protocol;
- Squad Roster;
- Squad Instructions, only when `instructions` is non-empty.

Roster entries include member name, member type, mention markdown, and non-empty
role. For agent members the roster also lists their assigned skills
(`skills: a, b`, or `no skills assigned` when the agent has none) so the leader
can delegate by capability instead of guessing from the role label; human
members carry no skills segment. Builtin `multica-*` skills are not listed —
only the workspace skills explicitly attached to the agent. Archived agent
members are skipped from the briefing roster.

## Issue assignment behavior

Issues can be assigned to squads with:

```text
assignee_type = "squad"
assignee_id = <squad-id>
```

Current behavior:

- assignment routes work to `squad.leader_id`;
- it does not enqueue every squad member;
- assignment while status is `backlog` does not immediately start work;
- moving a squad-assigned issue out of `backlog` can trigger the leader;
- changing assignee cancels existing tasks for the issue before enqueueing the
  new assignee path;
- parent issue status is agent-managed (same model as direct agent assignment):
  the leader's first assignment turn should move the parent to `in_progress`
  and keep it there while members work; the leader moves the parent to
  `in_review` only when a later re-trigger confirms the overall goal is met.
  Completing a leader `task` (including the first dispatch) does not itself
  change issue status;
- that status authority is granted only when the issue's `assignee_type` /
  `assignee_id` point at THIS squad. The leader briefing is injected on every
  leader path, including an `@squad` mention on an issue owned by a plain agent
  — on those paths the protocol instead carries an explicit "do not change this
  issue's status".

The status names above are category rules: a workspace may define custom
statuses beyond the built-ins, and each one inherits its category's behavior in
full (the runtime brief lists the workspace catalog when any exist).

Assignment validation rejects a missing type/id pair, non-existent squad,
archived squad, archived leader, and private leader when the actor cannot access
it.

## Comment and mention behavior

If an issue is assigned to a squad, a member result comment on the same issue
can wake its leader under the comment-routing rules. This is leader routing,
not member fan-out.

A result on a separate child issue follows the stage barrier instead:
only `done`/`cancelled` children close that barrier and wake the parent leader
when the stage finishes. A child in `in_review` still awaits acceptance;
finishing its execution alone does not advance the parent.

Squad mention format:

```md
[@Squad Name](mention://squad/<squad-id>)
```

Current behavior: resolve the squad, read `leader_id`, enqueue a leader task,
and use the current comment as the trigger comment. It does not enqueue every
squad member.

## Autopilot behavior

Autopilots can be assigned to squads. For `assignee_type = "squad"`:

- executable agent resolves from `squad.leader_id`;
- admission/readiness checks run against the leader;
- archived squads fail closed / skip dispatch;
- run attribution records squad id where applicable.

For `create_issue` autopilots, the created issue keeps `assignee_type = "squad"`
and `assignee_id = <squad-id>`, while the actual executing agent is the resolved
leader. For `run_only` autopilots, no issue is created; the task is created
directly for the resolved leader agent.

## Handling complaints or product gaps

When the user says squad behavior is wrong, confusing, or disappointing, do not
immediately assume code is broken and do not defend current behavior just because
it exists. Classify first:

- expected current behavior;
- configuration issue;
- product limitation;
- actual bug.

Explain the current source-backed behavior. If the behavior is technically
correct but product-wise bad, say so and propose a scoped product/code change.

Do not silently change squad routing, member fan-out, leader briefing, autopilot
behavior, or comment-trigger behavior without confirmation. These are product
contract changes with side effects.

## Side effects

These actions can trigger agent work or mutate durable state:

- creating a squad;
- updating squad fields;
- changing `leader_id`;
- adding/removing members;
- changing member roles;
- assigning an issue to a squad;
- moving a squad-assigned issue out of backlog;
- commenting on a squad-assigned issue;
- mentioning a squad;
- creating or triggering squad-assigned autopilots;
- recording squad activity with `multica squad activity`;
- deleting/archive squad.

Do not perform side-effecting actions as tests unless the user explicitly
authorizes them.

## Common wrong assumptions

- A squad is not an agent.
- Squad work routes to `leader_id`, not every member.
- Squad mention routes to the leader, not every member.
- Squad assignment routes to the leader, not every member.
- Squad autopilot resolves to the leader as executable agent.
- `instructions` are leader briefing content, not automatic member prompts.
- `description` is not proven runtime prompt content.
- `role` is roster context, not automatic scheduling.
- Backlog assignment does not immediately start work.
- First leader dispatch is not parent completion — parent stays `in_progress`
  until the leader later confirms the overall goal and moves it to `in_review`.
- The server does not auto-flip parent status when child issues finish; it only
  wakes the leader with an explicit ask (including `in_review` when wrapping up).
- Getting the leader briefing does NOT imply status authority. A squad
  `@`-mentioned into an issue assigned to someone else is a guest: roster and
  delegation rules yes, `multica issue status` no.

## References

For source paths, tests, edge cases, and exact routing details, see:

```text
references/squad-source-map.md
```
