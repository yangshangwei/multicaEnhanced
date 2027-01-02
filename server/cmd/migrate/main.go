package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/multica-ai/multica/server/internal/attributionbackfill"
	"github.com/multica-ai/multica/server/internal/chatoriginbackfill"
	"github.com/multica-ai/multica/server/internal/dbstartup"
	"github.com/multica-ai/multica/server/internal/logger"
	"github.com/multica-ai/multica/server/internal/migrations"
	"github.com/multica-ai/multica/server/internal/roleskillbackfill"
	"github.com/multica-ai/multica/server/internal/taskusagebackfill"
)

// preMigrationHook runs work that must happen before a specific migration is
// applied in the direction whose hook map selected it. Hooks are idempotent and
// must not depend on the migration loop's session-pinned advisory lock
// — they run on the pool, not on the loop's pinned conn, so they can
// safely acquire other session-level locks (e.g. advisory lock 4246
// for the task_usage hourly rollup).
//
// Returning an error aborts the migration run. The corresponding migration is
// not added to (up) or removed from (down) schema_migrations, so the next run
// retries the hook + migration.
type preMigrationHook func(ctx context.Context, pool *pgxpool.Pool) error

// migrationCondition decides whether a pending migration's SQL should execute.
// A false result still records the migration as applied (or rolled back), which
// lets one migration encode environment-specific DDL without blocking later
// versions. Conditions must be read-only and idempotent; schema changes belong
// in the migration file so they remain visible to review and rollback tooling.
type migrationCondition func(ctx context.Context, conn *pgxpool.Conn) (apply bool, reason string, err error)

// usableIndexRequirement describes the exact index shape that may replace a
// fallback. Checking only extension or relation existence is unsafe: historical
// pg_bigm migrations swallowed CREATE INDEX errors, and an interrupted
// concurrent build can leave an INVALID relation with the expected name.
type usableIndexRequirement struct {
	IndexRegclass string
	TableRegclass string
	AccessMethod  string
	OperatorClass string
	Expression    string
	Extension     string
}

var commentContentBigramIndex = usableIndexRequirement{
	IndexRegclass: "public.idx_comment_content_bigm",
	TableRegclass: "public.comment",
	AccessMethod:  "gin",
	OperatorClass: "gin_bigm_ops",
	Expression:    "lower(content)",
	Extension:     "pg_bigm",
}

