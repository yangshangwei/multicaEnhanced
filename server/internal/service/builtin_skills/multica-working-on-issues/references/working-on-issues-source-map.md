# working-on-issues source map

Evidence layer for `SKILL.md`. Every contract the skill states is traced to a
source file and symbol here. Historical PR/status rows retain their original
`feat/builtin-skills` line citations and drift notes; re-confirm an exact line
before using it. Triage references use symbols so integration edits do not turn
line movement into a misleading contract.

## Delivery verification target

- `server/internal/handler/feature_delivery_refresh.go` retries a refused transition once after releasing transaction locks. `server/internal/integrations/ghsnapshot/delivery.go` joins the PR refresh queue. `feature_delivery_admission.go` and `feature_delivery_evidence.go` in `server/internal/service` recheck authority and the exact issue, candidate, PR and required jobs. Read the returned `recovery` for `feature_delivery_checks_*` refusals. Wait for pending checks, rerun failed or missing jobs, retry after GitHub recovers, wait out the `Retry-After` header of a `429 feature_delivery_checks_rate_limited`, and reverify a changed candidate. A retry never grants acceptance.

- `server/internal/daemon/prompt.go` (`BuildPrompt`) renders the bound target. `server/internal/daemon/execenv/verification_worktree.go` prepares and verifies the pinned checkout. The candidate on a completed implementation comes from `local_worktree.go` (`verifyDeliveryPoint`) and `server/pkg/protocol/local_worktree_candidate.go`. On a task-scoped branch only a claim with `delivery_candidate_required` (a gated implementer) must deliver onto its own branch and report a candidate; other worktree tasks there report none.
- `server/internal/service/builtin_skills_test.go` (`TestWorkingOnIssuesSkillDeliveryExamples`) checks the QA and review/gate result examples. `server/internal/service/feature_delivery_report.go` (`parseFeatureReport`) validates the final block for `qa-engineer`, `code-reviewer`, `security-reviewer`, `migration-reviewer`, `experience-validation-engineer`, and `agent-evaluator`; `feature_delivery_evidence.go` (`CheckFeatureDeliveryEvidence`) verifies supporting facts, and `foldDeliveryRuns` never closes a must-fix ID on a commit any review raised it on. `server/internal/handler/comment.go` (`CreateComment`, `deliveryReportAuthorized`) refuses an agent-attributed comment containing `multica-delivery` unless it carries that agent's task token, with `403 delivery_report_task_token_required`. A comment or lifecycle signal alone cannot prove authorization or acceptance.
- **Structured lifecycle handoffs (`references/lifecycle-handoffs.md`)**: `server/cmd/multica/cmd_issue_lifecycle_handoff.go` (`multica issue lifecycle-handoff`) posts JSON payloads to `server/cmd/server/router.go` (`POST /api/issues/{id}/lifecycle-handoffs`) → `server/internal/handler/lifecycle_handoff.go` (`CreateLifecycleHandoff`, enforcing `AutonomyContributor`) → `server/internal/service/lifecycle_handoff.go` (`ValidateRCARoute`, `ValidateRCAArtifact`, `ValidateIncidentLearning`, `EvaluateRolloutEvidence`, `ValidateAgentEvaluation`, `ValidateGovernanceEvidence`) and `server/internal/handler/lifecycle_handoff_transaction.go` (atomic metadata, audit comment, and deduplicated follow-up issue creation).
- **Supporting references**: `references/triage-admission.md` and `references/iterations.md` hold the full triage and iteration contracts trimmed from `SKILL.md` to stay under the L2 line budget.
- `server/internal/service/delivery_completion.go` (`PrepareDeliveryMutationInTx`) and `delivery_completion_authorization.go` own completion and human authorization. `server/internal/service/feature_delivery_admission.go` (`checkFeatureDeliveryAdmission`) adds project-scoped verification for ordinary issues. Its gate is independent of the optional reviewer return.

## Triage admission and human decisions

Personal Inbox pinning: `server/internal/handler/inbox_pin.go` (`SetInboxPin`)
resolves the owned notification group and publishes a private postcommit hint;
`server/internal/inboxstate/pin.go` (`SetPin`) applies independent-version CAS
without modifying snooze/read state. `server/pkg/db/queries/inbox.sql` projects
the retained group state across active, archived and snoozed lists;
`server/migrations/909_inbox_pinning.up.sql` adds the personal pin fields.

Personal development associations: `server/internal/service/collaboration_work_issue.go`
and `server/internal/handler/collaboration_work_issue.go` own human-only atomic
creation, current authority and no-dispatch recovery; `packages/core/collaboration/personal-work*.ts`
and `packages/views/collaboration/personal-work-*.tsx` own private queries and reviewed
draft transfer. The ordinary issue receives no collaboration execution authority.

| Handoff and knowledge behavior | Source |
| --- | --- |
| Optional handoff template, saved-version transfer preview and independent document/transfer writes | `packages/views/collaboration/memory-panel.tsx`; `workflow.tsx` |
| Independently negotiated personal inputs, target project/source validation, original v1 digest and common request fence | `server/internal/service/collaboration_work_issue.go`; `server/internal/service/collaboration_work_inputs.go`; `server/internal/handler/collaboration_work_issue.go`; `server/migrations/907_collaboration_work_inputs.up.sql` |
| Strict extended input recovery and explicit material copying | `packages/core/collaboration/personal-work-schema.ts`; `personal-work.ts`; `packages/views/collaboration/personal-work-issue.tsx` |
| Exact ordinary execution history under current human source authority, without model receipt/adoption claims | `server/internal/service/task_knowledge_view.go`; `server/internal/handler/task_knowledge_view.go`; `packages/core/issues/task-knowledge-schema.ts`; `packages/views/issues/components/task-knowledge-panel.tsx` |

Collaboration overrides for protected objects:

| Delivery/policy behavior | Source |
| --- | --- |
| Immutable result/basis/evidence, exact ordinary initiator acceptance, reasoned revision, explicit legacy replacement and retained history | `server/internal/service/collaboration_delivery.go`; `collaboration_handoff.go`; `collaboration_lifecycle.go`; `server/pkg/db/queries/collaboration_delivery.sql`; `server/internal/handler/collaboration_workflow.go` |
| Scoped disabled-creator administrative completion remains distinct from a recorded initiator decision | `server/internal/service/admin_collaboration.go`; `packages/views/collaboration/delivery-panel.tsx` |
| Human delivery is independent of retired AI capability/queue; historical manual values only exclude knowledge automation | `server/internal/collaboration/access.go`; `server/internal/service/collaboration_workflow.go`; `collaboration_lifecycle.go`; `collaboration_knowledge_automation_jobs.go` |
| Separate scoped result forms retire only after exact content-free confirmation; known refusals and missing history routes preserve authorized intent | `packages/core/collaboration/delivery-draft.ts`; `operation.ts`; `delivery-schema.ts`; `packages/core/api/client.ts` |
| One-action human comments without AI preflight, current participant context and visible nested auxiliary recovery | `packages/views/collaboration/comment-composer.tsx`; `participants.tsx`; `attachment-panel.tsx`; `knowledge-panel.tsx`; `workflow.tsx` |

