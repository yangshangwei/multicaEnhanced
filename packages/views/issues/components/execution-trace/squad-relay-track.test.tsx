// @vitest-environment jsdom

import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Squad } from "@multica/core/types";
import { renderWithI18n } from "../../../test/i18n";

vi.mock("../../../common/actor-avatar", () => ({
  ActorAvatar: ({ actorId }: { actorId: string }) => (
    <span data-testid={`actor-avatar-${actorId}`} />
  ),
}));

vi.mock("../../../common/squad-avatar", () => ({
  SquadAvatar: () => <span data-testid="squad-avatar" />,
}));

import type { SquadRelayModel, SquadRoleNode } from "./build-execution-trace";
import { SquadRelayTrack } from "./squad-relay-track";

function makeSquad(overrides?: Partial<Squad>): Squad {
  return {
    id: "sq-1",
    workspace_id: "ws-1",
    name: "Security Fix Squad",
    description: "",
    instructions: "",
    avatar_url: null,
    leader_id: "a-lead",
    creator_id: "u-1",
    created_at: "2026-12-20T00:00:00Z",
    updated_at: "2026-12-20T00:00:00Z",
    archived_at: null,
    archived_by: null,
    ...overrides,
  };
}

function makeRole(overrides: Partial<SquadRoleNode> & { agentId: string; roleLabel: string }): SquadRoleNode {
  return {
    name: overrides.roleLabel,
    status: "upcoming",
    runCount: 0,
    totalDurationMs: 0,
    colorIndex: 0,
    ...overrides,
  };
}

function makeRelay(overrides?: Partial<SquadRelayModel>): SquadRelayModel {
  return {
    squad: makeSquad(),
    leaderId: "a-lead",
    leaderName: "Maintenance Lead",
    isCustomOrder: true,
    roles: [],
    turns: [],
    skippedRoles: [],
    activeTurn: null,
    reworkLoop: null,
    totalReturns: 0,
    needsHumanAttention: false,
    attentionReason: null,
    totalDurationMs: 0,
    completedDurationMs: 0,
    activeStartedAtMs: [],
    roleTimeSlices: [],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
});

describe("SquadRelayTrack", () => {
  it("splits dynamic-order dispatched roles from standby pool and applies spectral beam only to active role", () => {
    const onSelectTask = vi.fn();
    const relay = makeRelay({
      isCustomOrder: true,
      roles: [
        makeRole({
          agentId: "a-sec",
          roleLabel: "Security",
          status: "done",
          runCount: 1,
          latestTaskId: "t-sec",
          totalDurationMs: 65_000,
        }),
        makeRole({
          agentId: "a-impl",
          roleLabel: "Implementer",
          status: "active",
          runCount: 2,
          latestTaskId: "t-impl",
          totalDurationMs: 42_000,
        }),
        makeRole({
          agentId: "a-fail",
          roleLabel: "Diagnostics",
          status: "failed",
          runCount: 1,
          latestTaskId: "t-fail",
          totalDurationMs: 30_000,
        }),
        makeRole({
          agentId: "a-triage",
          roleLabel: "Triage",
          status: "upcoming",
        }),
        makeRole({
          agentId: "a-verify",
          roleLabel: "Verify",
          status: "upcoming",
        }),
      ],
    });

    renderWithI18n(
      <SquadRelayTrack
        relay={relay}
        runtime={null}
        selectedTaskId="t-impl"
        onSelectTask={onSelectTask}
      />,
    );

    const chain = screen.getByTestId("squad-relay-chain");
    const standby = screen.getByTestId("squad-relay-standby");

    const secBtn = within(chain).getByRole("button", { name: "Security Done" });
    const implBtn = within(chain).getByRole("button", { name: "Implementer Rework #2" });
    const failBtn = within(chain).getByRole("button", { name: "Diagnostics Failed" });

    // Single-focus spectral beam is exclusively on the active role card.
    expect(implBtn).toHaveClass("squad-relay-beam");
    expect(implBtn).toHaveAttribute("data-selected", "true");
    expect(secBtn).not.toHaveClass("squad-relay-beam");
    expect(failBtn).not.toHaveClass("squad-relay-beam");

    // Standby roster members live in the lower capsule pool, not the dispatched chain.
    expect(within(standby).getByText("Triage")).toBeTruthy();
    expect(within(standby).getByText("Verify")).toBeTruthy();
    expect(within(chain).queryByText("Triage")).toBeNull();
    expect(within(chain).queryByText("Verify")).toBeNull();

    fireEvent.click(secBtn);
    expect(onSelectTask).toHaveBeenCalledWith("t-sec");
  });

  it("keeps fixed-order built-in template roles on the main chain without a standby pool", () => {
    const relay = makeRelay({
      squad: makeSquad({ template_key: "feature-delivery" }),
      isCustomOrder: false,
      roles: [
        makeRole({
          agentId: "a-dev",
          roleLabel: "Implementer",
          status: "done",
          runCount: 1,
          latestTaskId: "t-dev",
          totalDurationMs: 10_000,
        }),
        makeRole({
          agentId: "a-qa",
          roleLabel: "QA",
          status: "upcoming",
        }),
      ],
    });

    renderWithI18n(
      <SquadRelayTrack
        relay={relay}
        runtime={null}
        selectedTaskId="t-dev"
        onSelectTask={vi.fn()}
      />,
    );

    const chain = screen.getByTestId("squad-relay-chain");
    expect(within(chain).getByRole("button", { name: "Implementer Done" })).toBeTruthy();
    expect(within(chain).getByRole("button", { name: "QA Queued" })).toBeDisabled();
    expect(screen.queryByTestId("squad-relay-standby")).toBeNull();
  });

  it("renders only the standby bench when a dynamic squad has not dispatched any worker role yet", () => {
    const relay = makeRelay({
      isCustomOrder: true,
      roles: [
        makeRole({ agentId: "a-1", roleLabel: "Triage", status: "upcoming" }),
        makeRole({ agentId: "a-2", roleLabel: "Verify", status: "upcoming" }),
      ],
    });

    renderWithI18n(
      <SquadRelayTrack
        relay={relay}
        runtime={null}
        selectedTaskId={null}
        onSelectTask={vi.fn()}
      />,
    );

    expect(screen.queryByTestId("squad-relay-chain")).toBeNull();
    const standby = screen.getByTestId("squad-relay-standby");
    expect(within(standby).getByText("Triage")).toBeTruthy();
    expect(within(standby).getByText("Verify")).toBeTruthy();
  });
});