// preMigrationHooks wires migration version → hook. The version key is
// the file basename without the `.up.sql` suffix, matching what
// `migrations.ExtractVersion` returns.
//
// MUL-2957: the v0.3.4 → current direct-upgrade path needs the hourly
// rollup seeded BEFORE migration 103 evaluates its fail-closed lag
// guard, because at `cmd/migrate up` time the server has not yet
// started so neither the legacy pg_cron job nor the new app scheduler
// can advance the watermark. The hook runs the same idempotent
// monthly-slice backfill that
// `cmd/backfill_task_usage_hourly` exposes to operators.
//
// MUL-4897 / GH #5544: migration 198 VALIDATEs the strict attribution
// constraint installed by 197, which drops migration 190's
// originator_source IS NULL exemption. Self-hosted databases never ran the
// out-of-band backfill that Multica's cloud did, so their legacy rows make
// 198 fail closed and the backend refuses to start. The hook reconciles
// those rows (accountable_user_id := originator_user_id) idempotently BEFORE
// VALIDATE, so a stuck-at-197 instance auto-heals on `migrate up` with no
// manual SQL. A higher-numbered migration cannot help — the instance never
// reaches a version above the failing 198.
//
// GH #6388: migration 257 builds a replacement unique index concurrently. A
// failed build can leave an INVALID relation that IF NOT EXISTS would otherwise
// mistake for a successful retry. The hook removes only that invalid leftover;
// migration 257 can then rebuild it while the valid v1 index remains in place.
//
// MUL-5823: migration 261 replaces the terminal-task partial index the same
// way, so it carries the same hazard — an INVALID v2 leftover recorded as
// success would let migration 262 drop the still-valid v1, leaving all four
// dashboard rollups on a full table scan.
// concurrentIndexCleanups maps a migration version to the index it builds with
// CREATE INDEX CONCURRENTLY. Every entry gets an invalid-index cleanup hook, so
// an interrupted build cannot be mistaken for success on retry.
//
// The mapping is data rather than individual hand-written hook registrations so a
// test can check each entry against the index its migration file actually
// creates — a typo here would be invisible at runtime, because a hook that names
// a nonexistent index is a silent no-op.
//
// MUL-5999: migrations 273–277 each build one index concurrently, three of them
// on hot tables (agent_task_queue is the largest table in the database). They
// carry the same hazard as 257 / 261: an interrupted build leaves an INVALID
// index of the same name, `IF NOT EXISTS` then skips the rebuild, the runner
// records the migration as applied, and the queries that need the index silently
// stay on a full scan — the exact regression these migrations exist to fix.
//
// MUL-6288: registration used to be opt-in per batch, so 316 / 317 / 326 / 328 /
// 330 / 331 shipped without a hook and the hazard came back. The map is now
// total — every up migration that builds an index concurrently is listed, the
// same invariant `concurrentDownIndexCleanups` already holds for rollbacks — and
// TestEveryConcurrentUpBuildHasCleanup fails the build if a new migration is
// added without its entry. Registering the already-applied historical
// migrations costs one to_regclass lookup each, and only on a database where
// they are still pending: a fresh self-hosted install, which is exactly where an
// interrupted build would otherwise leave a permanently unusable index.
var concurrentIndexCleanups = map[string]string{
	"988_installation_telemetry_idx":                          "installation_telemetry_idx",
	"987_installation_telemetry_retirement_idx":               "installation_telemetry_retirement_idx",
	"986_installation_telemetry_heartbeat_idx":                "installation_telemetry_heartbeat_idx",
	"985_installation_telemetry_receiver_idx":                 "installation_telemetry_receiver_idx",
	"984_installation_telemetry_state_idx":                    "installation_telemetry_state_idx",
	"978_admin_alert_delivery_group_idx":                      "admin_alert_delivery_group_idx",
	"973_admin_operation_review_idx":                          "admin_operation_review_idx",
	"972_admin_operation_inbox_idx":                           "admin_operation_inbox_idx",
	"971_admin_alert_delivery_history":                        "admin_alert_delivery_history_idx",
	"970_admin_alert_delivery_due":                            "admin_alert_delivery_due_idx",
	"969_admin_alert_delivery_event":                          "admin_alert_delivery_event_uidx",
	"968_admin_alert_channel_scope":                           "admin_alert_channel_scope_uidx",
	"964_installation_binding_ws_daemon_idx":                  "idx_installation_daemon_binding_ws_daemon",
	"963_knowledge_document_owner_kind_idx":                   "idx_knowledge_document_owner_kind",
	"961_knowledge_distillation_job_running_stale_idx":        "idx_knowledge_distillation_job_running_stale",
	"960_knowledge_distillation_job_owner_status_created_idx": "idx_knowledge_distillation_job_owner_status_created",
	"959_knowledge_document_suggested_target_idx":             "idx_knowledge_document_suggested_target",
	"958_knowledge_document_owner_active_folder_idx":          "idx_knowledge_document_owner_active_folder",
	"957_knowledge_document_search_trgm_idx":                  "idx_knowledge_document_search_trgm",
	"955_daemon_git_push_request_runtime_status_idx":          "idx_daemon_git_push_request_runtime_status",
	"953_task_code_review_file_review_scope_sort_idx":         "idx_task_code_review_file_review_scope_sort",
	"951_knowledge_distillation_job_source_idx":               "idx_knowledge_distillation_job_source",
	"950_knowledge_distillation_job_dedupe_uidx":              "uq_knowledge_distillation_job_auto_dedupe",
	"949_knowledge_distillation_job_queue_idx":                "idx_knowledge_distillation_job_queue",
	"948_knowledge_document_search_gin_idx":                   "idx_knowledge_document_search_gin",
	"947_knowledge_document_tags_gin_idx":                     "idx_knowledge_document_tags_gin",
	"946_knowledge_document_owner_folder_idx":                 "idx_knowledge_document_owner_folder",
	"945_knowledge_document_owner_status_updated_idx":         "idx_knowledge_document_owner_status_updated",
	"944_knowledge_folder_owner_parent_idx":                   "idx_knowledge_folder_owner_parent",
	"942_task_checkpoint_workspace_issue_idx":                 "idx_task_checkpoint_workspace_issue",
	"941_task_checkpoint_task_seq_uidx":                       "uq_task_checkpoint_task_seq",
	"939_agent_task_adopted_issue_idx":                        "idx_agent_task_issue_adoption",
	"938_agent_task_fork_root_idx":                            "idx_agent_task_fork_root",
	"936_task_code_review_submission_task_idx":                "idx_task_code_review_submission_task",
	"935_task_code_review_comment_task_idx":                   "idx_task_code_review_comment_task",
	"932_task_code_review_file_review_sort_idx":               "idx_task_code_review_file_review_sort",
	"931_task_code_review_workspace_issue_idx":                "idx_task_code_review_workspace_issue",
	"930_task_code_review_task_id_uidx":                       "uq_task_code_review_task_id",
	"927_collaboration_workbench_snooze_due_idx":              "idx_issue_participant_workbench_snooze_due",
	"923_pr_webhook_delivery_finished_idx":                    "idx_pr_webhook_delivery_finished",
	"922_pr_webhook_delivery_queue_idx":                       "idx_pr_webhook_delivery_queue",
	"921_pr_webhook_delivery_event_idx":                       "uq_pr_webhook_delivery_event",
	"919_chat_session_snooze_due_idx":                         "idx_chat_session_snooze_due",
	"917_template_upgrade_identity":                           "idx_template_upgrade_identity",
	"915_agent_task_queue_issue_latest_status":                "idx_agent_task_queue_issue_latest_status",
	"911_issue_reminder_identity":                             "idx_issue_reminder_identity",
	"912_issue_reminder_due":                                  "idx_issue_reminder_due",
	"898_conversion_operation_identity":                       "collaboration_conversion_operation_identity",
	"899_conversion_preparation_identity":                     "collaboration_conversion_preparation_identity",
	"900_conversion_file_identity":                            "collaboration_conversion_file_identity",
	"901_conversion_target_identity":                          "collaboration_conversion_target_identity",
	"902_conversion_draft":                                    "collaboration_conversion_draft",
	"903_conversion_recovery":                                 "collaboration_conversion_recovery",
	"905_conversion_object_attempt_identity":                  "collaboration_conversion_object_attempt_identity",
	"893_collaboration_work_issue_owner":                      "collaboration_work_issue_owner_idx",
	"894_collaboration_work_issue_reverse":                    "collaboration_work_issue_reverse_idx",
	"887_inbox_snooze_identity":                               "idx_inbox_snooze_identity",
	"888_inbox_snooze_due":                                    "idx_inbox_snooze_due",
	"889_inbox_critical_source_identity":                      "idx_inbox_critical_source_identity",
	"845_project_knowledge_automation_policy_id":              "project_knowledge_policy_id_idx",
	"846_project_knowledge_automation_policy_workspace":       "project_knowledge_policy_workspace_idx",
	"847_project_knowledge_automation_job_id":                 "collaboration_knowledge_job_id_idx",
	"848_project_knowledge_automation_job_accepted":           "collaboration_knowledge_job_accepted_idx",
	"849_project_knowledge_automation_job_ready":              "collaboration_knowledge_job_ready_idx",
	"850_project_knowledge_automation_job_source":             "collaboration_knowledge_job_source_idx",
	"851_project_knowledge_automation_batch_id":               "collaboration_knowledge_batch_id_idx",
	"852_project_knowledge_automation_batch_slot":             "collaboration_knowledge_batch_slot_idx",
	"853_project_knowledge_automation_attempt_id":             "collaboration_knowledge_attempt_id_idx",
	"854_project_knowledge_automation_attempt_identity":       "collaboration_knowledge_attempt_identity_idx",
	"855_project_knowledge_automation_evaluation_id":          "collaboration_knowledge_evaluation_id_idx",
	"856_project_knowledge_automation_evaluation_attempt":     "collaboration_knowledge_evaluation_attempt_idx",
	"857_project_knowledge_automation_evaluation_candidate":   "collaboration_knowledge_evaluation_candidate_idx",
	"858_project_knowledge_automation_validity_candidate":     "collaboration_knowledge_validity_candidate_idx",
	"859_project_knowledge_automation_validity_source":        "collaboration_knowledge_validity_source_idx",
	"865_knowledge_automation_origin":                         "collaboration_knowledge_automation_origin_idx",
	"870_issue_budget_root_id":                                "issue_budget_root_id_key",
	"871_issue_budget_root_issue":                             "issue_budget_root_issue_key",
	"872_issue_budget_member_issue":                           "issue_budget_member_issue_key",
	"873_issue_budget_member_root":                            "issue_budget_member_root_idx",
	"874_issue_budget_attempt_id":                             "issue_budget_attempt_id_key",
	"875_issue_budget_attempt_claim":                          "issue_budget_attempt_claim_key",
	"876_issue_budget_attempt_root":                           "issue_budget_attempt_root_idx",
	"877_issue_budget_entry_seq":                              "issue_budget_entry_seq_key",
	"878_issue_budget_entry_identity":                         "issue_budget_entry_identity_key",
	"879_issue_budget_entry_attempt":                          "issue_budget_entry_attempt_idx",
	"880_issue_budget_operation_id":                           "issue_budget_operation_id_key",
	"881_issue_budget_operation_scope":                        "issue_budget_operation_scope_key",
	"882_issue_budget_observation_root":                       "issue_budget_observation_root_idx",
	"883_issue_budget_observation_gap":                        "issue_budget_observation_gap_idx",
	"884_issue_budget_attempt_open":                           "issue_budget_attempt_open_idx",

	"862_collaboration_stage_submission_id":                "collaboration_stage_submission_id_idx",
	"863_collaboration_stage_submission_issue":             "collaboration_stage_submission_issue_idx",
	"830_collaboration_stage_execution_intent_id":          "collaboration_stage_execution_intent_id_idx",
	"831_collaboration_stage_execution_approval":           "collaboration_stage_execution_approval_idx",
	"832_collaboration_stage_execution_request":            "collaboration_stage_execution_request_idx",
	"833_collaboration_stage_execution_target":             "collaboration_stage_execution_target_idx",
	"834_collaboration_stage_execution_candidate":          "collaboration_stage_execution_candidate_idx",
	"835_collaboration_stage_execution_observation_id":     "collaboration_stage_execution_observation_id_idx",
	"836_collaboration_stage_execution_observation_native": "collaboration_stage_execution_observation_native_idx",
	"837_collaboration_stage_execution_terminal":           "collaboration_stage_execution_terminal_idx",
	"838_collaboration_stage_execution_observation_order":  "collaboration_stage_execution_observation_order_idx",
	"839_collaboration_stage_rollback_observation_id":      "collaboration_stage_rollback_observation_id_idx",
	"840_collaboration_stage_rollback_observation_version": "collaboration_stage_rollback_observation_version_idx",
	"841_collaboration_stage_rollback_observation_content": "collaboration_stage_rollback_observation_content_idx",
	"842_collaboration_stage_rollback_observation_order":   "collaboration_stage_rollback_observation_order_idx",

	"795_report_snapshot_id":                  "report_snapshot_id_key",
	"796_report_snapshot_request":             "report_snapshot_request_key",
	"797_report_snapshot_sequence":            "report_snapshot_sequence_key",
	"798_report_snapshot_cycle":               "report_snapshot_cycle_key",
	"799_report_snapshot_correction":          "report_snapshot_correction_key",
	"801_report_snapshot_control_identity":    "report_snapshot_control_identity_key",
	"802_report_snapshot_withdrawal_request":  "report_snapshot_withdrawal_request_key",
	"803_report_snapshot_withdrawal_identity": "report_snapshot_withdrawal_identity_key",

	"790_delivery_project_change_operation": "delivery_project_change_operation_idx",
	"782_delivery_completion_id":            "delivery_completion_id_idx",
	"783_delivery_completion_request":       "delivery_completion_request_idx",
	"784_delivery_completion_operation":     "delivery_completion_operation_idx",
	"785_delivery_completion_terminal_id":   "delivery_completion_terminal_id_idx",
	"786_delivery_completion_candidate":     "delivery_completion_candidate_idx",

	"777_project_delivery_policy_revision": "project_delivery_policy_revision_idx",
	"778_delivery_evaluation_key":          "delivery_evaluation_key_idx",
	"779_delivery_evaluation_id":           "delivery_evaluation_id_idx",

	"774_comment_delegation_receipt_comment":                    "comment_delegation_receipt_comment_idx",
	"772_comment_delegation_receipt_key":                        "comment_delegation_receipt_key_idx",
	"767_agent_artifact_execution_id":                           "agent_artifact_execution_id_idx",
	"768_agent_artifact_execution_approval":                     "agent_artifact_execution_approval_idx",
	"769_agent_artifact_execution_idempotency":                  "agent_artifact_execution_idempotency_idx",
	"761_collaboration_knowledge_agent_history":                 "collaboration_knowledge_agent_history_idx",
	"762_collaboration_knowledge_runtime_history":               "collaboration_knowledge_runtime_history_idx",
	"763_collaboration_knowledge_delivery_history":              "collaboration_knowledge_delivery_history_idx",
	"748_collaboration_knowledge_candidate_id":                  "collaboration_knowledge_candidate_id_idx",
	"749_collaboration_knowledge_lineage_version":               "collaboration_knowledge_lineage_version_idx",
	"750_collaboration_knowledge_approved_lineage":              "collaboration_knowledge_approved_lineage_idx",
	"751_collaboration_knowledge_source_page":                   "collaboration_knowledge_source_page_idx",
	"752_collaboration_knowledge_source_workspace":              "collaboration_knowledge_source_workspace_idx",
	"753_collaboration_knowledge_source_issue":                  "collaboration_knowledge_source_issue_idx",
	"754_collaboration_knowledge_published_target":              "collaboration_knowledge_published_target_idx",
	"755_collaboration_knowledge_target_identity":               "collaboration_knowledge_target_identity_idx",
	"756_collaboration_knowledge_invalidation_id":               "collaboration_knowledge_invalidation_id_idx",
	"757_collaboration_knowledge_scan_cause":                    "collaboration_knowledge_scan_cause_idx",
	"758_collaboration_knowledge_hint_cause":                    "collaboration_knowledge_hint_cause_idx",
	"759_collaboration_knowledge_scan_pending":                  "collaboration_knowledge_scan_pending_idx",
	"760_collaboration_knowledge_hint_pending":                  "collaboration_knowledge_hint_pending_idx",
	"572_issue_handoff_id":                                      "issue_handoff_id_idx",
	"573_collaboration_session_id":                              "collaboration_session_id_idx",
	"574_collaboration_grant_id":                                "collaboration_grant_id_idx",
	"575_collaboration_command_id":                              "collaboration_command_id_idx",
	"576_collaboration_run_id":                                  "collaboration_run_id_idx",
	"577_collaboration_run_event_id":                            "collaboration_run_event_id_idx",
	"578_collaboration_operation_id":                            "collaboration_operation_id_idx",
	"579_collaboration_event_id":                                "collaboration_event_id_idx",
	"580_collaboration_notification_id":                         "collaboration_notification_id_idx",
	"581_collaboration_attachment_id":                           "collaboration_attachment_id_idx",
	"582_collaboration_termination_id":                          "collaboration_termination_id_idx",
	"583_collaboration_runtime_enrollment_id":                   "collaboration_runtime_enrollment_id_idx",
	"584_collaboration_runtime_challenge_id":                    "collaboration_runtime_challenge_id_idx",
	"585_collaboration_execution_gate_id":                       "collaboration_execution_gate_id_idx",
	"586_issue_collaboration_issue":                             "issue_collaboration_issue_idx",
	"587_issue_participant_identity":                            "issue_participant_identity_idx",
	"588_issue_participant_viewer":                              "issue_participant_viewer_idx",
	"589_issue_handoff_history":                                 "issue_handoff_history_idx",
	"590_collaboration_session_issue":                           "collaboration_session_issue_idx",
	"591_collaboration_command_sequence":                        "collaboration_command_sequence_idx",
	"592_collaboration_command_waiting":                         "collaboration_command_waiting_idx",
	"593_collaboration_run_command":                             "collaboration_run_command_idx",
	"594_collaboration_run_task":                                "collaboration_run_task_idx",
	"595_collaboration_run_unsettled":                           "collaboration_run_unsettled_idx",
	"596_collaboration_run_event_producer":                      "collaboration_run_event_producer_idx",
	"597_collaboration_run_event_sequence":                      "collaboration_run_event_sequence_idx",
	"598_collaboration_operation_request":                       "collaboration_operation_request_idx",
	"599_collaboration_event_sequence":                          "collaboration_event_sequence_idx",
	"600_collaboration_event_outbox":                            "collaboration_event_outbox_idx",
	"601_collaboration_notification_recipient_event":            "collaboration_notification_recipient_event_idx",
	"602_collaboration_notification_inbox":                      "collaboration_notification_inbox_idx",
	"603_collaboration_attachment_object":                       "collaboration_attachment_object_idx",
	"604_collaboration_attachment_issue":                        "collaboration_attachment_issue_idx",
	"605_collaboration_attachment_draft":                        "collaboration_attachment_draft_idx",
	"606_collaboration_attachment_reference_identity":           "collaboration_attachment_reference_identity_idx",
	"607_collaboration_attachment_reference_target":             "collaboration_attachment_reference_target_idx",
	"608_collaboration_termination_run":                         "collaboration_termination_run_idx",
	"609_collaboration_termination_token":                       "collaboration_termination_token_idx",
	"610_collaboration_account_fence_user":                      "collaboration_account_fence_user_idx",
	"611_collaboration_runtime_enrollment_active_runtime":       "collaboration_runtime_enrollment_active_runtime_idx",
	"614_collaboration_account_invalidation_credential":         "idx_collaboration_account_invalidation_credential",
	"615_collaboration_account_invalidation_epoch":              "idx_collaboration_account_invalidation_epoch",
	"616_collaboration_account_invalidation_pending":            "idx_collaboration_account_invalidation_pending",
	"619_collaboration_account_invalidation_poll":               "idx_collaboration_account_invalidation_poll",
	"621_collaboration_target_id":                               "idx_collaboration_target_id",
	"622_collaboration_target_identity":                         "idx_collaboration_target_identity",
	"623_collaboration_group_id":                                "idx_collaboration_group_id",
	"624_collaboration_group_command":                           "idx_collaboration_group_command",
	"625_collaboration_group_generation":                        "idx_collaboration_group_generation",
	"626_collaboration_group_unsettled":                         "idx_collaboration_group_unsettled",
	"627_collaboration_group_session":                           "idx_collaboration_group_session",
	"628_collaboration_command_target_sequence":                 "idx_collaboration_command_target_sequence",
	"629_collaboration_command_input_target":                    "idx_collaboration_command_input_target",
	"630_collaboration_command_target_waiting":                  "idx_collaboration_command_target_waiting",
	"631_collaboration_grant_target_config":                     "idx_collaboration_grant_target_config",
	"632_collaboration_grant_target_resource":                   "idx_collaboration_grant_target_resource",
	"633_collaboration_run_group_step":                          "idx_collaboration_run_group_step",
	"634_collaboration_run_group_settled":                       "idx_collaboration_run_group_settled",
	"635_collaboration_run_parent":                              "idx_collaboration_run_parent",
	"636_collaboration_run_session":                             "idx_collaboration_run_session",
	"637_collaboration_delegation_id":                           "idx_collaboration_delegation_id",
	"638_collaboration_delegation_request":                      "idx_collaboration_delegation_request",
	"639_collaboration_delegation_group":                        "idx_collaboration_delegation_group",
	"640_collaboration_command_session":                         "idx_collaboration_command_session",
	"641_collaboration_run_command":                             "idx_collaboration_run_command",
	"642_collaboration_grant_runtime_target":                    "idx_collaboration_grant_runtime_target",
	"652_collaboration_notification_page":                       "collaboration_notification_page_idx",
	"682_collaboration_channel_id":                              "idx_collaboration_channel_id",
	"683_collaboration_channel_root":                            "idx_collaboration_channel_root",
	"684_collaboration_batch_id":                                "idx_collaboration_batch_id",
	"685_collaboration_batch_sequence":                          "idx_collaboration_batch_sequence",
	"686_collaboration_batch_waiting_target":                    "idx_collaboration_batch_waiting_target",
	"687_collaboration_command_batch":                           "idx_collaboration_command_batch",
	"688_collaboration_group_batch":                             "idx_collaboration_group_batch",
	"689_collaboration_run_batch":                               "idx_collaboration_run_batch",
	"690_collaboration_reservation_run":                         "idx_collaboration_reservation_run",
	"691_collaboration_reservation_agent":                       "idx_collaboration_reservation_agent",
	"692_collaboration_reservation_daemon":                      "idx_collaboration_reservation_daemon",
	"693_collaboration_batch_waiting":                           "idx_collaboration_batch_waiting",
	"694_collaboration_attempt_identity":                        "idx_collaboration_attempt_identity",
	"695_collaboration_business_token":                          "idx_collaboration_business_token",
	"696_collaboration_business_attempt":                        "idx_collaboration_business_attempt",
	"700_collaboration_command_channel_sequence":                "idx_collaboration_command_channel_sequence",
	"701_collaboration_command_channel_waiting":                 "idx_collaboration_command_channel_waiting",
	"702_collaboration_group_input_identity":                    "idx_collaboration_group_input_identity",
	"703_collaboration_group_input_command":                     "idx_collaboration_group_input_command",
	"705_collaboration_config_invalidation_id":                  "idx_collaboration_config_invalidation_id",
	"706_collaboration_config_invalidation_resource":            "idx_collaboration_config_invalidation_resource",
	"707_collaboration_config_invalidation_poll":                "idx_collaboration_config_invalidation_poll",
	"708_collaboration_group_command_history":                   "idx_collaboration_group_command_history",
	"714_collaboration_switch_proposal_id":                      "idx_collaboration_switch_proposal_id",
	"715_collaboration_switch_consent_resource":                 "idx_collaboration_switch_consent_resource",
	"716_collaboration_switch_proposal_target":                  "idx_collaboration_switch_proposal_target",
	"718_collaboration_group_dependency_input":                  "idx_collaboration_group_dependency_input",
	"720_collaboration_comment_delegation_identity":             "idx_collaboration_delegation_comment_member",
	"721_collaboration_queued_continuation":                     "idx_collaboration_queued_continuation",
	"726_collaboration_leader_turn_identity":                    "idx_collaboration_run_leader_turn",
	"728_collaboration_attachment_upload_request":               "collaboration_attachment_upload_request_idx",
	"731_collaboration_runtime_scan_cursor_identity":            "idx_collaboration_runtime_scan_cursor_identity",
	"733_collaboration_resource_offer_id":                       "idx_collaboration_resource_offer_id",
	"734_collaboration_resource_offer_issue_history":            "idx_collaboration_resource_offer_issue_history",
	"736_collaboration_command_history":                         "collaboration_command_history_idx",
	"740_collaboration_memory_version_id":                       "idx_collaboration_memory_version_id",
	"741_collaboration_memory_version_issue":                    "idx_collaboration_memory_version_issue",
	"742_collaboration_memory_version_run_request":              "idx_collaboration_memory_version_run_request",
	"569_platform_admin_initialization_org":                     "platform_admin_initialization_org_uidx",
	"570_platform_admin_initialization_singleton":               "platform_admin_initialization_singleton_uidx",
	"551_iteration_settings_workspace":                          "iteration_settings_workspace",
	"552_iteration_id":                                          "iteration_id",
	"553_iteration_single_active":                               "iteration_single_active",
	"554_iteration_workspace_status_date":                       "iteration_workspace_status_date",
	"555_iteration_issue_current":                               "iteration_issue_current",
	"556_iteration_participation_identity":                      "iteration_participation_identity",
	"557_iteration_participation_issue":                         "iteration_participation_issue",
	"558_iteration_event_id":                                    "iteration_event_id",
	"559_iteration_event_sequence":                              "iteration_event_sequence",
	"560_iteration_snapshot_identity":                           "iteration_snapshot_identity",
	"561_iteration_operation_id":                                "iteration_operation_id",
	"562_iteration_operation_request":                           "iteration_operation_request",
	"563_iteration_notification_id":                             "iteration_notification_id",
	"564_iteration_notification_operation":                      "iteration_notification_operation",
	"565_iteration_notification_due":                            "iteration_notification_due",
	"566_iteration_notification_day":                            "iteration_notification_day",
	"537_project_state_change_id":                               "project_state_change_id",
	"538_project_state_change_revision":                         "project_state_change_revision",
	"539_project_update_id":                                     "project_update_id",
	"540_project_update_timeline":                               "project_update_timeline",
	"541_project_update_revision_id":                            "project_update_revision_id",
	"542_project_update_revision_version":                       "project_update_revision_version",
	"543_project_update_request_identity":                       "project_update_request_identity",
	"544_project_update_notification_id":                        "project_update_notification_id",
	"545_project_update_notification_recipient":                 "project_update_notification_recipient",
	"546_project_update_notification_pending":                   "project_update_notification_pending",
	"547_project_update_request_project":                        "project_update_request_project",
	"548_project_update_revision_project":                       "project_update_revision_project",
	"549_project_update_notification_project":                   "project_update_notification_project",
	"514_triage_settings_workspace":                             "triage_settings_workspace",
	"515_issue_triage_issue":                                    "issue_triage_issue",
	"516_triage_intake_identity":                                "triage_intake_identity",
	"517_triage_action_id":                                      "triage_action_id",
	"518_triage_action_request":                                 "triage_action_request",
	"519_triage_import_batch_id":                                "triage_import_batch_id",
	"520_triage_import_batch_request":                           "triage_import_batch_request",
	"521_triage_import_row_identity":                            "triage_import_row_identity",
	"522_triage_notification_id":                                "triage_notification_id",
	"523_triage_notification_event":                             "triage_notification_event",
	"524_issue_admission_workspace":                             "issue_admission_workspace",
	"525_issue_triage_queue":                                    "issue_triage_queue",
	"526_issue_triage_snooze":                                   "issue_triage_snooze",
	"527_triage_action_history":                                 "triage_action_history",
	"528_triage_action_issue":                                   "triage_action_issue",
	"529_triage_import_external":                                "triage_import_external",
	"530_triage_notification_due":                               "triage_notification_due",
	"531_triage_import_batch_workspace":                         "triage_import_batch_workspace",
	"532_triage_import_row_workspace":                           "triage_import_row_workspace",
	"533_triage_intake_issue":                                   "triage_intake_issue",
	"534_triage_notification_workspace":                         "triage_notification_workspace",
	"478_installation_id_unique":                                "managed_installation_id_uidx",
	"479_installation_key_unique":                               "managed_installation_key_uidx",
	"480_installation_scope_page":                               "managed_installation_scope_page_idx",
	"481_installation_user_unique":                              "installation_user_uidx",
	"482_installation_binding_id_unique":                        "installation_binding_id_uidx",
	"483_installation_binding_active_unique":                    "installation_binding_active_uidx",
	"484_installation_binding_scope":                            "installation_binding_scope_idx",
	"485_installation_challenge_id_unique":                      "installation_challenge_id_uidx",
	"486_installation_challenge_nonce_unique":                   "installation_challenge_nonce_uidx",
	"487_installation_challenge_expiry":                         "installation_challenge_expiry_idx",
	"488_installation_report_unique":                            "installation_report_uidx",
	"489_admin_task_page":                                       "admin_task_page_idx",
	"490_admin_issue_page":                                      "admin_issue_page_idx",
	"491_admin_task_runtime_page":                               "admin_task_runtime_page_idx",
	"492_admin_audit_operation_phase":                           "admin_audit_operation_phase_uidx",
	"495_admin_cancel_root_lookup":                              "admin_cancel_root_lookup_idx",
	"496_admin_operation_followers":                             "admin_operation_followers_idx",
	"497_admin_operation_due":                                   "admin_operation_due_idx",
	"498_admin_operation_installation_time":                     "admin_operation_installation_time_idx",
	"510_admin_execution_finished_page":                         "admin_execution_finished_page_idx",
	"511_admin_alert_latest_episode":                            "admin_alert_latest_episode_idx",
	"501_admin_alert_id_unique":                                 "admin_alert_id_uidx",
	"502_admin_alert_active_fingerprint":                        "admin_alert_active_fingerprint_uidx",
	"503_admin_alert_status_page":                               "admin_alert_status_page_idx",
	"504_admin_alert_condition_recovery":                        "admin_alert_condition_recovery_idx",
	"505_admin_alert_detector_scope":                            "admin_alert_detector_scope_uidx",
	"506_admin_alert_failure_scan":                              "admin_alert_failure_scan_idx",
	"507_admin_alert_queue_scan":                                "admin_alert_queue_scan_idx",
	"508_admin_alert_inflight_installation":                     "admin_alert_inflight_installation_idx",
	"466_organization_id_unique":                                "organization_id_uidx",
	"467_organization_internal_unique":                          "organization_internal_uidx",
	"468_organization_workspace_unique":                         "organization_workspace_uidx",
	"469_platform_role_user_unique":                             "platform_role_user_uidx",
	"470_admin_operation_id_unique":                             "admin_operation_id_uidx",
	"471_admin_operation_actor_key_unique":                      "admin_operation_actor_key_uidx",
	"472_admin_audit_id_unique":                                 "admin_audit_id_uidx",
	"473_admin_audit_scope_time":                                "admin_audit_scope_time_idx",
	"474_organization_workspace_scope":                          "organization_workspace_scope_idx",
	"463_password_user_unique":                                  "user_password_credential_user_uidx",
	"464_password_username_unique":                              "user_password_credential_username_uidx",
	"035_task_queue_issue_id_index":                             "idx_agent_task_queue_issue_id",
	"067_task_queue_claim_candidate_index":                      "idx_agent_task_queue_claim_candidates",
	"074_task_usage_updated_at_index":                           "idx_task_usage_updated_at",
	"075_task_usage_created_at_index":                           "idx_task_usage_created_at",
	"078_task_usage_created_at_legacy_index":                    "idx_task_usage_created_at_legacy",
	"080_agent_task_queue_queued_index":                         "idx_agent_task_queue_queued_created_at",
	"106_member_user_workspace_index":                           "idx_member_user_workspace",
	"114_agent_task_queue_running_started_at_index":             "idx_agent_task_queue_running_started_at",
	"115_agent_runtime_last_seen_at_index":                      "idx_agent_runtime_last_seen_at",
	"119_user_created_at_index":                                 "idx_user_created_at",
	"125_agent_task_queue_dispatched_prepare_index":             "idx_agent_task_queue_dispatched_prepare",
	"135_comment_workspace_index":                               "idx_comment_workspace",
	"138_issue_title_trgm_index":                                "idx_issue_title_trgm",
	"139_issue_description_trgm_index":                          "idx_issue_description_trgm",
	"140_comment_content_trgm_index":                            "idx_comment_content_trgm",
	"141_project_title_trgm_index":                              "idx_project_title_trgm",
	"142_project_description_trgm_index":                        "idx_project_description_trgm",
	"143_agent_task_queue_chat_pending_v2":                      "idx_agent_task_queue_chat_pending_v2",
	"153_chat_pinned_agent_user_ws_index":                       "idx_chat_pinned_agent_user_ws",
	"156_chat_session_pinned_index":                             "idx_chat_session_pinned",
	"160_chat_message_input_owner_index":                        "idx_chat_message_input_owner",
	"165_attachment_task_id_index":                              "idx_attachment_task",
	"167_resource_label_namespace_index":                        "issue_label_workspace_type_name_lower_idx",
	"168_resource_label_type_index":                             "issue_label_workspace_type_idx",
	"169_agent_label_lookup_index":                              "agent_to_label_label_idx",
	"170_skill_label_lookup_index":                              "skill_to_label_label_idx",
	"172_agent_system_identity_index":                           "agent_system_identity_unique",
	"177_autopilot_run_webhook_delivery_index":                  "uq_autopilot_run_webhook_delivery",
	"178_webhook_delivery_queue_index":                          "idx_webhook_delivery_queue",
	"181_task_chat_finalize_deferred_index":                     "idx_task_chat_finalize_deferred",
	"183_chat_draft_restore_index":                              "idx_chat_draft_restore_session",
	"187_autopilot_rule_version_index":                          "idx_autopilot_rule_version_active",
	"192_issue_properties_gin_index":                            "idx_issue_properties_gin",
	"194_issue_property_workspace_name_index":                   "idx_issue_property_ws_name",
	"195_issue_property_workspace_index":                        "idx_issue_property_workspace",
	"200_inbox_archived_listing_index":                          "idx_inbox_recipient_archived_created",
	"201_inbox_active_by_issue_index":                           "idx_inbox_active_by_issue",
	"203_issue_workspace_assignee_index":                        "idx_issue_workspace_assignee",
	"204_issue_workspace_parent_index":                          "idx_issue_workspace_parent",
	"205_issue_workspace_position_index":                        "idx_issue_workspace_position",
	"208_client_usage_daily_unique_index":                       "client_usage_daily_identity_date_uidx",
	"210_client_usage_daily_query_index":                        "client_usage_daily_activity_client_user_idx",
	"211_client_usage_daily_workspace_index":                    "client_usage_daily_workspace_idx",
	"215_chat_session_project_index":                            "idx_chat_session_project",
	"217_vcs_connection_workspace_index":                        "idx_vcs_connection_workspace",
	"218_vcs_pull_request_workspace_index":                      "idx_vcs_pull_request_workspace",
	"219_vcs_pull_request_connection_index":                     "idx_vcs_pull_request_connection",
	"220_issue_vcs_pull_request_pr_index":                       "idx_issue_vcs_pull_request_pr",
	"221_vcs_commit_status_lookup_index":                        "idx_vcs_commit_status_lookup",
	"223_github_pr_check_run_pr_ordinal_index":                  "github_pull_request_check_run_pr_ordinal_idx",
	"228_channel_media_pending_object_key_index":                "channel_media_pending_object_storage_key_uidx",
	"230_channel_media_pending_object_claim_index":              "idx_channel_media_pending_object_claim",
	"231_agent_task_queue_terminal_completed_at_index":          "idx_agent_task_queue_terminal_completed_at",
	"232_channel_media_pending_object_due_index":                "idx_channel_media_pending_object_due",
	"233_agent_task_queue_agent_terminal_latest_index":          "idx_agent_task_queue_agent_terminal_latest",
	"238_quick_action_workspace_index":                          "idx_quick_action_workspace_status_usage",
	"241_comment_parent_lookup_index":                           "idx_comment_workspace_issue_parent",
	"244_issue_dependency_issue_index":                          "idx_issue_dependency_issue_id",
	"245_issue_dependency_depends_on_index":                     "idx_issue_dependency_depends_on_issue_id",
	"246_inbox_item_issue_index":                                "idx_inbox_item_issue_id",
	"247_comment_parent_index":                                  "idx_comment_parent_id",
	"248_agent_task_trigger_comment_index":                      "idx_agent_task_queue_trigger_comment_id",
	"255_agent_task_queue_chat_pending_deferred_v3":             "idx_agent_task_queue_chat_pending_v3",
	"257_agent_task_queue_channel_media_pending_unique_v2":      "idx_one_pending_task_per_issue_agent_v2",
	"261_agent_task_queue_terminal_completed_at_v2":             "idx_agent_task_queue_terminal_completed_at_v2",
	"266_issue_view_owner_index":                                "idx_issue_view_owner",
	"267_issue_view_shared_index":                               "idx_issue_view_shared",
	"273_agent_task_queue_runtime_id_index":                     "idx_agent_task_queue_runtime_id",
	"274_task_token_workspace_id_index":                         "idx_task_token_workspace_id",
	"275_task_token_agent_id_index":                             "idx_task_token_agent_id",
	"276_chat_draft_restore_task_id_index":                      "idx_chat_draft_restore_task_id",
	"277_autopilot_run_task_id_index":                           "idx_autopilot_run_task_id",
	"278_agent_task_queue_agent_id_keyset_index":                "idx_agent_task_queue_agent_id_keyset",
	"279_agent_task_queue_issue_id_keyset_index":                "idx_agent_task_queue_issue_id_keyset",
	"281_agent_workspace_id_keyset_index":                       "idx_agent_workspace_id_keyset",
	"282_issue_workspace_id_keyset_index":                       "idx_issue_workspace_id_keyset",
	"283_agent_runtime_workspace_id_keyset_index":               "idx_agent_runtime_workspace_id_keyset",
	"286_plugin_identity_key_index":                             "idx_plugin_identity_key",
	"287_plugin_release_version_index":                          "idx_plugin_release_version",
	"288_plugin_installation_workspace_plugin_index":            "idx_plugin_installation_workspace_plugin_active",
	"289_plugin_contribution_key_index":                         "idx_plugin_contribution_release_key",
	"290_plugin_contribution_ordinal_index":                     "idx_plugin_contribution_release_ordinal",
	"291_plugin_grant_revision_index":                           "idx_plugin_grant_revision",
	"292_plugin_binding_revision_index":                         "idx_plugin_binding_revision",
	"293_plugin_installation_workspace_index":                   "idx_plugin_installation_workspace",
	"295_plugin_artifact_file_index":                            "idx_plugin_artifact_file_release_path",
	"296_plugin_snapshot_revision_index":                        "idx_plugin_snapshot_workspace_revision",
	"297_plugin_execution_task_index":                           "idx_plugin_execution_manifest_task",
	"298_plugin_health_index":                                   "idx_plugin_health_installation_observed",
	"299_agent_task_plugin_manifest_index":                      "idx_agent_task_plugin_execution_manifest",
	"305_dingtalk_group_route_installation_conversation_unique": "idx_dingtalk_group_route_installation_conversation",
	"306_dingtalk_group_route_workspace_index":                  "idx_dingtalk_group_route_workspace",
	"307_dingtalk_group_route_id_unique":                        "idx_dingtalk_group_route_id_unique",
	"384_create_dingtalk_group_presence_identity_index":         "idx_dingtalk_group_presence_installation_conversation",
	"385_create_dingtalk_group_presence_activity_index":         "idx_dingtalk_group_presence_workspace_activity",
	"388_create_dingtalk_bot_identity_installation_index":       "idx_dingtalk_bot_identity_installation",
	"309_agent_runtime_id_index":                                "idx_agent_runtime_id",
	"311_plugin_identity_scoped_key_index":                      "idx_plugin_identity_scoped_key",
	"316_workspace_mcp_server_name_unique":                      "idx_workspace_mcp_server_workspace_name",
	"317_agent_mcp_server_server_index":                         "idx_agent_mcp_server_server",
	"320_plugin_installation_config_revision_index":             "idx_plugin_installation_config_contribution_revision",
	"321_plugin_installation_config_workspace_index":            "idx_plugin_installation_config_workspace",
	"322_plugin_remote_mcp_secret_revision_index":               "idx_plugin_remote_mcp_secret_revision",
	"323_plugin_remote_mcp_secret_workspace_index":              "idx_plugin_remote_mcp_secret_workspace",
	"324_plugin_remote_mcp_one_active_secret_index":             "idx_plugin_remote_mcp_one_active_secret",
	"326_plugin_remote_mcp_oauth_state_expiry_index":            "plugin_remote_mcp_oauth_state_expiry_idx",
	"328_workspace_share_link_id_uidx":                          "workspace_share_link_pkey_uidx",
	"330_workspace_share_link_active_ws_uidx":                   "workspace_share_link_active_ws_uidx",
	"331_workspace_share_link_code_uidx":                        "workspace_share_link_code_uidx",
	"333_issue_status_pkey_index":                               "issue_status_pkey_uidx",
	"335_issue_status_workspace_key_index":                      "idx_issue_status_workspace_key",
	"336_issue_status_workspace_name_index":                     "idx_issue_status_workspace_name_active",
	"343_comment_delegated_failure_pending_index":               "idx_comment_delegated_failure_pending",
	"345_plugin_installation_workspace_key_index":               "idx_plugin_installation_workspace_key",
	"346_plugin_storage_scope_key_index":                        "idx_plugin_storage_scope_key",
	"347_plugin_secret_installation_key_index":                  "idx_plugin_secret_installation_key",
	"349_agent_task_queue_chat_terminal_resume_index":           "idx_agent_task_queue_chat_terminal_resume",
	"350_agent_task_queue_chat_retired_session_index":           "idx_agent_task_queue_chat_retired_session",
	"353_autopilot_quota_period_scope_index":                    "uq_autopilot_quota_period_scope",
	"354_autopilot_quota_reservation_id_index":                  "autopilot_quota_reservation_pkey_uidx",
	"355_autopilot_quota_reservation_key_index":                 "uq_autopilot_quota_reservation_key",
	"356_autopilot_run_quota_reservation_index":                 "uq_autopilot_run_quota_reservation",
	"357_webhook_delivery_replay_idempotency_index":             "uq_webhook_delivery_replay_idempotency",
	"358_autopilot_quota_reservation_state_index":               "idx_autopilot_quota_reservation_state",
	"361_issue_last_activity_index":                             "idx_issue_workspace_last_activity",
	"363_plugin_invocation_installation_index":                  "idx_plugin_invocation_installation_created",
	"364_plugin_invocation_created_at_index":                    "idx_plugin_invocation_created_at",
	"378_channel_chat_context_generation_key":                   "channel_chat_context_generation_session_revision_idx",
	"390_agent_task_queue_dispatched_reclaim_v2_index":          "idx_agent_task_queue_dispatched_reclaim_v2",
	"393_plugin_package_workspace_key_index":                    "idx_plugin_package_workspace_key",
	"394_plugin_package_version_unique_index":                   "idx_plugin_package_version_unique",
	"395_plugin_package_version_package_index":                  "idx_plugin_package_version_package",
	"396_plugin_package_file_path_index":                        "idx_plugin_package_file_path",
	"397_plugin_installation_package_version_index":             "idx_plugin_installation_package_version",
	"398_issue_workspace_status_position_index":                 "idx_issue_workspace_status_position",
	"400_plugin_hook_schedule_installation_key_index":           "idx_plugin_hook_schedule_installation_key",
	"401_plugin_hook_schedule_enabled_index":                    "idx_plugin_hook_schedule_enabled",
	"408_issue_source_context_id_index":                         "idx_issue_source_context_id",
	"409_issue_source_context_issue_index":                      "idx_issue_source_context_issue",
	"410_issue_source_context_origin_task_index":                "idx_issue_source_context_origin_task",
	"411_attachment_source_context_index":                       "idx_attachment_source_context",
	"412_issue_source_context_object_intent_key_index":          "idx_issue_source_context_object_intent_key",
	"413_issue_source_context_object_intent_due_index":          "idx_issue_source_context_object_intent_due",
	"414_issue_source_context_object_intent_context_index":      "idx_issue_source_context_object_intent_context",
	"416_seat_capacity_operation_token_index":                   "idx_seat_capacity_outbox_operation_token",
	"418_seat_capacity_due_index":                               "idx_seat_capacity_outbox_due",
	"419_seat_capacity_share_join_index":                        "idx_seat_capacity_outbox_share_join",
	"421_channel_chat_active_route_index":                       "idx_channel_chat_session_binding_active_route",
	"423_channel_task_delivery_pkey_index":                      "channel_task_delivery_pkey",
	"426_channel_outbound_message_id_index":                     "idx_channel_outbound_message_id",
	"428_channel_task_delivery_binding_index":                   "idx_channel_task_delivery_binding",
	"429_channel_task_delivery_installation_index":              "idx_channel_task_delivery_installation",
	"430_channel_outbound_message_binding_index":                "idx_channel_outbound_message_binding_route",
	"438_agent_runtime_online_last_seen_index":                  "idx_agent_runtime_online_last_seen",
	"439_agent_runtime_offline_last_seen_index":                 "idx_agent_runtime_offline_last_seen",
	"440_github_pr_head_sha_index":                              "idx_github_pull_request_head_sha",
	"443_issue_project_status_index":                            "idx_issue_project_status",
	"453_agent_approval_request_workspace_index":                "idx_agent_approval_request_workspace",
	"454_agent_approval_request_agent_index":                    "idx_agent_approval_request_agent",
	"806_project_stage_policy_revision":                         "project_stage_policy_revision_idx",
	"807_project_stage_policy_request":                          "project_stage_policy_request_idx",
	"808_collaboration_stage_task_issue":                        "collaboration_stage_task_issue_idx",
	"809_collaboration_stage_role_revision":                     "collaboration_stage_role_revision_idx",
	"810_collaboration_stage_candidate_id":                      "collaboration_stage_candidate_id_idx",
	"811_collaboration_stage_candidate_version":                 "collaboration_stage_candidate_version_idx",
	"812_collaboration_stage_decision_id":                       "collaboration_stage_decision_id_idx",
	"813_collaboration_stage_decision_issue":                    "collaboration_stage_decision_issue_idx",
	"814_collaboration_stage_decision_candidate":                "collaboration_stage_decision_candidate_idx",
	"815_collaboration_stage_decision_accept":                   "collaboration_stage_decision_accept_idx",
	"816_collaboration_stage_child_issue":                       "collaboration_stage_child_issue_idx",
	"817_collaboration_stage_child_root":                        "collaboration_stage_child_root_idx",
	"818_collaboration_stage_child_materialization":             "collaboration_stage_child_materialization_idx",
	"822_collaboration_stage_code_version":                      "collaboration_stage_code_version_idx",
	"823_collaboration_stage_revocation_decision":               "collaboration_stage_revocation_decision_idx",
	"824_collaboration_stage_revocation_id":                     "collaboration_stage_revocation_id_idx",
	"827_collaboration_test_subject_command":                    "collaboration_test_subject_command_idx",
}

