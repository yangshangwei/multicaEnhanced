"""Replay the isolated delivery audit. Requires Go, Git, Docker, psql and a local pgvector:pg17 image."""
import json
import os
from pathlib import Path
import secrets
import subprocess as sp
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
SUITES = {
    "daemon/execenv": "^Test(DeliveryProbeTrees|PrepareLocalWorktreeAlwaysGivesANewBranchACommitOfItsOwn|PrepareLocalWorktreeContinuesTheConversationBranch|PrepareLocalWorktreeSeparatesIdenticallyNamedConversations|FinalizeCommitsLeftoversAndKeepsBranch|BranchRecordPinsTheDeliveredCommitNotTheLiveRef|InstructionPrecedenceOnlyAppliesToIssueWorkflow|IssueWorkflow|BriefSkillsListIsNamesOnly|SquadLeaderIssueWorkflowKeepsParentInProgress|BriefByteIdenticalAcrossRunsForEveryKind)",
    "daemon": "^Test(BuildPrompt(SquadLeader|NonSquadLeader|ProtocolHeading|ColdStartThreadRead|Resumed|DroppedResume|OlderFallbackSession)|BuildCommentPrompt(LabelsDelegatedFailure|Coalesced)|BuildQuickCreatePromptSquadDefaultsToSquad|BuildChatPromptAgentIntro)",
    "service": "^Test(AgentRoleTemplate|RoleSkillTemplates|SquadTemplate|SquadLeads_|ReviewGateInstructions|ReleaseGateGovernanceDrill|LifecycleLeaderSkills|ProgressReporter_Evidence|ReadOnlyRoleTemplates|GovernanceCapabilities|GovernanceSkills|Diagnostician_Evidence|ReliabilityAndAgentEvaluator|ObserverReviewers|ExperienceAndMigration|AutonomyBriefing|SquadsSkillCoversLeaderRoutingContract|SecurityReviewerCompletion|SecurityReviewerReturn|SecurityReviewerConcurrentCompletionsCoalesce|SecurityReviewerFinalFailureAndLegacyInstancesReturnWithoutAcceptance)",
    "handler": "^Test(DeliveryProbe|AuditRouting$|CreateComment_SquadMentionPrivateLeaderBlocksPlainMember|Comment_SquadPrivateLeader_PlainMemberNoEnqueue|CreateComment_WorkerAgentComment|Claim_Leader|Claim_NonLeader|ClaimTask_(LeaderGetsBriefing|NonLeaderGetsNoBriefing)|SquadOperatingProtocol|BuildSquadLeaderBriefing|SquadAssignedLeaderCanWrapUpOnCommentTurn|GuestLeaderCannotChangeStatusOnCommentTurn|CreateSquadFromTemplate_(StaffsTheWholeRoster|ReusedAgentKeepsItsEdits)|CreateAgentFromTemplate_(CopiesTheRoleOntoAnOrdinaryAgent|ReusesAnEditedSkill)|ComposeMikaInstructions|MikaSystemInstructions|TaskCapability(ClaimAndResourceMatrix|CommentsStayInertAfterTokenCleanup|CompletionCommentStaysInert)|DeliveryCompletionAuthorization(ActualArtifactAtomicConsumeAndReplay|RefusalsPreserveStatusAndGrant|MissingBindingAndCreatePolicy)|OrdinaryDeliveryCompletionMissingAuthorization|OrdinaryDeliveryActualConsumptionAndReplay|DeliveryEvidenceNoFalseGreen|DeliveryEvidenceActualPackageSnapshot|DeliveryCompletionActivationEnforceEvaluationAndHintRemainObservations|ControlledArtifactDisabled|UpdateIssue_(ObserverAgentCannotChangeStatus|ContributorAgentMayChangeStatus)|DeliveryCompletionConsumerDistinctContributor|DurableDelegation|CommentMention_UnboundAgentReportsRuntimeRequired|DeriveSquadMemberStatus|SecurityRemediationFlow_|DeliveryCompletionActivationExplicitCASAndCapabilities)",
}

def run(*args, env=None):
    return sp.check_output(args, text=True, cwd=REPO, env=env).strip()

