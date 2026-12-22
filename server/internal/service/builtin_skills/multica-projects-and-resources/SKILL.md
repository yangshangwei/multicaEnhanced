---
name: multica-projects-and-resources
description: "Use when creating, inspecting, updating, or debugging Multica projects, their execution squad defaults, and resources (github_repo, local_directory)."
user-invocable: false
allowed-tools: Bash(multica *)
---

# Multica Projects and Resources

## Quick start

Projects are durable context containers. Resources attached to a project can affect future agent tasks.

```bash
multica project list --output json
multica project get <project-id> --output json
multica project resource list <project-id> --output json
```

Project resources are mutated through project resource commands/endpoints. Issue
comments do not create durable project resources.

## Core model

A project groups work and carries durable resources. A resource is not just display metadata; it is context later injected into task briefs and `.multica/project/resources.json`.

A project's `description` is also durable context: when an issue (or a quick-create task) is bound to a project, the project description is injected into the agent's brief under `## Project Context` and written to `.multica/project/resources.json` as `project_description`. Use it for project-wide rules/context that should apply to every task in the project.

Common resource types:

- `github_repo` — durable GitHub repo context, with `resource_ref.url`, optional checkout `ref`, and optional prompt-only `default_branch_hint`;
- `local_directory` — daemon-local path context, with `resource_ref.local_path`, `daemon_id`, optional label, and
  optional `execution_mode` (`in_place`, the default, or `worktree`).

## Project execution squad

Project API responses include an ordered `execution_squads` list of choices for future tasks. The legacy
`execution_squad` field exposes the first choice, or `state=none` for an empty list. Older servers may only
return the singular field. Each choice has state `needs_runtime`, `configured`, or `failed`; configured
means setup succeeded. Check the current squad, agents, and actual runtimes before promising work can start.
Multiple selected squads are candidates, not broadcast recipients: each task is assigned to one squad.

`POST /api/projects` accepts optional `execution_squads: [...]` or the legacy `execution_squad` object,
never both. `PUT /api/projects/{id}/execution-squads` accepts `{squads: [...]}` and replaces the complete
ordered list; an empty array clears it. Each item selects `template_key` or `squad_id`, never both. A
template may also carry `runtime_id` and `language` (`en`, `zh`; legacy `ja`/`ko` use English); without a runtime it saves
`needs_runtime`. Empty items and duplicate choices are invalid. A template and a workspace instance that
resolve to the same squad appear once, keeping the first choice. The legacy singular PUT replaces the
whole list with one choice, or clears it with `{}`. These are API fields, not new project CLI flags.

Project configuration reuses an invocable, unarchived matching squad and preserves customized role agents and
skills. It never rebinds a reused agent to the requested runtime. Every actual execution machine needs its own
matching `local_directory` when the project uses local directories. Private-runtime and agent-invocation
permissions still apply; agent callers also need Coordinator autonomy and may not create roles above their own level.

If squad preparation fails after project creation, the project remains saved: POST returns 201 with
`state=failed` for the affected choice while other choices may succeed; PUT also returns 200 with per-choice
states. Retry with the complete retained list after resolving the problem so other selections stay in place. Do not repeat the project POST. Safe `error_code` values are
`agent_name_conflict`, `agent_access_denied`, `agent_unavailable`, `runtime_unavailable`, `runtime_mismatch`,
`squad_unavailable`, and `preparation_failed`.

Changing or clearing this default leaves shared squads, agents, and skills intact and does not change existing
issue assignments. Reads never prepare a replacement for an archived or deleted squad; recovery is an explicit
configuration request. Preparing a default does not enqueue a task.

## CLI