// concurrentDownIndexCleanups covers every migration whose down direction
// rebuilds an index with CREATE INDEX CONCURRENTLY. An interrupted rollback
// can leave an INVALID relation behind. IF NOT EXISTS would then silently skip
// the retry, while a bare CREATE would stay wedged on "already exists"; both
// cases need direction-specific cleanup before the rollback can retry safely.
var concurrentDownIndexCleanups = map[string]string{
	"144_drop_agent_task_queue_chat_pending_v1":             "idx_agent_task_queue_chat_pending",
	"171_drop_legacy_label_namespace_index":                 "issue_label_workspace_name_lower_idx",
	"256_drop_agent_task_queue_chat_pending_v2":             "idx_agent_task_queue_chat_pending_v2",
	"258_drop_pending_issue_agent_v1":                       "idx_one_pending_task_per_issue_agent",
	"262_drop_agent_task_queue_terminal_completed_at_v1":    "idx_agent_task_queue_terminal_completed_at",
	"422_channel_chat_route_history":                        "channel_chat_session_binding_installation_id_channel_chat_i_key",
	"300_drop_redundant_issue_workspace_number_index":       "idx_issue_workspace_number",
	"301_drop_redundant_sys_cron_job_plan_index":            "idx_sys_cron_exec_job_plan",
	"302_drop_redundant_channel_chat_session_binding_index": "idx_channel_chat_session_binding_session",
	"303_drop_redundant_lark_chat_session_binding_index":    "idx_lark_chat_session_binding_session",
	"312_drop_global_plugin_identity_key_index":             "idx_plugin_identity_key",
	"371_comment_content_search_index_strategy":             "idx_comment_content_trgm",
	"375_drop_issue_last_activity_index":                    "idx_issue_workspace_last_activity",
	"391_drop_agent_task_queue_dispatched_prepare_index":    "idx_agent_task_queue_dispatched_prepare",
	"437_drop_agent_runtime_last_seen_at_index":             "idx_agent_runtime_last_seen_at",
}