def suite(pkg, env, overlay):
    cmd = ["go", "-C", "server", "test", "-count=1", "-json", "-overlay", str(overlay),
           "./internal/" + pkg, "-run", SUITES[pkg]]
    result = sp.run(cmd, cwd=REPO, env=env, stdout=sp.PIPE, text=True)
    items = [json.loads(x) for x in result.stdout.splitlines()]
    passes = [x["Test"] for x in items if x["Action"] == "pass" and "Test" in x]
    skipped = [x["Test"] for x in items if x["Action"] == "skip" and "Test" in x]
    for x in items:
        msg = x.get("Output", "").strip()
        if any(tag in msg for tag in ("AUDIT ", "RECOVERY ", "PROBE ")):
            print(msg, flush=True)
        if x.get("Action") in ("fail", "skip") and x.get("Test"):
            print(x["Action"], x["Test"])
    if result.returncode or skipped or not passes:
        for x in items:
            if x.get("Action") in ("build-output", "output") and (
                not x.get("Test") or any(y.get("Action") == "fail" and y.get("Test")==x.get("Test") for y in items)
            ):
                print(x.get("Output", "").strip()[:450], file=sys.stderr)
        raise RuntimeError(f"{pkg} failed, skipped or empty")
    if pkg == "handler":
        assert sum(n.startswith("TestAuditRouting/") and n.count("/")==2 for n in passes) == 44
        assert all(n in passes for n in ("TestDeliveryProbeFeature", "TestDeliveryProbeAvailability", "TestDeliveryProbeAdmission", "TestDeliveryProbeEarlyReply", "TestDeliveryProbeExplicitStop"))
    if pkg == "daemon/execenv":
        assert "TestDeliveryProbeTrees" in passes
    roots = [n for n in passes if "/" not in n]
    for name in passes:
        if "/" in name and name.startswith(("TestDeliveryCompletionAuthorizationRefusals", "TestDeliveryEvidence", "TestDeliveryProbe", "TestTaskCapabilityClaimAndResourceMatrix")):
            print("SUBPASS", name)
    print("PASS", pkg, len(roots), "top-level tests, skipped=0", flush=True)
    print("TESTS", pkg, *roots, flush=True)

def replay(work):
    env = dict(os.environ, TMPDIR=str(work), AUDIT_DIR=str(work))
    env.pop("DATABASE_URL", None)
    env.pop("MULTICA_RUN_REAL_AGENT_SMOKE", None)
    overlay = work/"overlay.json"
    mapping = {}
    for pkg, file in [("handler", "routing"), ("handler","delivery"), ("daemon/execenv","trees")]:
        src = HERE/(file+".go.txt")
        path = REPO/"server/internal"/pkg/("zz_audit_"+file+"_test.go")
        assert not path.exists()
        mapping[str(path)] = str(src)
    overlay.write_text(json.dumps({"Replace": mapping}))
    print(run("git","rev-parse","HEAD","HEAD:server"), run("go","version"), flush=True)
    suite("daemon/execenv", env, overlay)
    suite("daemon", env, overlay)
    pw = secrets.token_hex(16)
    image = os.environ.get("AUDIT_PG_IMAGE", "pgvector/pgvector:pg17")
    print("DB image",run("docker","image","inspect",image,"--format","{{.Architecture}} {{.Id}}"),flush=True)
    container = run("docker","run","--rm","--pull=never","-d","-e","POSTGRES_PASSWORD",
                    "-p","127.0.0.1::5432","--tmpfs","/var/lib/postgresql/data:rw",
                    image,env={**env,"POSTGRES_PASSWORD":pw})
    try:
        for _ in range(100):
            if sp.run(["docker","exec",container,"pg_isready","-U","postgres","-h","127.0.0.1"],capture_output=True).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("PostgreSQL startup timed out")
        port = run("docker","port",container,"5432/tcp").rsplit(":",1)[1]
        for pkg in ["service","handler"]:
            db = "audit_" + pkg
            run("docker","exec",container,"createdb","-U","postgres",db)
            own = {**env, "DATABASE_URL": f"postgresql://postgres:{pw}@127.0.0.1:{port}/{db}?sslmode=disable"}
            if run("psql","-X","-h","127.0.0.1","-p",port,"-U","postgres","-d",db,"-Atqc","SELECT current_database()",env={**env,"PGPASSWORD":pw}) != db:
                raise RuntimeError("database identity mismatch")
            sp.run(["go","-C","server","run","./cmd/migrate","up"], cwd=REPO, env=own,
                   stdout=sp.DEVNULL, stderr=sp.PIPE, check=True)
            suite(pkg, own, overlay)
    finally:
        run("docker","stop",container)
        print("Isolated container stopped.", flush=True)

if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/tmp") as folder:
        replay(Path(folder).resolve())