```bash
multica project list --output json
multica project get <project-id> --output json
multica project create --title "<title>" --repo <github-url> --output json
multica project create --title "<title>" --start-date 2026-03-01 --due-date 2026-03-31 --output json
multica project update <project-id> --title "<title>" --output json
multica project update <project-id> --due-date 2026-04-15 --output json
multica project update <project-id> --start-date "" --output json   # clear the start date
multica project status <project-id> in_progress --output json
multica project resource list <project-id> --output json
multica project resource add <project-id> --type github_repo --url <github-url> --output json
multica project resource add <project-id> --type github_repo --url <github-url> --ref <branch-or-sha> --output json
multica project resource add <project-id> --type local_directory --local-path <abs-path> --daemon-id <daemon-id> --output json
multica project resource add <project-id> --type local_directory --local-path <abs-path> --daemon-id <daemon-id> --execution-mode worktree --output json
multica project resource update <project-id> <resource-id> --execution-mode in_place --output json
multica project resource update <project-id> <resource-id> --url <new-github-url> --output json
multica project resource update <project-id> <resource-id> --ref <branch-or-sha> --output json
multica project resource remove <project-id> <resource-id> --output json
```

`--execution-mode` decides how tasks share a `local_directory`. `in_place` (default) runs the agent in the user's
directory, one task at a time; a second task waits in `waiting_local_directory`. `worktree` gives each task its own
git worktree of that repo, so tasks run concurrently and each delivers its work as a branch in the user's repo
instead of editing the working copy. Every task of one conversation shares that branch — `agent/<agent>/<issue>` for
an issue, `agent/<agent>/chat-<session>` for a chat — and each turn's worktree starts from the previous turn's work
rather than from `HEAD`; a task with no conversation behind it gets `agent/<agent>/<task>`. Continuation is decided by
an ownership record (`refs/multica/local-state/<branch>`, which holds the owning conversation, the snapshot of the
user's directory the branch already carries, and the branch tip it was recorded at), never by the branch name. A
same-named branch the user created — or one that no longer contains the recorded commit, i.e. deleted and recreated or
force-moved — is left alone and the task falls back to `agent/<agent>/<issue>-<id>`. A turn replays only what the user changed since that snapshot; when those
edits conflict with the branch's own work the worktree is handed to the agent mid-merge and the run delivers nothing
until the agent resolves it. `worktree` requires the path to be a git repository with at
least one commit; tasks fail with an explicit error otherwise. The gate is the `local-worktree-v1` capability the
daemon advertises — not its version string — and it is checked twice: at save time, and again against the daemon that
claims each task, so a machine whose runtime cannot do worktrees gets its tasks cancelled rather than run in place.
Saving `worktree` is also refused (HTTP 422, code `daemon_version_unsupported`) while the daemon on that machine does
not advertise the capability — the fix is updating the Multica app there, then retrying. Pass an empty value to clear
it back to the default.

For `github_repo`, non-JSON `--ref` sets `resource_ref.ref`, the default checkout branch/tag/SHA for future tasks in that project. JSON `--ref '<json>'` remains the escape hatch for full payloads or resource types not covered by shortcuts.

`--start-date` / `--due-date` are optional calendar days (`YYYY-MM-DD`, like issue dates). On `project update`, pass an empty string (`--start-date ""`) to clear a date; an unset flag leaves it untouched.

## Project goals, health and manual updates (P1)

The project description remains the only editable goal/scope document. A goal
template appends selected sections after preview; it does not create separate
goal fields or replace existing text. Description updates now require the
revision the editor actually reviewed:

```bash
multica project get <project-id> --output json
multica project update <project-id> --description "<reviewed-text>" --expected-description-revision <description_revision> --output json
multica project update <project-id> --status paused --expected-revision <revision> --output json
```

Both revision flags accept positive JavaScript-safe integers. Do not read a new
revision solely to force an old draft through: compare and reconcile changes
first. An empty description plus its expected revision clears the description.
A version flag alone is not a property edit. Old unversioned description writes
receive HTTP 428 with an actionable CLI message; conflicts return 409 and are
not automatically retried. Other existing property commands remain available.

Project statistics count actual project associations with admission status
`not_required` or `accepted`, regardless of whether triage is enabled. Pending,
rejected, duplicate and candidate-project links do not count. The existing
`done_count` still means done plus cancelled; `completed_issue_count` and
`cancelled_issue_count` separate delivery from cancellation. Unknown categories
or failed reads cannot be treated as zero or a healthy project. Empty formal
scope has no percentage. Parents and children are separate issues.

`GET /api/workspaces/{workspace-id}/project-capabilities` identifies P1 support;
`/api/projects/capabilities` is not a valid compatibility probe on old servers.
Project overview and risk pages use a server-calculated snapshot, the explicit
workspace planning timezone (`Asia/Shanghai` when unconfigured), and the full formal set.
The workspace General settings contain the planning timezone editor.
Clearing the setting restores this default; explicitly configured timezones,
existing iteration timezones and published snapshots are preserved.
An offline valid agent remains assigned; execution availability is separate.
Project status, scope closure, manual health judgment and goal acceptance do
not automatically change one another or start/stop execution.

Manual project progress, risk notes and acceptance records are published by
human members through the app. There are no P1 progress CLI subcommands. Agent
actors must not impersonate a human publisher. Published acceptance retains its
reviewed description version; a later goal edit requires a new acceptance.
Corrections require a reason and retain previous revisions. Publish retries
reuse the original request identity; they are not a reason to create another
record. Member mentions only notify current authorized workspace members;
agent mentions remain references and never run an agent.

Project-progress notifications respect each member's saved Inbox snooze. The
progress record and stable notification identity remain available while the
personal reminder is postponed; notification snooze does not pause the project
or change its progress, acceptance or execution decisions.

Evidence is re-authorized when read. Internal execution references use a
project-update-scoped read endpoint and the existing transcript viewer, not an
invented `/tasks/<id>` page or a broader unrelated task endpoint. A source-only
permission failure is distinct from workspace revocation.

Deleting a project preserves issues and running executions, removes project
resources/updates/view preferences, and pauses related automations with
`pause_reason=project_deleted` while disabling their triggers. It never deletes
shared agents, squads or physical working directories. UI rollout can be
withdrawn with `FF_PROJECTS_P1=false`; new progress writes stop, existing records
and safe replay remain readable, and description CAS stays enforced. This is
not permission to run destructive database down migrations against retained
P1 history.

## Referring to a project in a comment

A project has no `MUL-123`-style identifier, so writing its title as prose
produces dead text — there is nothing for the reader's client to autolink. Use
the mention-link form instead, with the project UUID from
`multica project list --output json`:

    [Roadmap](mention://project/<project-id>)

Every client makes it navigable, with different presentation: web and desktop
render a chip carrying the project's icon and current title, while mobile
renders an ordinary link that opens the project on tap. Unlike `@agent` /
`@squad`, it is a pure link: `util.MentionRe` does not even include `project`,
so it enqueues nothing and notifies nobody — the same no-side-effect contract
as an `issue` mention.

Prefer this form over pasting the project's URL. Web and desktop do unfurl a
bare in-app project URL into that same chip, but mobile does not — there a
pasted URL is handed to the system browser and takes the reader out of the app.

## When to add a resource

Add/update a project resource when the user asks for durable project context: "把这个 GitHub repo 绑到项目上", "以后都用这个 repo", "agent 总是拿不到这个项目的仓库", or "这个项目要在我的本地目录里跑".

Project resources are durable and affect future tasks. `multica repo checkout`
is task-local checkout state.

The project source-code browsing and search endpoints (`/api/projects/{id}/source-code/*`)
are **human-only** (members viewing attached repositories in Web/Desktop) and
deny agent tokens. Agents should read repository files directly from their
checked-out working directory (`multica repo checkout` or the bound `local_directory`).

## Debugging wrong context

1. `multica project get <project-id> --output json`.
2. `multica project resource list <project-id> --output json`.
3. Check `github_repo.resource_ref.url`, optional `ref`, `default_branch_hint`, and `local_directory.resource_ref.daemon_id`.
4. Updating resources is a durable mutation. After an update, listing the
   resource is the verification path.
5. If resources match the expected task context, inspect runtime/repo checkout
   path next.

## Side effects

Project create/update/delete/status and project resource add/update/remove mutate durable workspace state and affect future tasks. Ask before changing `local_directory` unless the user explicitly requested that exact local path.

More source-backed details: `references/projects-and-resources-source-map.md`.

Project `icon` values use `icon:<lucide-name>` from the supported Lucide catalog. New projects default to `icon:package`; legacy emoji values remain accepted. The CLI exposes the same field through `--icon`.