var preMigrationHooks = func() map[string]preMigrationHook {
	hooks := map[string]preMigrationHook{
		"103_drop_legacy_daily_rollups":                         runTaskUsageHourlyHook,
		"198_agent_task_attribution_strict_constraint_validate": runAttributionStrictHook,
		"431_chat_explicit_origin_backfill":                     runChatOriginBackfillHook,
		"928_backfill_visual_architecture_role_skill":           runVisualArchitectureRoleSkillBackfillHook,
	}
	for version, index := range concurrentIndexCleanups {
		hooks[version] = cleanupInvalidConcurrentIndexHook(index)
	}
	return hooks
}()

var preRollbackHooks = func() map[string]preMigrationHook {
	hooks := make(map[string]preMigrationHook, len(concurrentDownIndexCleanups)+len(sourceContextMigrationVersions)+1)
	for version, index := range concurrentDownIndexCleanups {
		hooks[version] = cleanupInvalidConcurrentIndexHook(index)
	}
	// Source-context indexes are split into one-statement concurrent
	// migrations. Register the guard on every step so a rollback from any
	// partially applied version fails before dropping its first live index.
	for _, version := range sourceContextMigrationVersions {
		hooks[version] = ensureSourceContextRollbackSafe
	}
	// Refuse at the first index step, before dropping live group/source
	// uniqueness, rather than waiting until the table's down migration.
	for _, version := range []string{"886_inbox_snooze", "887_inbox_snooze_identity", "888_inbox_snooze_due", "889_inbox_critical_source_identity"} {
		hooks[version] = ensureInboxSnoozeRollbackSafe
	}
	hooks["909_inbox_pinning"] = ensureInboxPinRollbackSafe
	hooks["917_template_upgrade_identity"] = ensureTemplateUpgradeRollbackSafe
	hooks["430_channel_outbound_message_binding_index"] = refuseChannelChatRouteHistoryRollback
	return hooks
}()