| Source/editing behavior | Source |
| --- | --- |
| Complete ordinary-child references and source-only open authority; ordinary writes publish issue-scoped postcommit hints without collaboration mutation | `server/internal/handler/collaboration.go`; `server/pkg/db/queries/collaboration_source.sql`; `server/internal/service/collaboration_children.go`; `server/internal/handler/collaboration_children_test.go` |
| Source-owned paged records preserve exact run prompts, nullable usage, configured provenance and current issue access after engine cleanup | `server/internal/service/collaboration_records.go`; `server/internal/handler/collaboration_records.go`; `server/pkg/db/queries/collaboration_records.sql`; `server/internal/service/collaboration_records_test.go` |
| Retained runtime records remain separate from sealed termination proof; only original immutable receipts and recording-seal metadata can be confirmed after retirement | `server/pkg/protocol/collaboration_record.go`; `server/internal/daemon/collaborationrun/runner.go`; `server/internal/service/collaboration_runtime_capabilities.go`; `collaboration_checkpoints.go` |
| Original historical group settlement preserves its notification identity and provenance; proof cannot create continuation work or impersonate human acceptance | `server/internal/service/collaboration_result_notifications.go`; `collaboration_groups.go`; `collaboration_ai_retirement_test.go`; `server/cmd/server/collaboration_records_routes_test.go` |
| Server-derived source marker, external filter/counts, safe machine child projection and shared detail controls | `server/internal/handler/collaboration_source.go`; `server/pkg/db/queries/collaboration_source.sql`; `packages/views/collaboration/source-bridge.tsx` |
| Initial fields and source structure/iteration use existing transactions, held membership, versions and explicit reasons | `server/internal/service/collaboration_creation_fields.go`; `collaboration_source_fields.go`; `collaboration_iteration.go`; `packages/views/collaboration/workflow.tsx` |
| Ordinary iteration move preview/apply rejects shared or mixed selections before reference capture; automatic lifecycle operations remain available | `server/internal/service/iteration_lifecycle_preview.go` (`prepareLifecycle`) |
| Discussion changes preserve content versions, replies and original emoji receipts; UTF-8 refusals recover without local key deletion | `server/internal/service/collaboration_discussion.go`; `collaboration_comments_edit.go`; `server/internal/handler/collaboration_comment_limits_test.go`; `packages/core/collaboration/comment-actions.ts`; `discussion.ts` |
| Source ticks carry no private identifiers/content and only invalidate authorized caches; mixed source logs are redacted | `server/internal/service/collaboration_realtime.go`; `packages/core/collaboration/invalidation.ts`; `packages/core/api/issue-source-redaction.test.ts` |

| Behavior | Source |
|---|---|
| Legacy issue mutations and private machine detail access are refused for collaboration; position-only updates use a separate checked path | `server/internal/handler/handler.go` (`loadIssueForUser`, `loadIssueForUserWithCollaborationUpdate`); `server/internal/handler/collaboration_boundary.go` |
| Mixed update/delete batches refuse before mutation/cancellation; legacy comment writes and rerun cannot bypass the collaboration service | `server/internal/handler/issue.go` (`BatchUpdateIssues`, `BatchDeleteIssues`); `server/internal/handler/comment.go`; `server/internal/handler/task_lifecycle.go` (`RerunIssue` using the guarded loader) |
| Ordinary enqueue/claim/retry/start reject collaboration sources and shared trigger/coalesced content; ordinary children and pure parent references retain their own execution contract | `server/internal/service/issue_admission.go` (`checkOrdinaryExecutionSource`, `checkIssueExecution`); `server/internal/service/issue_task_transaction.go` (`EnqueuePreparedIssueTaskInTx`); `server/migrations/650_collaboration_legacy_execution_fence.up.sql` (`lock_issue_execution`); `server/internal/service/legacy_execution_boundary_test.go` |
| Claim finalization revalidates persisted source, runtime and content provenance before minting credentials | `server/internal/service/task.go` (`FinalizeTaskClaim`); `server/internal/service/legacy_execution_boundary_test.go` |
| Shared execution entry points permanently refuse; retained original receipts and termination proof cannot authorize a new launch | `server/internal/service/collaboration_runtime.go`; `collaboration_runtime_capabilities.go`; `server/internal/handler/collaboration_control.go` |
| Human creation is atomic and original-key recoverable, with an immutable human-delivery contract marker | `server/internal/service/collaboration.go`; `server/internal/handler/collaboration.go`; `packages/core/collaboration/creation.ts` |
| Private draft objects and native downloads recheck current human authority | `server/internal/service/collaboration_attachments.go`; `collaboration_attachment_access.go`; `server/internal/handler/collaboration_attachment_capability.go` |
| Old collaboration CLI identity cannot fall back to ordinary human credentials | `server/internal/cli/collaboration.go`; `server/cmd/multica/cmd_collaboration.go` |
| Ordinary task execution and child-to-ordinary-parent notification preserve their existing boundaries | `server/internal/service/issue_admission.go`; `server/internal/handler/collaboration_parent_wakeup_test.go` |
| Boundary regressions and ordinary-task controls | `server/internal/handler/collaboration_boundary_test.go`; `server/internal/handler/issue_batch_test.go` |

| Behavior | Source |
|---|---|
| Only `not_required` and `accepted` are formal; unknown values fail closed; execution checks read persisted state | `server/internal/admission/admission.go` (`Formal`, `Check`); `server/internal/service/issue_admission.go` (`checkIssueExecution`) |
| Explicit intake defaults to pending/backlog; candidates remain separate from formal project/assignee; agent intake retains Contributor authority | `server/internal/handler/triage.go` (`CreateTriageItem`, `createTriageItemInTx`) |
| Human review verifies credential class and resolved actor; settings require owner/admin; workspace membership rechecked under write fences | `server/internal/handler/triage.go` (`triageHumanActor`, `beginTriageWrite`, `UpdateTriageSettings`) |
| Triage defaults to enabled for missing/new settings; saved choices and explicit administrator disable are preserved | `server/internal/handler/triage.go` (`GetTriageSettings`, `UpdateTriageSettings`), `server/migrations/567_workspace_feature_defaults.up.sql` |
| Candidate visibility does not grant invocation; acceptance validates current project/assignee authority | `server/internal/handler/triage_actions.go` (`triageValidateCandidates`, `triageValidateReferences`, `applyTriageAcceptance`) |
| Generic protected writes return `triage_review_required` with issue identity/path; status, assignment, project, parent, stage and position do not grant admission | `server/internal/handler/issue_admission.go` (`writeIssueAdmissionError`, `issueAdmissionMutation`); `server/internal/handler/issue.go` (`UpdateIssue`, `BatchUpdateIssues`) |
| Plain acceptance commits fields/audit without enqueue; explicit acceptance/execution has its own action and original-human retry | `server/internal/handler/triage_actions.go` (`actOnTriageItem`, `retryTriageExecution`) |
| Saved execution context binds assignee, squad leader, runtime and project/resource/content inputs; current permission/context is checked before preparation and again before task insertion | `server/internal/handler/triage_actions.go` (`triageExecutionSnapshot`, `retryTriageExecution`) |
| Task identity and action result commit together; a known task is returned on retry and uncertain commit is reconciled | `server/internal/handler/triage_actions.go` (`retryTriageExecution`); `server/internal/service/issue_task_transaction.go` (`EnqueuePreparedIssueTaskInTx`) |
| Pending-era comments retain no-dispatch eligibility across later admission, including trigger/coalesced recovery | `server/migrations/535_triage_execution_fence.up.sql`; `server/pkg/db/queries/comment.sql`; `server/internal/service/issue_admission.go` (`checkIssueExecution`); `server/internal/handler/comment.go` (`suppress_execution` event field) |
| Lifecycle, direct enqueue/retry, claim and start cannot bypass persisted admission | `server/internal/handler/lifecycle_handoff_transaction.go`; `server/internal/handler/daemon.go`; `server/internal/service/task.go`; `server/internal/service/issue_task_transaction.go`; `server/internal/handler/triage_boundary_test.go`; `server/internal/service/triage_admission_test.go` |
| Notifications deliver independently of review; closing the feature requires no pending rows and preserves history | `server/internal/handler/triage_notifications.go` (`queueTriageNotification`, `deliverTriageNotificationsOnce`); `server/internal/handler/triage.go` (`UpdateTriageSettings`); `server/internal/handler/triage_queries.go` (`GetTriageHistory`) |
| Deleted manual/action results keep consumed request identities; successful CSV row replay returns the original identity | `server/internal/handler/triage.go` (`CreateTriageItem`); `server/internal/handler/triage_actions.go` (`actOnTriageItem`); `server/internal/handler/triage_import.go` (`commitTriageImportRow`); `server/pkg/db/queries/triage.sql` |
| Triage APIs are workspace-scoped; no triage CLI subcommands are registered | `server/cmd/server/router.go` (`/api/triage` route group); `server/cmd/multica/` (command registration) |

These admission checks qualify the normal status and sub-issue side effects
below. In particular, a triage batch's `accept` action cannot use a `todo`
assignee as an implicit execution trigger. The operator contract and rollback
rules are in `docs/triage.zh-CN.md` and `.trellis/spec/server/triage.md`.

## Human conversion of existing issues

