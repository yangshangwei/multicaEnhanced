package service

import (
	"context"
	"net/http"
	"slices"
)

const (
	PlatformRoleOps       = "ops_admin"
	PlatformRoleOnCall    = "on_call"
	PlatformRoleUsers     = "user_admin"
	PlatformRoleResources = "resource_admin"
	PlatformRoleAuditor   = "auditor"

	PlatformActionRead            = "platform.read"
	PlatformActionRole            = "users.role"
	PlatformActionDisable         = "users.disable"
	PlatformActionRestore         = "users.restore"
	PlatformActionRecover         = "users.recover-password"
	PlatformActionAlerts          = "alerts.manage"
	PlatformActionConfigureAlerts = "alerts.configure"
	PlatformActionReview          = "operations.review"
	PlatformActionCancel          = "tasks.cancel"
	PlatformActionAdmission       = "installations.admission"
	PlatformActionPublish         = "resources.publish"
	PlatformActionCollaboration   = "collaboration.manage"
)

// Return fresh slices so that a response consumer can never modify the policy.
func platformActions(role string) []string {
	switch role {
	case PlatformRoleSuperAdmin:
		return []string{PlatformActionRead, PlatformActionRole, PlatformActionDisable, PlatformActionRestore, PlatformActionRecover, PlatformActionAlerts, PlatformActionConfigureAlerts, PlatformActionReview, PlatformActionCancel, PlatformActionAdmission, PlatformActionPublish, PlatformActionCollaboration}
	case PlatformRoleOps:
		return []string{PlatformActionRead, PlatformActionAlerts, PlatformActionConfigureAlerts, PlatformActionReview, PlatformActionCancel, PlatformActionAdmission}
	case PlatformRoleOnCall:
		return []string{PlatformActionRead, PlatformActionAlerts, PlatformActionReview}
	case PlatformRoleUsers:
		return []string{PlatformActionRead, PlatformActionDisable, PlatformActionRestore, PlatformActionRecover}
	case PlatformRoleResources:
		return []string{PlatformActionRead, PlatformActionPublish}
	case PlatformRoleAuditor, PlatformRoleObserver:
		return []string{PlatformActionRead}
	default:
		return nil
	}
}

func PlatformRoleAllows(role, action string) bool {
	return slices.Contains(platformActions(role), action)
}

// Host measurements have a smaller audience than installation reachability.
func CanReadInstallationResources(role string) bool {
	return role == PlatformRoleSuperAdmin || role == PlatformRoleOps || role == PlatformRoleOnCall
}

func platformRoleElevated(previous, next *string) bool {
	if next == nil {
		return false
	}
	if previous == nil {
		return true
	}
	for _, action := range platformActions(*next) {
		if !PlatformRoleAllows(*previous, action) {
			return true
		}
	}
	return false
}

func (s *PlatformAdminService) AuthorizeAction(ctx context.Context, action string) (PlatformAdminIdentity, error) {
	actor, err := s.Authorize(ctx, false)
	if err != nil {
		return PlatformAdminIdentity{}, err
	}
	if !PlatformRoleAllows(actor.Role, action) {
		return PlatformAdminIdentity{}, platformActionForbidden()
	}
	return actor, nil
}

func platformActionForbidden() error {
	return platformError(http.StatusForbidden, "admin_forbidden", "The platform role does not allow this action")
}

// Only explicitly listed operation kinds are delegable. Other kinds must still
// pass the super-admin gate and the existing target/result allowlist.
func delegatedOperationAction(kind string) string {
	switch kind {
	case "user.disable":
		return PlatformActionDisable
	case "user.restore":
		return PlatformActionRestore
	case "user.password.recover":
		return PlatformActionRecover
	case "alert.thresholds", "alert.silence":
		return PlatformActionConfigureAlerts
	case "alert.acknowledge", "alert.assign", "alert.close":
		return PlatformActionAlerts
	case "operation.claim", "operation.handoff", "operation.review", "operation.offer", "operation.accept", "operation.return":
		return PlatformActionReview
	case "task.cancel":
		return PlatformActionCancel
	case "installation.admission":
		return PlatformActionAdmission
	default:
		return ""
	}
}