var sourceContextMigrationVersions = []string{
	"407_issue_source_context",
	"408_issue_source_context_id_index",
	"409_issue_source_context_issue_index",
	"410_issue_source_context_origin_task_index",
	"411_attachment_source_context_index",
	"412_issue_source_context_object_intent_key_index",
	"413_issue_source_context_object_intent_due_index",
	"414_issue_source_context_object_intent_context_index",
}

type rowQuerier interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}

func refuseChannelChatRouteHistoryRollback(ctx context.Context, pool *pgxpool.Pool) error {
	return refuseChannelChatRouteHistoryRollbackWith(ctx, pool)
}

func runChatOriginBackfillHook(ctx context.Context, pool *pgxpool.Pool) error {
	_, err := chatoriginbackfill.Hook(ctx, pool, chatoriginbackfill.HookOptions{})
	return err
}

func runVisualArchitectureRoleSkillBackfillHook(ctx context.Context, pool *pgxpool.Pool) error {
	_, err := roleskillbackfill.BackfillVisualArchitecture(ctx, pool, roleskillbackfill.Options{})
	return err
}

func refuseChannelChatRouteHistoryRollbackWith(ctx context.Context, query rowQuerier) error {
	var channelChatRouteStateExists bool
	if err := query.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM channel_chat_session_binding AS binding
			LEFT JOIN chat_session AS session ON session.id = binding.chat_session_id
			WHERE binding.retired_at IS NOT NULL
			   OR session.explicitly_created_at IS NOT NULL
		)
	`).Scan(&channelChatRouteStateExists); err != nil {
		return fmt.Errorf("check channel chat route state: %w", err)
	}
	if channelChatRouteStateExists {
		return errors.New("cannot roll back channel chat routes after /new has created a channel Chat")
	}
	return nil
}

var upMigrationConditions = map[string]migrationCondition{
	// Fresh databases that successfully built the CJK-friendly bigram index do
	// not need to build the trigram fallback only to remove it at migration 371.
	"140_comment_content_trgm_index": whenIndexNotUsable(commentContentBigramIndex),
	// Existing pg_bigm deployments already have both indexes. Remove the
	// fallback only after proving the preferred index has the exact usable shape;
	// pg_bigm-less self-hosted databases keep trgm and record 371 as a no-op.
	"371_comment_content_search_index_strategy": whenIndexUsable(commentContentBigramIndex),
}

func hooksForDirection(direction string) map[string]preMigrationHook {
	switch direction {
	case "up":
		return preMigrationHooks
	case "down":
		return preRollbackHooks
	default:
		return nil
	}
}

func ensureSourceContextRollbackSafe(ctx context.Context, pool *pgxpool.Pool) error {
	var dataExists bool
	if err := pool.QueryRow(ctx, `
		SELECT EXISTS (SELECT 1 FROM issue_source_context)
		    OR EXISTS (SELECT 1 FROM attachment WHERE source_context_id IS NOT NULL)
		    OR EXISTS (SELECT 1 FROM issue_source_context_object_intent)
	`).Scan(&dataExists); err != nil {
		return fmt.Errorf("inspect source-context rollback ownership: %w", err)
	}
	if dataExists {
		return errors.New("cannot roll back issue source context while captured data or stored objects still exist; remove source-context captures and their stored objects through application cleanup, then retry")
	}
	return nil
}

func ensureInboxSnoozeRollbackSafe(ctx context.Context, pool *pgxpool.Pool) error {
	var retained bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM inbox_snooze WHERE snoozed_until IS NOT NULL)`).Scan(&retained); err != nil {
		return fmt.Errorf("inspect inbox snooze rollback state: %w", err)
	}
	if retained {
		return errors.New("restore retained inbox snoozes before rollback")
	}
	return nil
}