| Contract | Source |
| --- | --- |
| Authenticated dispatcher owns initiation/acceptance; original issue/comment author stays unchanged | `server/migrations/896_collaboration_initiator.up.sql`; `server/internal/service/collaboration_conversion_commit.go`; `collaboration_initiator_test.go`; `server/pkg/db/queries/collaboration.sql` |
| Same-Issue ordinary conversion and atomic triage admission preserve identity and exact iteration facts | `server/internal/service/collaboration_conversion_commit.go`; `collaboration_conversion_commit_test.go` |
| Complete snapshot, protected batch import, reserved drafts and generation-bound crash recovery | `server/internal/service/collaboration_conversion_snapshot.go`; `collaboration_conversion_preparation.go`; `collaboration_conversion_import.go`; `collaboration_conversion_recovery.go`; `collaboration_conversion_reservation_test.go` |
| Current classification fences ordinary writes, enqueue, retry and late execution | `server/migrations/906_ordinary_conversion_write_fence.up.sql`; `server/pkg/db/queries/comment.sql`; `attachment.sql`; `server/internal/service/ordinary_conversion_fence_test.go` |
| Human-only wire boundary, cross-kind original receipts and source-independent actor recovery | `server/internal/handler/collaboration_conversion.go`; `server/internal/service/collaboration_conversion_store.go`; `packages/core/collaboration/conversion-schema.ts`; `conversion.ts` |
| Shared ordinary/triage entries, retained recovery overlay and explicit iteration draft application | `packages/views/collaboration/conversion-form.tsx`; `conversion-overlay-host.tsx`; `creation-form.tsx`; `packages/views/triage/triage-page.tsx`; `packages/views/iterations/iteration-page.tsx` |

## Managed knowledge

The skill's short entry delegates these contracts to `collaboration-workflow.md#managed-knowledge`, keeping the full authority and recovery rules in one supporting reference within the L2 loading budget.

| Contract | Source |
| --- | --- |
| Human source Read plus creator/current-handler proposal, including lawful source destinations for nonmembers; target-role confirmation and restricted withdrawal | `server/internal/collaboration/knowledge.go` (`KnowledgeCapabilitiesFor`); `server/internal/service/collaboration_knowledge.go`; `server/internal/service/collaboration_knowledge_authority_test.go` |
| Exact reviewed version/hash/state CAS, retained corrections/derivation, original request namespace and actor-only receipt recovery | `server/pkg/protocol/collaboration_knowledge.go`; `server/pkg/db/queries/collaboration_knowledge.sql`; `server/internal/service/collaboration_knowledge.go` |
| Current exact source availability and body-free unavailable/restricted projections; no base-context writes | `server/internal/service/collaboration_knowledge_sources.go`; `server/internal/service/collaboration_knowledge_view.go`; `server/internal/service/collaboration_knowledge_test.go` |
| Human proposal/review in shared collaboration detail; project/workspace contributions stay outside base editors | `packages/views/collaboration/knowledge-panel.tsx`; `packages/views/collaboration/knowledge-proposal.tsx`; `packages/views/collaboration/knowledge-review.tsx`; `packages/core/collaboration/knowledge-sources.ts` |
| Original frozen request recovery, definitive-unused versus known-receipt cleanup, monotonic private display lease | `packages/core/collaboration/knowledge-actions.ts`; `packages/core/collaboration/knowledge-recovery.ts`; `packages/core/collaboration/knowledge-lease.ts`; `packages/core/collaboration/knowledge-cache.ts` |
| Ordinary knowledge consumption keeps the existing default and explicit-disable configuration | `server/cmd/server/router.go`; `server/internal/handler/handler.go`; `server/internal/handler/collaboration_knowledge_runtime.go`; `server/cmd/server/task_knowledge_config_test.go` |
| Actual originator/runtime owner/input audience authorization; Accountable and installer attribution do not substitute | `server/internal/service/collaboration_knowledge_resolve.go` (`KnowledgeConsumerFacts`, `knowledgeEligible`); `server/internal/service/task_knowledge_prepare.go`; `server/internal/service/collaboration_knowledge_runtime.go` |
| Ordinary per-physical launch authorization and retained native exposure | `server/internal/daemon/knowledge_context.go`; `server/internal/service/task_knowledge.go`; `server/pkg/agent/knowledge_launch.go`; `server/pkg/agent/codex_knowledge.go`; `server/pkg/agent/codex.go` |
| Exact project acceptance creates independent server-model work; default policy, original-request recovery and no-project/manual exclusions | `server/internal/service/collaboration_knowledge_policy.go`; `collaboration_knowledge_automation_jobs.go`; `collaboration_lifecycle.go`; `server/internal/handler/collaboration_knowledge_automation.go` |
| Bounded durable stages, private full input closure, actual usage, atomic rule adoption and complete revalidation with human overrides | `server/internal/service/collaboration_knowledge_automation_worker.go`; `collaboration_knowledge_automation_snapshot.go`; `collaboration_knowledge_automation_settle.go`; `collaboration_knowledge_automation_model.go`; `server/pkg/llm/json_result.go` |
| Strict v1/v2, exact delivery source, immediate epoch pause and immutable proof/session binding | `server/internal/service/collaboration_knowledge_delivery.go`; `collaboration_knowledge_validity.go`; `collaboration_knowledge_public.go`; `server/pkg/protocol/task_knowledge.go` |
| Shared policy/status/current-source audit and original-key recovery | `packages/core/collaboration/knowledge-automation-queries.ts`; `knowledge-automation-actions.ts`; `packages/views/collaboration/knowledge-automation-status.tsx`; `packages/views/projects/components/project-knowledge-policy.tsx` |
| No Agent knowledge CLI or human-API authority; retired shared credentials confer no write rights | `server/internal/handler/collaboration_knowledge.go`; `server/internal/handler/daemon_knowledge.go`; `server/internal/handler/collaboration_knowledge_runtime.go`; `server/internal/cli/collaboration.go`; `server/cmd/multica/cmd_collaboration.go` |

These rows document product usage. They do not authorize automatic promotion of
user knowledge into built-in or workspace skills. Runtime source/process tests
and shared UI evidence remain scoped; they do not certify every Provider/version,
operating system or packaged installation.

## `multica issue pull-requests` — read PR links from Multica

| Behavior | File:line | Drifted from |
|---|---|---|
| CLI command `pull-requests <id>` (alias `prs`) | `server/cmd/multica/cmd_issue.go:105` | `:104` |
| `runIssuePullRequests` handler | `server/cmd/multica/cmd_issue.go:507` | new citation |
| Calls `GET /api/issues/<id>/pull-requests` | `server/cmd/multica/cmd_issue.go:522` | `:522` (unchanged) |
| API route registration | `server/cmd/server/router.go:480` | `:480` (unchanged) |
| Handler `ListPullRequestsForIssue` → `Queries.ListPullRequestsByIssue` | `server/internal/handler/github.go:687,692` | `:466` |
| Row → response mapper `issuePullRequestRowToResponse` | `server/internal/handler/github.go:205` | `:149` |

The CLI resolves the issue ref, GETs the endpoint, and (for `--output json`)
prints the raw `{"pull_requests": [...]}` body. Only `--output` is accepted; the
default `table` shows `NUMBER STATE TITLE URL`.

## `multica issue comment update` — revision-checked edits

