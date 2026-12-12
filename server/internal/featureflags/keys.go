package featureflags

import (
	"context"
	"slices"
	"strings"

	"github.com/multica-ai/multica/server/internal/util"
	"github.com/multica-ai/multica/server/pkg/featureflag"
)

const (
	// FeatureDeliveryReviewProject is a server-only variant. Only an exact
	// project UUID opts into the pilot; boolean rollout values never match.
	FeatureDeliveryReviewProject = "feature_delivery_review_project"
	// SquadReviewReturnSquads is a server-only variant listing built-in squad
	// template keys whose restricted reviewers return to the original leader.
	// Only an explicit comma-separated list of known keys opts in; boolean and
	// percentage rollout values never match a squad.
	SquadReviewReturnSquads = "squad_review_return_squads"
	// ProjectsP1 gates new progress writes and discovery, never description CAS or retained history reads.
	ProjectsP1 = "projects_p1"
	// BillingWorkspaceSubscriptions gates the workspace-scoped entitlement,
	// Stripe Checkout, seat reconcile, and Billing Portal proxy surface. It is
	// deliberately off by default so the main repository can ship before the
	// managed cloud enables its matching billing.subscriptions capability.
	BillingWorkspaceSubscriptions = "billing_workspace_subscriptions"
	// ComposioMCPApps gates the Composio app management UI and — together with
	// the MUL-3963 permission_mode / invocation_targets access model it depends
	// on — the aligned Private / Public-to picker in the agent create flow.
	// The access model exists to gate Composio sharing, so the two ship on the
	// same switch.
	ComposioMCPApps = "composio_mcp_apps"
	// PluginsV1 gates the user-facing Plugin catalog and lifecycle management
	// APIs while the first product slice is dogfooded. It deliberately does not
	// gate pinned Task/Run execution: disabling discovery and management must not
	// mutate an immutable execution manifest that is already in flight.
	PluginsV1 = "plugins_v1"
	// agentBuilderCompat is no longer a release flag. Keep publishing the key
	// as enabled so installed desktop clients that still gate the AI creation
	// entry on this config decision receive the permanently enabled behavior.
	agentBuilderCompat = "agents_agent_builder"
	// agentSkillTogglesCompat is no longer a release flag. Keep publishing the
	// key as enabled so installed v0.4.0 desktop clients, which still gate the
	// switch on this config decision, receive the permanently enabled behavior.
	agentSkillTogglesCompat = "agents_skill_toggles"
	// resourceLabelsCompat is no longer a release flag. Keep publishing the key
	// as enabled for installed desktop clients from v0.4.0 through at least
	// v0.4.15, every release shipped before this change. Unlike the skill-toggle
	// gate above, which was removed client-side in v0.4.1, the resource-label
	// gate remained in every such client and fails closed (default false) if
	// the key stops being published.
	resourceLabelsCompat = "settings_resource_labels"
)

var frontendPublicFlags = []string{
	BillingWorkspaceSubscriptions,
	ComposioMCPApps,
	PluginsV1,
}

// FeatureDeliveryReviewProjectID resolves the same explicit pilot project
// for daemon callbacks, background recovery and issue activity listeners.
func FeatureDeliveryReviewProjectID(ctx context.Context, flags *featureflag.Service) string {
	raw := flags.Variant(ctx, FeatureDeliveryReviewProject, "")
	if raw == "" {
		return ""
	}
	id, err := util.ParseUUID(raw)
	if err != nil || id.Bytes == [16]byte{} || util.UUIDToString(id) != raw {
		return ""
	}
	return raw
}

// SquadReviewReturnSquadKeys returns the configured list as written, trimmed
// and without empty items. Callers decide which entries are known squads. An
// empty or false value reaches here as the "off" variant and lists nothing;
// a true value stays "on" so the startup log can report it.
func SquadReviewReturnSquadKeys(ctx context.Context, flags *featureflag.Service) []string {
	raw := flags.Variant(ctx, SquadReviewReturnSquads, "")
	if raw == "off" {
		return nil
	}
	var keys []string
	for _, item := range strings.Split(raw, ",") {
		if item = strings.TrimSpace(item); item != "" {
			keys = append(keys, item)
		}
	}
	return keys
}

// SquadReviewReturnEnabled matches the squad template key exactly. Built-in
// keys are lowercase, so "on", "off" and differently cased values stay off.
func SquadReviewReturnEnabled(ctx context.Context, flags *featureflag.Service, squadKey string) bool {
	return squadKey != "" && slices.Contains(SquadReviewReturnSquadKeys(ctx, flags), squadKey)
}

func BillingWorkspaceSubscriptionsEnabled(ctx context.Context, flags *featureflag.Service) bool {
	return flags.IsEnabled(ctx, BillingWorkspaceSubscriptions, false)
}

func ComposioMCPAppsEnabled(ctx context.Context, flags *featureflag.Service) bool {
	return flags.IsEnabled(ctx, ComposioMCPApps, false)
}

func PluginsV1Enabled(ctx context.Context, flags *featureflag.Service) bool {
	return flags.IsEnabled(ctx, PluginsV1, false)
}

func EvaluateFrontendPublicFlags(ctx context.Context, flags *featureflag.Service) map[string]bool {
	out := make(map[string]bool, len(frontendPublicFlags)+3)
	for _, key := range frontendPublicFlags {
		out[key] = flags.IsEnabled(ctx, key, false)
	}
	out[agentBuilderCompat] = true
	out[agentSkillTogglesCompat] = true
	out[resourceLabelsCompat] = true
	return out
}