func ensureTemplateUpgradeRollbackSafe(ctx context.Context, pool *pgxpool.Pool) error {
	var retained bool
	if err := pool.QueryRow(ctx, "SELECT EXISTS(SELECT 1 FROM template_upgrade)").Scan(&retained); err != nil {
		return fmt.Errorf("inspect template upgrade history: %w", err)
	}
	if retained {
		return errors.New("preserve template upgrade history before rollback")
	}
	return nil
}

func ensureInboxPinRollbackSafe(ctx context.Context, pool *pgxpool.Pool) error {
	var retained bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM inbox_snooze WHERE pinned_at IS NOT NULL)`).Scan(&retained); err != nil {
		return fmt.Errorf("inspect inbox pin rollback state: %w", err)
	}
	if retained {
		return errors.New("unpin retained inbox groups before rollback")
	}
	return nil
}

func conditionsForDirection(direction string) map[string]migrationCondition {
	if direction == "up" {
		return upMigrationConditions
	}
	// Rollbacks intentionally ignore environment gates: they restore the
	// portable pre-migration schema regardless of which up SQL actually ran.
	return nil
}

func whenIndexUsable(requirement usableIndexRequirement) migrationCondition {
	return func(ctx context.Context, conn *pgxpool.Conn) (bool, string, error) {
		usable, err := indexIsUsable(ctx, conn, requirement)
		if err != nil {
			return false, "", err
		}
		if !usable {
			return false, fmt.Sprintf("preferred index %s is unavailable or unusable", requirement.IndexRegclass), nil
		}
		return true, "", nil
	}
}

func whenIndexNotUsable(requirement usableIndexRequirement) migrationCondition {
	return func(ctx context.Context, conn *pgxpool.Conn) (bool, string, error) {
		usable, err := indexIsUsable(ctx, conn, requirement)
		if err != nil {
			return false, "", err
		}
		if usable {
			return false, fmt.Sprintf("preferred index %s is ready", requirement.IndexRegclass), nil
		}
		return true, "", nil
	}
}

// indexIsUsable fails closed: every property needed by the search query must
// match before a fallback index may be skipped or removed. In particular, the
// preferred relation must be a live, ready, valid, non-partial GIN expression
// index owned by the expected extension. A same-named stale or drifted index is
// treated as unusable, preserving the fallback.
func indexIsUsable(ctx context.Context, conn *pgxpool.Conn, requirement usableIndexRequirement) (bool, error) {
	var usable bool
	err := conn.QueryRow(ctx, `
		SELECT COALESCE(
			idx.relkind = 'i'
			AND i.indisvalid
			AND i.indisready
			AND i.indislive
			AND NOT i.indisunique
			AND i.indpred IS NULL
			AND i.indexprs IS NOT NULL
			AND i.indrelid = to_regclass($2)
			AND i.indnkeyatts = 1
			AND i.indnatts = 1
			AND am.amname = $3
			AND opc.opcname = $4
			AND pg_get_indexdef(i.indexrelid, 1, FALSE) = $5
			AND EXISTS (
				SELECT 1
				FROM pg_depend dep
				JOIN pg_extension ext ON ext.oid = dep.refobjid
				WHERE dep.classid = 'pg_opclass'::regclass
				  AND dep.objid = opc.oid
				  AND dep.refclassid = 'pg_extension'::regclass
				  AND dep.deptype = 'e'
				  AND ext.extname = $6
			),
			FALSE
		)
		FROM pg_class idx
		LEFT JOIN pg_index i ON i.indexrelid = idx.oid
		LEFT JOIN pg_am am ON am.oid = idx.relam
		-- pg_index.indclass is an int2vector, whose subscripts start at zero.
		LEFT JOIN pg_opclass opc ON opc.oid = i.indclass[0]
		WHERE idx.oid = to_regclass($1)
	`,
		requirement.IndexRegclass,
		requirement.TableRegclass,
		requirement.AccessMethod,
		requirement.OperatorClass,
		requirement.Expression,
		requirement.Extension,
	).Scan(&usable)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("inspect preferred index %q: %w", requirement.IndexRegclass, err)
	}
	return usable, nil
}

// cleanupInvalidConcurrentIndexHook removes an INVALID index left by an
// interrupted or failed CREATE INDEX CONCURRENTLY before the migration retries.
// Without this guard, CREATE INDEX ... IF NOT EXISTS would treat the leftover
// relation as success and allow a later migration to drop the still-valid old
// index. Non-index relations fail closed instead of being dropped implicitly.
func cleanupInvalidConcurrentIndexHook(indexRegclass string) preMigrationHook {
	return func(ctx context.Context, pool *pgxpool.Pool) error {
		var schemaName, relationName string
		var isIndex, isValid bool
		err := pool.QueryRow(ctx, `
			SELECT n.nspname, c.relname, c.relkind = 'i', COALESCE(i.indisvalid, FALSE)
			FROM pg_class c
			JOIN pg_namespace n ON n.oid = c.relnamespace
			LEFT JOIN pg_index i ON i.indexrelid = c.oid
			WHERE c.oid = to_regclass($1)
		`, indexRegclass).Scan(&schemaName, &relationName, &isIndex, &isValid)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return fmt.Errorf("inspect concurrent index %q: %w", indexRegclass, err)
		}
		if !isIndex {
			return fmt.Errorf("relation %q exists but is not an index", indexRegclass)
		}
		if isValid {
			return nil
		}

		qualifiedName := pgx.Identifier{schemaName, relationName}.Sanitize()
		if _, err := pool.Exec(ctx, "DROP INDEX CONCURRENTLY IF EXISTS "+qualifiedName); err != nil {
			return fmt.Errorf("drop invalid concurrent index %s: %w", qualifiedName, err)
		}
		slog.Warn("removed invalid index before migration retry", "index", qualifiedName)
		return nil
	}
}

func runTaskUsageHourlyHook(ctx context.Context, pool *pgxpool.Pool) error {
	res, err := taskusagebackfill.Hook(ctx, pool, taskusagebackfill.HookOptions{})
	if err != nil {
		return fmt.Errorf("task_usage_hourly pre-103 hook: %w", err)
	}
	if res.Skipped != "" {
		slog.Info("task_usage hourly rollup hook: skipped",
			"reason", res.Skipped,
			"watermark_stamped", res.WatermarkStamped)
		return nil
	}
	slog.Info("task_usage hourly rollup hook: backfill complete",
		"slices", res.SlicesProcessed,
		"rows_touched", res.RowsTouched,
		"from", res.From.Format("2006-01-02T15:04:05Z07:00"),
		"to", res.To.Format("2006-01-02T15:04:05Z07:00"))
	return nil
}

// runAttributionStrictHook backfills accountable_user_id from
// originator_user_id before migration 198 validates the strict attribution
// constraint, so self-hosted upgrades that never ran the out-of-band
// backfill recover automatically (GH #5544 / MUL-4897).
func runAttributionStrictHook(ctx context.Context, pool *pgxpool.Pool) error {
	res, err := attributionbackfill.Hook(ctx, pool, attributionbackfill.HookOptions{})
	if err != nil {
		return fmt.Errorf("attribution strict-constraint pre-198 hook: %w", err)
	}
	slog.Info("attribution backfill hook: complete",
		"rows_backfilled", res.RowsBackfilled,
		"batches", res.Batches,
		"mismatch_normalized", res.MismatchNormalized)
	return nil
}

// migrationAdvisoryLockKey is the int64 identifier used with Postgres
// pg_advisory_lock to serialize the migration loop across concurrent
// runners (multi-replica backend Deployment, scale-up, or a manual
// `migrate up` overlapping with pod startup). The exact value is
// arbitrary — it just needs to be stable across every process that runs
// migrations against the same database. See GitHub multica-ai/multica#3647.
const migrationAdvisoryLockKey int64 = 7244554146635925501

// defaultSchemaMigrationsTable is the unqualified name of the bookkeeping
// table that tracks which migrations have been applied. Tests override
// this so a concurrent-race harness can run against the same shared
// Postgres without colliding with the production table.
const defaultSchemaMigrationsTable = "schema_migrations"

// runOptions carries everything runMigrations needs that is not the
// pool itself. Tests use it to inject a hermetic migrations directory,
// a unique per-test bookkeeping table, and a unique advisory-lock key
// that doesn't collide with any other migration runner sharing the same
// Postgres instance.
type runOptions struct {
	// Direction is "up" or "down".
	Direction string
	// Files is the ordered list of .sql files to apply. Production callers
	// pass migrations.Files(direction); tests pass a curated set written
	// to a t.TempDir().
	Files []string
	// SchemaMigrationsTable is the bookkeeping table to read/write.
	// May be schema-qualified (e.g. "migrate_test_xyz.schema_migrations").
	// Empty means defaultSchemaMigrationsTable.
	SchemaMigrationsTable string
	// AdvisoryLockKey is the int64 used with pg_advisory_lock. Zero means
	// migrationAdvisoryLockKey. Tests pass a unique key per run so
	// concurrent test workers do not block on the production migration
	// runner if it happens to share the database.
	AdvisoryLockKey int64
	// Hooks maps migration version → pre-migration hook. The hook
	// receives the pool (not the loop's pinned conn) so it can take
	// its own session-level locks. nil or missing entries mean "no
	// hook" and the migration runs straight through. Production main()
	// passes the direction-specific hook map; tests leave this nil unless they
	// exercise a hook.
	Hooks map[string]preMigrationHook
	// Conditions maps migration version → a read-only gate that decides
	// whether the SQL file should execute. A false result still advances the
	// migration ledger, allowing later migrations to run in environments where
	// this version's DDL is intentionally unnecessary.
	Conditions map[string]migrationCondition
}

func newMigrationPool(ctx context.Context, databaseURL string, connectTimeout time.Duration) (*pgxpool.Pool, error) {
	config, err := dbstartup.ParsePoolConfig(databaseURL, connectTimeout)
	if err != nil {
		return nil, err
	}
	// Data migrations can skip individual rows and report why through NOTICE.
	// pgx discards those messages unless the connection supplies a handler.
	config.ConnConfig.OnNotice = func(_ *pgconn.PgConn, notice *pgconn.Notice) {
		slog.Info("migration notice", "severity", notice.Severity, "message", notice.Message)
	}
	return pgxpool.NewWithConfig(ctx, config)
}

func main() {
	logger.Init()

	if len(os.Args) < 2 {
		fmt.Println("Usage: go run ./cmd/migrate <up|down>")
		os.Exit(1)
	}

	direction := os.Args[1]
	if direction != "up" && direction != "down" {
		fmt.Println("Usage: go run ./cmd/migrate <up|down>")
		os.Exit(1)
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		dbURL = "postgres://multica:multica@localhost:5432/multica?sslmode=disable"
	}

	startupSettings := dbstartup.SettingsFromEnv()
	pool, err := newMigrationPool(context.Background(), dbURL, startupSettings.ConnectTimeout)
	if err != nil {
		slog.Error("unable to connect to database", "error", err)
		os.Exit(1)
	}
	defer pool.Close()

	files, err := migrations.Files(direction)
	if err != nil {
		slog.Error("failed to find migration files", "error", err)
		os.Exit(1)
	}

	options := runOptions{
		Direction:  direction,
		Files:      files,
		Hooks:      hooksForDirection(direction),
		Conditions: conditionsForDirection(direction),
	}
	startupCtx, stopStartup := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stopStartup()
	retryOptions := startupSettings.RetryOptions()
	retryOptions.ShouldRetry = dbstartup.IsTransientDatabaseError
	retryOptions.OnRetry = func(event dbstartup.RetryEvent) {
		slog.Warn("database unavailable before migrations; retrying",
			"attempt", event.Attempt,
			"retry_in", event.Delay,
			"error", event.Err,
		)
	}
	if err := dbstartup.Retry(startupCtx, retryOptions, pool.Ping); err != nil {
		slog.Error("unable to ping database", "error", err)
		os.Exit(1)
	}

	migrationErr := runMigrations(startupCtx, pool, options)
	if migrationErr != nil && startupSettings.StartupTimeout > 0 && dbstartup.IsTransientDatabaseError(migrationErr) {
		slog.Warn("migration interrupted by database unavailability; retrying", "error", migrationErr)
		migrationRetryOptions := startupSettings.RetryOptions()
		migrationRetryOptions.ShouldRetry = dbstartup.IsTransientDatabaseError
		migrationRetryOptions.AllowOperationPastTimeout = true
		migrationRetryOptions.OnRetry = func(event dbstartup.RetryEvent) {
			slog.Warn("database unavailable during migration retry",
				"attempt", event.Attempt,
				"retry_in", event.Delay,
				"error", event.Err,
			)
		}
		migrationErr = dbstartup.Retry(startupCtx, migrationRetryOptions, func(attemptCtx context.Context) error {
			if err := pool.Ping(attemptCtx); err != nil {
				return fmt.Errorf("ping database: %w", err)
			}
			return runMigrations(attemptCtx, pool, options)
		})
	}
	if migrationErr != nil {
		slog.Error("migration run failed", "error", migrationErr)
		os.Exit(1)
	}

	fmt.Println("Done.")
}

// runMigrations applies (direction="up") or rolls back (direction="down")
// the given file list against the supplied pool, serialized through a
// Postgres session-level advisory lock so multiple concurrent runners
// (multi-replica startup, scale-up, manual migrate overlap) take turns
// instead of racing each other.
//
// It is safe to invoke concurrently from multiple goroutines or
// processes against the same database with the same options: every
// caller blocks on pg_advisory_lock, and once it is their turn the
// already-applied EXISTS check turns each finished migration into a
// no-op skip. See GitHub multica-ai/multica#3647 / MUL-2923.
func runMigrations(ctx context.Context, pool *pgxpool.Pool, opts runOptions) error {
	switch opts.Direction {
	case "up", "down":
		// ok
	default:
		return fmt.Errorf("invalid direction %q (want \"up\" or \"down\")", opts.Direction)
	}

	table := opts.SchemaMigrationsTable
	if table == "" {
		table = defaultSchemaMigrationsTable
	}
	tableIdent, err := quoteQualifiedIdentifier(table)
	if err != nil {
		return fmt.Errorf("invalid schema migrations table %q: %w", table, err)
	}
	lockKey := opts.AdvisoryLockKey
	if lockKey == 0 {
		lockKey = migrationAdvisoryLockKey
	}

	// pg_advisory_lock is scoped to a single session, so we must pin one
	// *pgxpool.Conn for the whole run — calling pool.Exec would attach the
	// lock to a random connection that pgxpool could hand back out before
	// the loop finishes, making the lock effectively a no-op. We use the
	// blocking pg_advisory_lock (not pg_try_*) so a late-arriving runner
	// queues behind the current one instead of crash-looping; once it
	// acquires the lock the EXISTS checks below turn finished migrations
	// into no-op skips.
	//
	// We deliberately do NOT wrap the loop in a single transaction: the
	// repo already ships migrations using CREATE INDEX CONCURRENTLY,
	// which Postgres rejects inside a transaction block.
	conn, err := pool.Acquire(ctx)
	if err != nil {
		return fmt.Errorf("acquire migration connection: %w", err)
	}
	defer conn.Release()

	if _, err := conn.Exec(ctx, "SELECT pg_advisory_lock($1)", lockKey); err != nil {
		return fmt.Errorf("acquire migration advisory lock: %w", err)
	}
	// Best-effort explicit unlock on the success path. On error returns
	// the defer still runs; on os.Exit error paths in main() it does not,
	// but session-level advisory locks are released automatically when
	// the connection closes at process exit, so the next runner is never
	// permanently blocked.
	defer func() {
		if _, err := conn.Exec(ctx, "SELECT pg_advisory_unlock($1)", lockKey); err != nil {
			slog.Warn("failed to release migration advisory lock", "error", err)
		}
	}()

	// Create migrations tracking table.
	if _, err := conn.Exec(ctx, fmt.Sprintf(`
		CREATE TABLE IF NOT EXISTS %s (
			version TEXT PRIMARY KEY,
			applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
		)
	`, tableIdent)); err != nil {
		return fmt.Errorf("create migrations table: %w", err)
	}

	existsSQL := fmt.Sprintf("SELECT EXISTS(SELECT 1 FROM %s WHERE version = $1)", tableIdent)
	insertSQL := fmt.Sprintf("INSERT INTO %s (version) VALUES ($1)", tableIdent)
	deleteSQL := fmt.Sprintf("DELETE FROM %s WHERE version = $1", tableIdent)

	for _, file := range opts.Files {
		version := migrations.ExtractVersion(file)

		var exists bool
		if err := conn.QueryRow(ctx, existsSQL, version).Scan(&exists); err != nil {
			return fmt.Errorf("check migration %q: %w", version, err)
		}

		if opts.Direction == "up" {
			if exists {
				fmt.Printf("  skip  %s (already applied)\n", version)
				continue
			}
		} else {
			if !exists {
				fmt.Printf("  skip  %s (not applied)\n", version)
				continue
			}
		}

		sql, err := os.ReadFile(file)
		if err != nil {
			return fmt.Errorf("read migration %q: %w", file, err)
		}

		// Run any pre-migration hook before the SQL file. Hooks
		// receive the *pgxpool.Pool (not the loop's pinned conn), so
		// they can acquire other session-level locks without
		// colliding with migrationAdvisoryLockKey. Hook failures
		// abort the run before schema_migrations is updated, so the
		// same version retries cleanly on the next invocation.
		if hook, ok := opts.Hooks[version]; ok && hook != nil {
			slog.Info("running pre-migration hook", "version", version, "direction", opts.Direction)
			if err := hook(ctx, pool); err != nil {
				return fmt.Errorf("pre-migration hook for %q (%s): %w", version, opts.Direction, err)
			}
		}

		applySQL := true
		conditionReason := ""
		if condition, ok := opts.Conditions[version]; ok && condition != nil {
			applySQL, conditionReason, err = condition(ctx, conn)
			if err != nil {
				return fmt.Errorf("evaluate migration condition for %q (%s): %w", version, opts.Direction, err)
			}
		}

		if applySQL {
			if _, err := conn.Exec(ctx, string(sql)); err != nil {
				return fmt.Errorf("apply migration %q: %w", file, err)
			}
		}

		if opts.Direction == "up" {
			_, err = conn.Exec(ctx, insertSQL, version)
		} else {
			_, err = conn.Exec(ctx, deleteSQL, version)
		}
		if err != nil {
			return fmt.Errorf("record migration %q: %w", version, err)
		}

		if applySQL {
			fmt.Printf("  %s  %s\n", opts.Direction, version)
		} else {
			fmt.Printf("  %s  %s (SQL skipped: %s)\n", opts.Direction, version, conditionReason)
		}
	}

	return nil
}

// quoteQualifiedIdentifier safely quotes either an unqualified table
// name ("foo") or a schema-qualified name ("schema.foo") for embedding
// into a SQL statement. Postgres does not let parametrized queries
// supply identifiers, so we have to interpolate, but pgx.Identifier
// does the right escaping (double-quotes, embedded-quote handling).
//
// The accepted shape is exactly one or two dot-separated components.
// Names containing more than one dot are rejected outright rather than
// silently sanitized into a "schema"."b.c" reference, which is valid
// SQL but almost certainly not what the caller meant.
func quoteQualifiedIdentifier(name string) (string, error) {
	if name == "" {
		return "", fmt.Errorf("empty identifier")
	}
	parts := strings.Split(name, ".")
	if len(parts) > 2 {
		return "", fmt.Errorf("identifier %q has more than one dot; only schema.table is supported", name)
	}
	for _, p := range parts {
		if p == "" {
			return "", fmt.Errorf("empty component in %q", name)
		}
	}
	return pgx.Identifier(parts).Sanitize(), nil
}