| Behavior | File:line |
|---|---|
| Cobra route, positive revision requirement, conflict retry guidance and side-effect help | `server/cmd/multica/cmd_issue.go:282` (`issueCommentUpdateCmd`, `init`) |
| Input sources share existing escape, byte decoding and workdir guards | `server/cmd/multica/cmd_issue.go:45` (`resolveTextFlag`, `ensureFileFlagWithinWorkdir`) |
| PUT sends only content and expected_revision; JSON stdout and success stderr; API errors return without retry | `server/cmd/multica/cmd_issue.go:2112` (`runIssueCommentUpdate`) |
| Explicit-target receipts freeze the admitted task runtime observation and actual squad context; offline admission may wait, unbound/unusable targets refuse, receipt recovery does not recompute observations or guarantee implicit follow-up | `server/internal/handler/comment.go` (`enqueueCommentAgentTriggers`, `commentTriggerOutcomes`); `comment_delegation.go`; `comment_delegation_test.go` |
| Keyed ordinary create and read-only recovery keep unknown explicit and disable automatic POST replay/redirects | `server/cmd/multica/cmd_comment_durable_receipt.go`; `cmd_comment_durable_receipt_test.go`; `server/internal/cli/client.go` (`PostJSONWithIdempotencyKey`); `client_idempotency_test.go` |
| Comment add/update preserve full JSON and successful-write exit semantics; optional attachment-free keyed creates recover original identities via the separate receipt command; unkeyed creates/edits remain immediate-only | `server/cmd/multica/cmd_comment_trigger_outcomes.go` (`warnCommentTriggerOutcomes`); `cmd_comment_trigger_outcomes_test.go`; `server/internal/handler/comment.go` (`CommentResponse.TriggerOutcomes`) |
| Workspace-scoped comment lookup, author/admin permission, optional attachment replacement and strict revision checks | `server/internal/handler/comment.go:3181` (`UpdateComment`) |
| Only the authoring agent's verified task credential may edit or delete an agent delivery report; deleting a comment whose reply subtree holds one is refused under the issue lock (409 `delivery_report_protected` with `recovery`) | `server/internal/handler/comment.go` (`isDeliveryReport`, `writeDeliveryReportProtected`); `server/pkg/db/queries/comment.sql` (`DeleteComment` `protected_descendant`, `HasDeliveryReportInCommentSubtree`); `server/migrations/924_comment_delivery_report_guard.up.sql` (`comment_subtree_has_delivery_report`, VOLATILE so the check after the lock sees replies committed during the wait); `delivery_report_protect_test.go` |
| Conditional content write and cancellation commit together; re-trigger uses the editing action's authority | `server/internal/handler/comment.go:3280` (`sourceTaskID`, `strictContentEdit`, `retriggerEditedComment`) |
| Conflict response is HTTP 409 with expected/actual revision | `server/internal/handler/handler.go:641` (`writeRevisionConflict`) |
| Route, request, file/stdin, output, mandatory revision and 403/409 regression coverage | `server/cmd/multica/cmd_issue_test.go` (`TestIssueCommentUpdateCommandRegistration`, `TestRunIssueCommentUpdate*`) |

## PR response shape

`GitHubPullRequestResponse` struct: `server/internal/handler/github.go:58`. JSON
fields the agent can read off each element of `pull_requests`:

- `provider` (`json:"provider"`, line 63)
- `number` (`json:"number"`, line 67)
- `html_url` (`json:"html_url"`, line 70)
- `title` (`json:"title"`, line 68)
- `state` (`json:"state"`, line 69) — the folded lifecycle enum (see below)
- `merged_at` (`json:"merged_at"`, line 74), `closed_at` (line 75)
- `mergeable_state` (`json:"mergeable_state"`, line 80) — mirrors GitHub; UI only
  surfaces `clean`/`dirty`, other values round-trip as unknown
- `snapshot_available` (`json:"snapshot_available"`, line 100) — for GitHub,
  true only when the App snapshot feature is enabled and the snapshot head
  matches the current PR head (`currentGitHubSnapshotAvailable`, lines 258-265)
- `mergeable` / `merge_state_status` (lines 90, 94) — conflict-only verdict vs
  the complete merge gate; "ready" requires `merge_state_status == "clean"`
- `checks_rollup` (`json:"checks_rollup"`, line 105) and run-level
  `checks_total` / `checks_passed` / `checks_failed` / `checks_running`
  (lines 111-114), plus `failed_check_names` (line 118)
- `checks_conclusion` (`json:"checks_conclusion"`, line 108) — coarse
  `"passed"`/`"failed"`/`"pending"` or `null`; GitHub derives it only from an
  available current-head snapshot (mapper lines 242-254), while self-hosted VCS
  providers use `aggregateChecksConclusion` (line 275)

There is **no** standalone `draft` or `merged` boolean in the response. The
PR lifecycle is encoded in the single `state` string by `derivePRState`
(`server/internal/handler/github.go:1317`):

```
merged   → if PullRequest.Merged
closed   → else if PullRequest.State == "closed"
draft    → else if PullRequest.Draft
open     → otherwise
```

`derivePRState` is called when the webhook upserts the row
(`server/internal/handler/github.go:1115`), so `state` is what the list endpoint
returns. "Is it merged?" = `state == "merged"` (or `merged_at != null`); "is it a
draft?" = `state == "draft"`. Combine with `checks_conclusion` for CI status.

## Two distinct webhook paths: link vs close-intent

Both run inside the `pull_request` webhook handler, gated by the workspace
auto-link flag (`workspaceAutoLinkPRsEnabled`, `github.go:1074`).

### Path 1 — link (title OR body OR branch)

- `extractIdentifiers` regex helper: `server/internal/handler/github.go:1028`
- driving regex `identifierRe` (`\b([a-z][a-z0-9]{1,9})-(\d+)\b`, case-insensitive):
  `server/internal/handler/github.go:490`
- call site: `server/internal/handler/github.go:727` —
  `extractIdentifiers(p.PullRequest.Title, p.PullRequest.Body, p.PullRequest.Head.Ref)`

Every `PREFIX-NUMBER` mention in **title, body, or branch** resolves to an issue
in the workspace and writes a link row (`LinkIssueToPullRequest`, ~`github.go:762`).
This is what `multica issue pull-requests` later reads back.

**Reference-only flag (MUL-3739).** The link row carries a `reference_only`
boolean (`migrations/127_issue_pull_request_reference_only.up.sql`). The handler
computes a `qualifyingIdents` set = identifiers in **title or branch** (any
`extractIdentifiers` match) ∪ **body closing keywords** (`closingIdents`). A
linked identifier NOT in that set was matched only by a bare body mention, so its
row is written with `reference_only = true`. Both `ListPullRequestsByIssue` and
`GetIssuePullRequestCloseAggregate` filter `AND NOT reference_only`, so
reference-only links are hidden from the CLI / UI PR list **and** excluded from
the auto-advance gate (an open body-only mention must not silently block the
issue from reaching `done` while invisible in the list). The row still exists for
edit-time close-intent tracking. `reference_only` follows the same
`preserve_close_intent` terminal gate as `close_intent`.

Drifted from the prior skill's `github.go:727` citation, which pointed at the old
call-site location for the link logic.

### Path 2 — close intent (title OR body only, keyword-adjacent)

- `extractClosingIdentifiers` regex helper: `server/internal/handler/github.go:1051`
- driving regex `closingIdentifierRe`
  (`\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)[:\s]+([a-z][a-z0-9]{1,9})-(\d+)\b`):
  `server/internal/handler/github.go:501`
- call site: `server/internal/handler/github.go:736` —
  `extractClosingIdentifiers(p.PullRequest.Title, p.PullRequest.Body)` (no branch arg)

Only a `PREFIX-NUMBER` immediately after a closing keyword
(`Closes`/`Fixes`/`Resolves`, optional `:` then whitespace) sets the link row's
`close_intent` flag — the gate that auto-advances the issue to `done` on merge.
`Fix MUL-1` closes; `Fix login MUL-1` does not (adjacency). Branch names are
deliberately excluded (function doc, `github.go:1044-1050`): a branch like
`mul-1/fix-login` links but must never declare close intent.

Drifted from the prior skill's `github.go:736` citation.

Net: a bare title prefix (`MUL-2759: ...`) or a branch ref links only (shown in
the PR list); `Closes MUL-2759` links **and** records close intent; a bare body
mention with no title/branch ref and no closing keyword links as `reference_only`
and is hidden from the PR list.

### Merge completion runs after the webhook returns

A signed `pull_request` webhook (GitHub) or PR/MR webhook (Forgejo/Gitea,
GitLab) is stored in `pr_webhook_delivery` and acknowledged with 202 before any
mirror, link or status write (`admitGitHubPullRequest` in `handler/github.go`,
`HandleVCSWebhook` in `handler/vcs_webhook.go`, `admitPRWebhook` in
`handler/pr_webhook_worker.go`). A redelivery of the same provider delivery id,
or of the same body when the provider sent no id, is stored once and processed
once. `PRWebhookWorker` re-verifies each stored event against the current
secret, then runs the link, close-intent and `advanceIssueToDone` work, so the
issue reaches `done` a moment after the merge, not inside the webhook request.

`prAdvanceRetry` keeps a delivery queued when completion was throttled
(`feature_delivery_checks_rate_limited`, never before Retry-After), the check
refresh was unavailable (503), another write held a row that completion locks
(`delivery_completion_busy`: lock timeout, deadlock or serialization failure,
`service.IsDeliveryCompletionBusy`), the artifact authority was busy or failed
(`artifact_authority_busy`, 5xx) or the write hit a transient database error.
A PR upsert or link failure, a missing GitHub installation lookup and an
unavailable or unconfigured VCS integration retry the whole event the same
way. Retries back off from 30 seconds to 30 minutes for 24 hours from receipt.
A denial or conflict (403, 409 such as `feature_delivery_checks_head_changed`,
other 4xx) ends the attempt for that issue. Either way, an issue the merge did
not complete gets one system comment (`notePRAutoCompleteBlocked`) naming the PR
and the reason code (`webhook_retry_window_exhausted:<code>` when the window
ran out), and keeps its current status. The issue counts as settled only once
that comment is written: a comment that could not be written keeps the
delivery queued (`notice_failed:<code>`), for up to one hour past the window,
so the next attempt either completes the issue or writes the comment.
`last_error` lists every distinct reason in the attempt, not only the last
issue's.

Each attempt runs under a 90-second timeout inside a 2-minute lease
(`prWebhookAttemptTimeout`, `prWebhookLease`), so a reclaimed lease never has
two workers on the same delivery. A stored event that no longer verifies (a
rotated secret) is marked `failed` with `webhook_signature_invalid` and writes
nothing to issues, because its body can no longer be trusted. Gitea stores and
re-verifies the same `X-Gitea-*` headers as Forgejo. GitLab's `X-Gitlab-Token`
is a shared secret rather than a signature, so the queue stores only its
SHA-256 digest and re-verifies that against the digest of the current secret
(`prWebhookStoredSecret`). Disconnecting a provider (`DeleteVCSConnection`)
deletes its stored deliveries in the same statement. Redelivering a `failed`
event from the provider (after fixing the cause) re-verifies it and requeues it
with a new 24-hour window (`AdmitPRWebhookDelivery`); redelivering a queued or
`done` event is acknowledged without a second run. Finished rows are deleted
after 7 days.

## Status side effects (enqueue contracts)

These contracts apply to formal issues. Triage intake and ordinary acceptance
use their separate, non-dispatching paths above.

| Behavior | File:line | Drifted from |
|---|---|---|
| Create-time: agent-assigned, non-backlog issue enqueues immediately | `server/internal/handler/issue.go:2263-2264` | new citation |
| `shouldEnqueueAgentTask` returns false for `backlog` (parking lot) | `server/internal/handler/issue.go:2644-2648` | new citation |
| Backlog → non-backlog (not done/cancelled) enqueues on update | `server/internal/handler/issue.go:2537-2540` | `:2523` |
| Same contract in batch update | `server/internal/handler/issue.go:3021-3024` | new citation |
| Child → `done`/`cancelled` notifies + wakes the parent only when its stage barrier closes; `in_review` awaits acceptance and does not close the barrier | `server/internal/handler/issue_child_done.go` (`notifyParentOfChildDone`, `isTerminalChildStatus`, `terminalChildPredicate`) | corrected delivery/acceptance boundary |
| Status change (incl. → `cancelled`) does NOT cancel in-flight tasks; only issue deletion does (MUL-4465) | no-cancel note in `server/internal/handler/issue.go:2652-2658` (`UpdateIssue`) and `:3170-3171` (`BatchUpdateIssues`); deletion still cancels at `:2863` (`DeleteIssue`) / `:3239` (`BatchDeleteIssues`) via `CancelTasksForIssue` (`server/internal/service/task.go:1229`) | new citation |
| `StartTask` / `CompleteTask` do not write issue status (agent CLI owns progress) | `server/internal/service/task.go` (`StartTask` / `CompleteTask` comments) | new citation |
| Runtime brief: status written whenever the work changes it, mid-turn included — starting the issue's own ask → `in_progress` immediately (workflow step 3); delivery → `in_review` awaiting human/integration acceptance, continuing → `in_progress`, stuck → `blocked`; child stage completion separately requires `done`/`cancelled`; a turn producing none of the issue's own deliverable → no write at any point; the activity kind never decides (research/design/planning/review count as work when they are the ask); no assignee gate; squad leader dispatch is not delivery (MUL-6417) | `server/internal/daemon/execenv/runtime_config_sections.go` (`writeWorkflowIssue`); `runtime_config_test.go` (`TestIssueWorkflowSeparatesDeliveryFromStageAcceptance`) | corrected delivery/acceptance boundary |
| Failed task may roll `in_progress` → `todo` when no active task remains | `server/internal/service/task.go` (`HandleFailedTasks`) | new citation |
| Custom statuses inherit their category's behavior in full; enqueue/park contracts resolve the effective category via `issuestatus.Effective` / `Resolve` (MUL-6243) | `server/internal/issuestatus/issuestatus.go` (`Effective`, `Resolve`) | new citation |
| Runtime brief lists the workspace's active custom statuses grouped by category; catalog rides the claim payload (MUL-6460) | `server/internal/daemon/execenv/runtime_config_sections.go` (`writeIssueStatusCommand`); claim injection in `server/internal/handler/daemon.go` (`buildClaimedTaskResponse`, status catalog block) | new citation |
| Literal-key exceptions to category rules: failed-task rollback writes the `todo` key; merged close-intent PR writes the `done` key | `server/internal/service/task.go` (`HandleFailedTasks`); `server/internal/handler/github.go` (merge close-intent path, run by `PRWebhookWorker` in `server/internal/handler/pr_webhook_worker.go` after the webhook is acknowledged) | merge completion moved out of the webhook request |

Creation with `--status todo` (or any non-backlog status) on an agent-assigned
issue fires the agent immediately; `--status backlog` parks it with the assignee
set but no trigger. Promoting `backlog → todo` later fires it then (update path,
line 2537).

Moving an issue to `cancelled` used to call `CancelTasksForIssue` and stop every
active task on it (the old #940 behavior). MUL-4465 removed that from both
`UpdateIssue` and `BatchUpdateIssues`: a status flip — `cancelled` included —
never cancels tasks now. `CancelTasksForIssue` fires only from the issue-deletion
paths (`DeleteIssue` / `BatchDeleteIssues`), where the owning issue row is going
away, so no task is left orphaned.

## Ownership-only assignment and duplicate-run awareness

| Behavior | Source |
|---|---|
| `issue assign --no-start`, `issue update --no-start`, and `issue status --no-start` send `suppress_run=true` | `server/cmd/multica/cmd_issue.go` (`runIssueAssign`, `runIssueUpdate`, `runIssueStatus`) |
| CLI status-only completion targets read the full issue revision and request the non-authorizing completion hint with `evaluation_key:null`; attention/matching warn then continue, refusal/unknown stop before PUT, and only unstructured 404/405 bypass an older hint route | `server/cmd/multica/cmd_issue.go` (`runIssueCompletionHint`, `runIssueStatus`, `runIssueUpdate`) |
| Update and batch-update apply ownership while skipping dispatch when `suppress_run` is true | `server/internal/handler/issue.go` (`UpdateIssue`, `BatchUpdateIssues`) |
| Trusted direct self-assignment suppresses enqueue only when the target `(issue, agent)` already has a non-terminal task | `server/internal/service/issue_trigger.go` (`WillEnqueueRun`), `server/internal/handler/issue_trigger.go` (`shouldSuppressActiveSelfAssignment`) |
| Claim responses expose a bounded, workspace-scoped snapshot of the same agent's other dispatched/running/waiting issue tasks; queued tasks are excluded | `server/pkg/db/queries/agent.sql` (`ListActiveSiblingIssueTasks`), `server/internal/handler/daemon.go` (`buildClaimedTaskResponse`) |
| Daemon prompts point to the target's comment history and concrete sibling `run-messages` commands | `server/internal/daemon/prompt.go` (`buildActiveSiblingRunsBlock`) |

The self-assignment guard is intentionally pair-scoped. It does not treat
"this agent is busy on some other issue" as a reason to suppress a fresh
cross-issue handoff, because serial sub-issue promotion and handoff batches rely
on those assignments creating their normal queued runs. Triage acceptance is
not such a handoff and does not enqueue.

## Sub-issue stages (barrier wake)

| Behavior | File:line |
|---|---|
| `issue.stage` column (nullable, `>= 1`) | `server/migrations/123_issue_stage.up.sql` |
| Stage barrier: notify+wake fire only when the lowest unfinished stage is all-terminal; unstaged set = one implicit stage | `server/internal/handler/issue_child_done.go:231` (`stageBarrierClosed`) |
| Per-stage summary + next stage for the wake comment | `server/internal/handler/issue_child_done.go:254` (`stageProgressSummary`) |
| Collaboration complete/cancel returns a transient post-commit before/after effect; replay, refusal and uncertain commit do not dispatch it | `server/internal/service/collaboration_lifecycle.go` (`changeLifecycle`); `server/internal/service/collaboration_workflow.go` (`CollaborationWorkflowReceipt.ParentWakeup`); `server/internal/handler/collaboration_lifecycle.go` (`ChangeCollaborationLifecycle`); `server/internal/service/collaboration_parent_wakeup_test.go` |
| Ordinary parent wake rechecks current parent/shared status, exposes only the shared child's unlinked identifier/title, and retains stage and agent/squad guards | `server/internal/handler/issue_child_done.go` (`postChildDoneComment`); `server/internal/handler/collaboration_parent_wakeup_test.go` |
| `--stage` on `issue create` / `issue update` | `server/cmd/multica/cmd_issue.go:328,350` |
| `multica issue children <id>` (sub-issues grouped by stage) | `server/cmd/multica/cmd_issue.go:114,678`; stage `done` counting via `isTerminalChildIssue` (reads `status_category`, MUL-6243); route `GET /api/issues/{id}/children` → `ListChildIssues` |

Advancement is agent-driven: the server only detects the closed barrier and
wakes the parent assignee. Promoting the next stage's `backlog` sub-issues to
`todo` is the woken agent's decision, not a server side effect. When the woken
assignee (often a squad leader) decides the parent is complete, the system
comment explicitly asks for `multica issue status <parent-id> in_review`. Any
turn may move the status on its own too, judged from what the work changes
about the issue — there is no assignee gate (MUL-6417).

## Deterministic report-snapshot CLI

Use [Frozen report snapshots](report-snapshots.md) for the capture/read/withdrawal workflow, public projection, human receipts and Reporter restrictions.

| Contract | Source |
| --- | --- |
| Explicit human `issue report-snapshot capture` requires the original request key, expected revision and fixed timezone/window/period; no key generation, automatic retry, redirect, publishing or status write | `server/cmd/multica/cmd_issue_report_snapshot.go` (`runIssueReportSnapshotCapture`, `reportSnapshotCaptureOptions`, `reportSnapshotRequest`) |
| `show` uses only the exact report UUID and current or explicit snapshot UUID; no workspace/project enumeration or generation fallback | `server/cmd/multica/cmd_issue_report_snapshot.go` (`runIssueReportSnapshotShow`) |
| Success requires explicit envelope protocol/replayed fields, strict public projection validation and exact report/workspace/snapshot binding; human capture additionally verifies an own receipt commitment to the original key and canonical typed request | `server/cmd/multica/cmd_issue_report_snapshot.go` (`decodeReportSnapshotEnvelope`, `reportSnapshotCaptureDigest`); `server/internal/reportsnapshot/` (`DecodePublic`) |
| Public GET refuses human receipts and internal identity fields; projection digests cover public saved facts/results, not private collector identities or source manifests | `server/cmd/multica/cmd_issue_report_snapshot.go` (`runIssueReportSnapshotShow`, `reportSnapshotResponseFields`); `server/internal/reportsnapshot/public_model.go` |
| Human `withdraw` requires `--accept`, original key, expected report revision, reviewed current snapshot and exact bounded reason; it terminates all content reads and future capture/correction on that report without deleting the issue or claiming backup erasure | `server/cmd/multica/cmd_issue_report_snapshot.go` (`runIssueReportSnapshotWithdraw`); `server/internal/handler/report_snapshot.go` |
| Withdrawal recovery verifies only the original human receipt and canonical request commitment; no snapshot content, automatic retry, redirect, second key or restore path | `server/cmd/multica/cmd_issue_report_snapshot.go` (`decodeReportSnapshotWithdrawal`, `reportSnapshotIntentDigest`, `reportSnapshotRequest`) |
| Saved formal cohort facts and unknown qualified business/history results remain distinct; each metric retains its type, quality, coverage and gap | `server/internal/reportsnapshot/`; active F2 execution contract in `.trellis/tasks/11-12-agent-squad-followup-roadmap/research/f2-execution-contract-20261113.md` |
| Reporter consumes an existing sealed public snapshot with GET; missing/unavailable/withdrawn results require human follow-up, never capture, withdrawal, wider workspace reads or a replacement report to bypass withdrawal | `server/internal/service/builtin_role_skills/multica-progress-report/SKILL.md`; `server/internal/handler/task_capability.go` |
| Fake HTTP regressions verify explicit capture/withdrawal, same-intent receipt replay, one-request reads, no response-loss retry, redirect refusal, strict public/private boundaries, malformed receipts, original commitments and preserved unknown values | `server/cmd/multica/cmd_issue_report_snapshot_test.go` |

## Human-only issue budget CLI

`multica issue budget` is not part of agent issue work. [Issue budget commands are for people only](report-snapshots.md#issue-budget-commands-are-for-people-only) says what an agent does instead.

| Contract | Source |
| --- | --- |
| `issue budget` is one command group under `multica issue`: `enable`, `show`, `set-limit`, `set-mode`, `close`, `reopen`, `operation`, `observations`, `attempts` | `server/cmd/multica/cmd_issue_budget.go` (`issueBudgetCmd`, `newIssueBudgetCommand`), registered in `server/cmd/multica/cmd_issue.go` (`init`); `server/cmd/multica/cmd_issue_budget_test.go` (`TestIssueBudgetIsRegisteredWithItsSubcommands`) |
| Every subcommand, the reads included, refuses a collaboration run, a daemon task context, a missing token, a task, daemon or cloud token and an agent or task identity before any request is sent | `server/cmd/multica/cmd_issue_budget.go` (`budgetStart`, `budgetHumanCredential`); `server/cmd/multica/cmd_agent.go` (`requireHumanLocalCommand`) |
| The server admits only the human credential of a workspace owner or admin, for reads and writes alike; an agent or task credential and an ordinary member get 403 with the code `budget_forbidden` before a budget table is read, whether or not a root exists | `server/internal/handler/issue_budget.go` (`RequireIssueBudgetHuman`, `budgetRequest`); `server/cmd/server/issue_budget_integration_test.go` (`TestIssueBudgetRouterCredentialBoundaryBeforeCapabilityGuard`); wire fixture `server/internal/handler/testdata/issue_budget_http_v1/error-budget-forbidden.json`; the CLI's reading in `server/cmd/multica/cmd_issue_budget.go` (`budgetRefusal`, `budgetRefusalMeanings`) |
| Fake HTTP regressions verify that no credential or surrounding other than a person's sends a request, for a read, for a write and for every subcommand | `server/cmd/multica/cmd_issue_budget_test.go` (`TestIssueBudgetIsForPeopleOnly`, `TestIssueBudgetRefusesAClientThatIsNotAPerson`) |

## Metadata CLI

| Behavior | File:line |
|---|---|
| `multica issue metadata set <issue-id> --key --value [--type]` | `server/cmd/multica/cmd_issue_metadata.go:80,109-111` |
| `multica issue metadata delete <issue-id> --key` | `server/cmd/multica/cmd_issue_metadata.go:93,113` |
| API routes (PUT/DELETE `/metadata/{key}`) | `server/cmd/server/router.go:478-479` |

`--value` is JSON-parsed by default (bool/number sniff); `--type` forces
`string`/`number`/`bool`.

## Custom properties CLI

| Behavior | File:line |
|---|---|
| `multica property list/get/create/update/archive/unarchive` | `server/cmd/multica/cmd_property.go` |
| `multica issue property list/set/unset` (name→id translation) | `server/cmd/multica/cmd_property.go` (`encodeIssuePropertyValue`) |
| Definition CRUD, admin gate, agent-actor rejection | `server/internal/handler/property.go` (`requirePropertyAdmin`) |
| Optional catalog icon field and allowlist validation | `server/internal/handler/property.go` (`PropertyResponse`, `validatePropertyIcon`) |
| Per-type value validation (self-correcting errors) | `server/internal/handler/property.go` (`validatePropertyValue`) |
| `actor` / `multi_actor` reference parsing, `member` as the only kind, 20-value cap | `server/internal/handler/property.go` (`actorPropertyKinds`, `parseActorRef`, `parseActorRefList`, `maxPropertyActorValues`) |
| Actor references are checked for workspace membership only | `server/internal/handler/property.go` (`resolveActorRefs`) |
| `--value` name / email / id → `member:<uuid>` resolution (same member lookup as `--assignee`) | `server/cmd/multica/cmd_property.go` (`resolveActorPropertyRef`, `memberOnlyKinds`) |
| Shared actor-reference types and helpers | `packages/core/types/property.ts` (`parseActorRef`, `actorRefsFromValue`, `MAX_ISSUE_PROPERTY_ACTOR_VALUES`) |
| API routes (`/api/properties`, PUT/DELETE `/api/issues/{id}/properties/{propertyId}`) | `server/cmd/server/router.go` |

## Verification command

### Retired shared execution boundaries

| Contract | Source |
|---|---|
| Resource registration, consent, offers, configuration Switch and queue controls return a scoped permanent refusal | `server/internal/service/collaboration_retirement.go`, `collaboration_switch.go`, `collaboration_targets.go`, `collaboration_resource_offers.go`, `collaboration_control.go` |
| Discovery returns no work; Claim/Permit and daemon startup cannot create a new shared run | `server/internal/service/collaboration_runtime.go`, `collaboration_runtime_capabilities.go`, `server/internal/daemon/collaboration.go`, `server/internal/daemon/collaborationrun/runner.go` |
| Original proof retains capacity until confirmed; concurrent old Claim/Permit calls cannot issue attempts, tokens or continuations | `server/internal/service/collaboration_ai_retirement_test.go`, `server/internal/daemon/collaboration_retirement_test.go`, `server/internal/daemon/collaborationrun/retirement_test.go` |

Re-derive any line above before depending on it:

```bash
cd server
grep -n 'pull-requests <id>'                 cmd/multica/cmd_issue.go
grep -n 'ListPullRequestsForIssue'           cmd/server/router.go internal/handler/github.go
grep -n 'func issuePullRequestRowToResponse\|type GitHubPullRequestResponse struct\|func derivePRState\|func extractIdentifiers\|func extractClosingIdentifiers\|closingIdentifierRe' internal/handler/github.go
grep -n 'extractIdentifiers(\|extractClosingIdentifiers(\|derivePRState(' internal/handler/github.go
grep -n 'qualifyingIdents\|reference_only\|ReferenceOnly' internal/handler/github.go pkg/db/queries/github.sql
grep -n 'prevIssue.Status == "backlog"\|func (h \*Handler) shouldEnqueueAgentTask' internal/handler/issue.go
grep -n 'func notifyParentOfChildDone'       internal/handler/issue_child_done.go
```

## Iteration compatibility and operation recovery

| Contract | Source |
|---|---|
| Omitted fields preserve membership; release-disabled assignment, client rollover and explicit batch/Plugin fields return 428 | `server/internal/handler/iteration_confirmation.go`, `issue.go` (`CreateIssue`, `UpdateIssue`, `BatchUpdateIssues`), `plugin_action.go` (`PatchPluginIssue`), `iteration_confirmation_test.go` |
| Confirmed create requires target expected_iteration_revision; done-to-active additionally requires allow_completed=true; commits participation with the issue, preserves duplicate409 and normal enqueue | `server/internal/handler/issue_iteration_assignment.go` (`parseIssueIterationCreate`, `issueIterationCreateHooks`), `server/internal/service/issue.go` (`AfterCreateInTx`), `issue_iteration_assignment_test.go` |
| Membership-only PUT requires issue expected_revision, reason for leave/switch, explicit allow_completed for active done joins; compound edits400; Observer denied; no execution | `server/internal/handler/issue_iteration_assignment.go` (`updateIssueIterationAssignment`, `updateIssueIterationInTx`), `issue.go` (`updateIssueAtomically`), `server/internal/iteration/membership.go`, `issue_iteration_assignment_test.go` |
| Detail/list/open/search/grouped/table issue DTOs and background broadcasts expose current_iteration_id and actual rollover count with identical JSON types | `server/internal/handler/issue.go` (three response builders and handwritten SELECT/Scan projections), `issue_table_rows.go`, `server/internal/service/task.go` (`IssueToMap`), `issue_payload_shape_test.go`, `issue_iteration_assignment_test.go` |
| An authorized actor reads their stored operation without a client hash, even after the entity was deleted | `server/internal/handler/iteration_operations.go`, `server/internal/iteration/operation.go` (`ReadOperation`), `server/cmd/server/router.go` |
| Membership is held current through read; revoked inbox content is removed atomically and suppressed outbox identities prevent reconstruction | `iteration_operations_test.go`, `iteration_revoke_test.go`, `workspace_revoke.go`, `server/pkg/db/queries/iteration.sql` (`DeleteIterationNotificationsForMember`) |
| Full route authentication and URL workspace isolation | `server/cmd/server/iteration_operations_route_test.go` |
| Settings/capability discovery defaults missing/new settings to enabled, preserving saved choices and human/admin enable/disable authority | `server/internal/handler/iteration_settings.go`, `server/internal/service/iteration.go`, `server/migrations/567_workspace_feature_defaults.up.sql` |
| Stable request identity, current authorization on retries, atomic result and mutation | `server/internal/iteration/operation_execute.go`, `server/internal/handler/iteration_settings_test.go` |
| Current human members maintain periods; complete preview/hash confirmation; no management execution side effects | `server/internal/handler/iteration_management.go`, `server/internal/service/iteration_lifecycle_preview.go`, `iteration_lifecycle_apply.go`, `iteration_lifecycle_test.go` |
| T1 optional iteration_assignment and final fields commit atomically; current invocation grants stay locked; plain accept never executes | `server/internal/handler/triage_iteration.go`, `triage_actions.go`, `triage_iteration_assignment_test.go`, `triage_iteration_authorization_test.go` |
| Coherent version-bound list/history pages; closed scope/statistics frozen, later metadata audit allowed | `server/internal/handler/iteration_list.go`, `iteration_history.go`, `server/internal/iteration/history.go`, `history_snapshot.go`, `server/cmd/server/iteration_lifecycle_routes_test.go` |
| End/active cancel/handoff/whole disable freeze one snapshot, release terminal tasks, roll remaining tasks exactly once, and preserve execution | `server/internal/service/iteration_closure.go`, `iteration_closure_test.go`, `server/internal/iteration/membership_batch.go`, `server/internal/handler/iteration_closure_writers_test.go` |
| Lost responses recover the original operation; complete sets and all writes share one transaction | `TestIterationClosureHTTPRecoversLostCommitResponse`, `TestIterationClosureBatchCASFailureRollsBackAllPhases`, `TestIterationClosureFinalSnapshotFailureRollsBackHandoff` |
| In-app outbox delivery reauthorizes and commits stable inbox ID with delivered status; personal snooze suppression is carried to postcommit publication; overdue iteration reminders use saved timezone and never advance periods | `server/internal/service/iteration_notifications.go`, `iteration_notifications_test.go`, `server/internal/handler/iteration_notifications.go`, `server/internal/inboxstate/state.go`, `server/cmd/server/main.go` |
| Agent create provenance and assigned-agent rights are checked from locked references | `server/internal/handler/issue.go` (`prepareIssueCreationInTx`), `issue_create_authorization_test.go` |

## Explicit completion authorization and batch facts

| Contract | Source |
| --- | --- |
| Current project policy and explicit human authority remain separate from hints/evaluations | `handler/delivery_policy.go`, `handler/delivery_evaluation.go`, `handler/delivery_completion_hint.go`, `service/delivery_policy.go` |
| One immutable acceptance binds exact target/consumer/evidence; one terminal fact consumes or revokes it in the real transaction | `handler/delivery_completion_authorization.go`, `service/delivery_completion.go`, `service/delivery_completion_authorization.go`, migrations781–788 |
| Ordinary PUT/move/batch and CreateInTx use real completion/category checks; create-done and uncontrolled enforced migration refuse | `handler/issue.go`, `handler/issue_move.go`, `handler/source_context.go`, `service/issue.go`, `service/delivery_project_change.go` |
| Partial batches retain committed prefix, explicit refusal/unknown and unattempted suffix, with no automatic whole-batch replay | `handler/issue.go` (`BatchUpdateIssues`), `packages/core/api/issue-batch-update.ts`, `packages/core/issues/mutations.ts` |
| Collaboration preserves exact submission/self-result/current initiator; R38 keeps real admin and source evidence | `service/delivery_completion_collaboration.go`, `service/collaboration_lifecycle.go`, `service/admin_collaboration.go` |
| Webhook consumers bind the actual verified integration/PR/trust revision; system actor never impersonates issuer | `service/delivery_completion_webhook.go`, `service/issue_status_write.go`, `handler/github.go`, `handler/vcs_webhook.go` |
| Contributor completion and distinct managed owner revalidate real current credentials; artifact production remains Operator | `handler/delivery_completion_consumer_test.go`, `cmd/server/delivery_completion_managed_integration_test.go`, `service/delivery_evidence.go` |

These source contracts do not prove production rollout, provider behavior or full
M1 completion. Exact current verification and deployment prerequisites remain in
the active completion-enforcement task; historical pass is never a new permit.

## Completion authority and partial batch outcomes

### Ordinary CLI authorization flow

| Behavior | Source |
|---|---|
| `issue completion prepare`, `authorize --accept`, `submit`, `show`, and `revoke` are separate human-only actions; ordinary status/update never sign automatically | `server/cmd/multica/cmd_issue_completion.go` (`runIssueCompletionPrepare`, `runIssueCompletionAuthorize`, `runIssueCompletionSubmit`, `runIssueCompletionShow`, `runIssueCompletionRevoke`); `cmd_issue.go` registration |
| Prepare reads issue-scoped candidates and a fresh selected preview; it never chooses the newest candidate automatically | `server/cmd/multica/cmd_issue_completion.go` (`runIssueCompletionPrepare`); `server/internal/handler/delivery_completion_preview.go` |
| Authorization binds exact issue/project/policy/evidence, current human and expiry; the dedicated `--accept` supplies the human decision | `server/cmd/multica/cmd_issue_completion.go` (`completionCLIClient`, `runIssueCompletionAuthorize`); `server/internal/service/delivery_completion_authorization.go` |
| The operation file is identity-scoped, private, integrity-checked and locked; original stage markers and keys are saved before write dispatch | `server/cmd/multica/cmd_issue_completion.go` (`createCompletionOperation`, `lockCompletionOperation`, `saveCompletionOperation`, `verifyCompletionOperation`) |
| Create uncertainty looks up the original key with `workspace_id`; exact issued recovery does not auto-submit. Completion/revoke uncertainty never resends, and issued/not_checked after a possible PUT stays unknown | `server/cmd/multica/cmd_issue_completion.go` (`runIssueCompletionAuthorize`, `runIssueCompletionSubmit`, `runIssueCompletionRevoke`, `recoverCompletionCLI`, `showCompletionOperation`) |
| Completion uses one non-redirected PUT with only status and the exact completion binding; retained receipt is shown separately from current issue state | `server/cmd/multica/cmd_issue_completion.go` (`completionPutOnce`, `recoverCompletionCLI`, `showCompletionOperation`); `server/internal/handler/issue.go` (`UpdateIssue`) |
| Fake-server regressions protect explicit signing, original-key recovery, no-resend unknowns, current-vs-historical state, file privacy/integrity/locking, candidates-only reads and redirect refusal | `server/cmd/multica/cmd_issue_completion_test.go` (`TestIssueCompletion*`) |

A `show` of a revoked authorization reads the retained terminal fact; it does
not mean this command revoked it. An issued authorization is not proof that a
possibly dispatched completion PUT did not commit. The completion command does
not accept `--no-start` or mixed updates. Private evaluation keys and bearer
tokens are never copied into the operation file.

A completion hint, private evaluation, successful agent run or merged PR is not
permission to mark an issue done. When the project's current delivery policy is
`enforce`, entering any done-category status requires an explicit human
acceptance authorization for that exact issue/version/evidence and designated
consumer. A task consumer keeps its ordinary Contributor status-write boundary;
the controlled artifact producer still requires Operator authority. The final
writer checks both subjects, current credentials, policy, exact source/receipt
and expiry in its own transaction and consumes the authorization once.

Missing completion binding returns HTTP 428
`delivery_completion_authorization_required`. Do not retry with another actor,
remove the project, reuse somebody else's evaluation key or manufacture a new
operation key. Keep the original authorization and operation IDs. On an unknown
commit, read the original minimal receipt; an empty read does not authorize a
replacement write. No automatic retry or continuation follows uncertainty.

Use the explicit authenticated completion-authorization API only when the human
has actually accepted the precise candidate. Existing CLI status commands do not
automatically create that human decision or obtain another person's private
observation. An agent may consume only its explicitly designated task/generation
authorization within current permissions. Independent collaboration remains its
own exact-submission/self-result/initiator workflow; ordinary agent or VCS
completion does not gain collaboration authority. R38 administrative disposition
retains the real administrator and never means the initiator accepted a result.

The fixed v1 policy has no waivable quality checks:
`skip_supported=false`, `waivable_checks=[]`. Do not turn unknown, missing,
expired, revoked or mismatched evidence into a skip. Explicit skip requests are
refused. A workspace owner/admin can change policy with a reason and revision
CAS, but off retains history and does not approve dangerous execution.

Enforced projects reject creation directly as done, including comment-to-child
creation and inherited projects. Save non-completed work first, prepare evidence,
then request acceptance. Save substantive edits before obtaining a completion
authorization; a new completion cannot silently include unreviewed content.
Already-completed non-project edits preserve the original frozen acceptance and
do not certify the edited version. Reopening and completing again is a new gate.
Moving out of an enforce project requires the current owner/admin personally,
a reason and retained adjustment; a done issue must first reopen when either
project is enforced, and migration cannot be combined with completion.

Batch updates commit per item, not atomically as a group. Inspect every ordered
`results` entry: `committed`, `rejected`, `not_attempted` or `unknown`. `updated`
counts only confirmed commits. The first refusal/unknown stops later items;
partial results use a non-success HTTP status. Refresh the actual affected
issues, preserve the committed prefix and never report every requested item as
updated or automatically replay the batch. Old unkeyed requests do not acquire
a durable whole-batch receipt.

## Historical collaboration reports and retired managed stages

| Contract | Source |
|---|---|
| Old collaboration CLI environments refuse before HTTP and never fall back to ordinary human credentials | `server/cmd/multica/cmd_collaboration.go`, `server/cmd/multica/cmd_collaboration_retirement_test.go`, `server/internal/cli/collaboration.go` |
| Closed historical report schema and retained current-human reads remain; no new machine report or subject is produced | `server/pkg/protocol/collaboration_test_report.go`, `server/internal/service/collaboration_test_report.go`, `collaboration_test_report_view.go` |
| Original report request can confirm its immutable receipt after settlement/revocation; a new request is permanently refused | `server/internal/service/collaboration_test_report.go`, `server/internal/handler/collaboration_test_report.go` |
| Collaboration-specific stage configuration, QA/report requirements and managed release/rollback dispatch are retired; human delivery and source-project edits retain their own transaction boundaries | `server/internal/service/collaboration_stage.go`, `collaboration_stage_review.go`, `collaboration_stage_execution.go`, `collaboration_delivery.go`, `collaboration_source_fields.go` |
| Ordinary project completion and ordinary sub-issue stage rules remain independent | `server/internal/service/delivery_completion.go`, `delivery_project_change.go`, `server/internal/handler/issue_child_done.go` |

## Ordinary comment management principal

`handler/comment.go` (`UpdateComment`, `DeleteComment`) combines current owner/admin membership with `!isMachineCredentialActor` for management of another author's comment. Its independent author path uses `commentMutationActor`: agent authors and source-task lineage require the matching verified task context; client agent/task hints cannot grant authority. `handler/actor_guards.go` classifies verified task/Cloud provenance stamped by authentication middleware. `handler/comment_authority_test.go`, `cmd/server/comment_authority_integration_test.go` and `cmd/server/comment_authority_spoof_test.go` cover direct-handler and real HTTP authentication, valid hint pairs, positive self/human controls, attachment replacement, revision conflicts and side-effect-free refusals. Generic upload association has a separate existing contract. Agent delivery reports are the exception: `isDeliveryReport` (author_type agent, source task, `type=comment`, the `multica-delivery` marker, matching `ListFeatureDeliveryReports`) limits edit and delete to the authoring agent's verified task credential, and `DeleteComment` refuses a cascading delete over such a reply in the same issue-locked statement, through the VOLATILE `comment_subtree_has_delivery_report` (migration 924) so a reply committed while the delete waited for the lock is still seen. Both return 409 `delivery_report_protected`.
