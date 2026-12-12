# 内置智能体与 AI小队研发审计 · 复测记录

2026 年 12 月 12 日。与[审计正文](./2026-12-12-agent-squad-rnd-audit.zh-CN.md)配套。基准为 `9ccdd96af`，`server` 的 Git 树为 `eb8f3dea6d0d0de6e595e23e63b44c691b06df08`。环境为 macOS arm64、Go 1.27.0、PostgreSQL 17。下文仅保留合成样例数据，排除了运行凭据及个人信息。

## 1. 逐席位观测

从真实模板创建全新、未定制的私有小队。每个席位用一条单独的合成任务，固定同一名有权发起者。脚本代替模型，经真实的处理函数执行领取、启动、线程回复、完成和再次领取。每次确认队长拿到负责人指令、运行协议及小队原文，成员拿到角色原文且没有整份小队指令。测试不涉及真实账号、模型或生产操作。

两套独立数据库共四轮逐席位观测一致。以下每行只计一个组合。依次为小队及版本、成员及版本、评论能否触发派发、回复前队长排队数、回复后排队数、成员运行结束后排队数、此时父任务状态、人工提及后排队数。`-` 表示无需人工对照。最后一项仅在没有任何未结束执行时测量。前两轮分别覆盖基础路径、加入人工提及的路径，第三轮还加测下节的连续流程。第四轮从本文提取脚本，在新的隔离容器中复验。44 条席位记录、8 条恢复记录和 9 条连续流程记录逐行一致，工作树对照的三次退出码也一致。

```text
squad version role version dispatch_eligible before reply complete status owner_mention
feature-delivery 1 product-analyst 1 true 0 1 1 in_progress -
feature-delivery 1 architect 2 true 0 1 1 in_progress -
feature-delivery 1 implementer 1 true 0 1 1 in_progress -
feature-delivery 1 qa-engineer 2 true 0 1 1 in_progress -
feature-delivery 1 code-reviewer 2 false 0 0 0 in_progress 1
bug-fix 2 product-analyst 1 true 0 1 1 in_progress -
bug-fix 2 qa-engineer 2 true 0 1 1 in_progress -
bug-fix 2 diagnostician 2 true 0 1 1 in_progress -
bug-fix 2 implementer 1 true 0 1 1 in_progress -
review-gate 3 code-reviewer 2 false 0 0 0 in_progress 1
review-gate 3 security-reviewer 2 false 0 0 0 in_progress 1
review-gate 3 qa-engineer 2 true 0 1 1 in_progress -
review-gate 3 agent-evaluator 1 true 0 1 1 in_progress -
review-gate 3 experience-validation-engineer 1 true 0 1 1 in_progress -
review-gate 3 migration-reviewer 3 false 0 0 0 in_progress 1
discovery 1 product-analyst 1 true 0 1 1 in_progress -
discovery 1 architect 2 true 0 1 1 in_progress -
docs 1 technical-writer 2 true 0 1 1 in_progress -
docs 1 code-reviewer 2 false 0 0 0 in_progress 1
maintenance 3 security-reviewer 2 false 0 0 0 in_progress 1
maintenance 3 diagnostician 2 true 0 1 1 in_progress -
maintenance 3 implementer 1 true 0 1 1 in_progress -
maintenance 3 qa-engineer 2 true 0 1 1 in_progress -
maintenance 3 migration-reviewer 3 false 0 0 0 in_progress 1
security-remediation 3 product-analyst 1 true 0 1 1 in_progress -
security-remediation 3 security-reviewer 2 false 0 0 1 in_progress -
security-remediation 3 diagnostician 2 true 0 1 1 in_progress -
security-remediation 3 implementer 1 true 0 1 1 in_progress -
security-remediation 3 qa-engineer 2 true 0 1 1 in_progress -
security-remediation 3 migration-reviewer 3 false 0 0 1 in_progress -
security-remediation 3 code-reviewer 2 false 0 0 1 in_progress -
release 4 qa-engineer 2 true 0 1 1 in_progress -
release 4 technical-writer 2 true 0 1 1 in_progress -
release 4 release-engineer 2 true 0 1 1 in_progress -
release 4 reliability-engineer 1 true 0 1 1 in_progress -
release 4 agent-evaluator 1 true 0 1 1 in_progress -
release 4 experience-validation-engineer 1 true 0 1 1 in_progress -
release 4 migration-reviewer 3 false 0 0 0 in_progress 1
incident 3 release-engineer 2 true 0 1 1 in_progress -
incident 3 product-analyst 1 true 0 1 1 in_progress -
incident 3 implementer 1 true 0 1 1 in_progress -
incident 3 qa-engineer 2 true 0 1 1 in_progress -
incident 3 diagnostician 2 true 0 1 1 in_progress -
incident 3 reliability-engineer 1 true 0 1 1 in_progress -
```

## 2. 特性交付的连续流程

同一条合成任务，固定验收条件已知，脚本从实现阶段开始。A、B 是两轮预设评论的标签，与下一节的 Git 实验相互独立。每个 `active` 统计该任务下所有未进入终态的执行。最后一次状态变更由脚本扮演的队长显式提交。

```text
implementer | A submitted | active=1 | in_progress
qa-engineer | A functional checks complete | active=1 | in_progress
code-reviewer | A must fix: compatibility issue | active=0 | in_progress
owner mention | active=1
implementer | B fixes the review finding | active=1 | in_progress
qa-engineer | B functional checks complete | active=1 | in_progress
code-reviewer | B no blocking finding | active=0 | in_progress
owner mention | active=1
scripted leader status | in_review
```

## 3. 同一测试在两份代码上的输出

测试固定第三次失败后应停止重试。唯一变化是把 `failures < 3` 改成 `failures <= 3`。两次 QA 使用的测试文件内容相同。新工作树有自己的基线提交，故比较树对象和文件内容。下列哈希只属于临时样例仓库，重跑时提交哈希会变化。内层预期失败的两次检查证明样例回归可检出。

```text
=== RUN   TestAuditCrossAgentCandidate
    zz_audit_test.go:43: AUDIT base=711b34c553539503e3cd84b0e7983dec77f02273 delivered=f488415ea7550bd7e936b90be90fc51bd483bf3e QA_base=d50df56a48859c19143ef718139fc031ec07c3cf
    zz_audit_test.go:44: AUDIT base_tree=f1bd283140d18a14bab3add18b87c47a290a8176 QA_tree=f1bd283140d18a14bab3add18b87c47a290a8176 delivered_tree=8f4b08bb5b5c6a925500e59e8f6b5926f8b39787
    zz_audit_test.go:28: AUDIT QA_default exit=0
        === RUN   TestStopsAtLimit
        --- PASS: TestStopsAtLimit (0.00s)
        PASS
        ok  	command-line-arguments	0.468s
    zz_audit_test.go:28: AUDIT QA_exact_candidate exit=1
        === RUN   TestStopsAtLimit
            retry_test.go:3: unexpected fourth attempt
        --- FAIL: TestStopsAtLimit (0.00s)
        FAIL
        FAIL	command-line-arguments	0.475s
        FAIL
    zz_audit_test.go:62: AUDIT same_agent_base=f488415ea7550bd7e936b90be90fc51bd483bf3e
    zz_audit_test.go:28: AUDIT same_agent exit=1
        === RUN   TestStopsAtLimit
            retry_test.go:3: unexpected fourth attempt
        --- FAIL: TestStopsAtLimit (0.00s)
        FAIL
        FAIL	command-line-arguments	0.490s
        FAIL
--- PASS: TestAuditCrossAgentCandidate (6.55s)
PASS
ok  	github.com/multica-ai/multica/server/internal/daemon/execenv	8.168s
```

## 4. 现有测试范围

复核 116 个不同的顶层测试，按名称去重，子测试未重复计数。service 56 个、handler 29 个、daemon 18 个、execenv 13 个。另有上文 3 个临时探针，均未计入 116。首次运行 handler 有两个交付授权测试因临时目录的上级路径可被组写入而返回 `artifact adapter unavailable`。改用系统临时区中解析后的私有目录，原筛选范围全部通过。初版工作树探针曾错误地预期新分支与起点的提交号相同，已按[基线提交测试](../../server/internal/daemon/execenv/local_worktree_test.go#L1750)改为检查父提交和文件树。

现有测试使用 `go -C server test -count=1 -json <包> -run '<表达式>'`。service 和 handler 分别运行在本次新建且迁移完成的两个独立数据库。以下仅列出筛选条件，给复核者定位原测试。

```text
./internal/service
^Test(AgentRoleTemplate|RoleSkillTemplates|SquadTemplate|SquadLeads_|ReviewGateInstructions|ReleaseGateGovernanceDrill|LifecycleLeaderSkills|ProgressReporter_Evidence|ReadOnlyRoleTemplates|GovernanceCapabilities|GovernanceSkills|Diagnostician_Evidence|ReliabilityAndAgentEvaluator|ObserverReviewers|ExperienceAndMigration|AutonomyBriefing|SquadsSkillCoversLeaderRoutingContract|SecurityReviewerCompletionReturnsToOriginalLeaderOnce|SecurityReviewerReturnRejectsStaleOrUnrelatedAuthority)

./internal/handler
^Test(Claim_Leader|Claim_NonLeader|ClaimTask_(LeaderGetsBriefing|NonLeaderGetsNoBriefing)|SquadOperatingProtocol|BuildSquadLeaderBriefing|SquadAssignedLeaderCanWrapUpOnCommentTurn|GuestLeaderCannotChangeStatusOnCommentTurn|CreateSquadFromTemplate_(StaffsTheWholeRoster|ReusedAgentKeepsItsEdits)|CreateAgentFromTemplate_(CopiesTheRoleOntoAnOrdinaryAgent|ReusesAnEditedSkill)|ComposeMikaInstructions|MikaSystemInstructions|TaskCapability(CommentsStayInertAfterTokenCleanup|CompletionCommentStaysInert)|DeliveryCompletionAuthorization(ActualArtifactAtomicConsumeAndReplay|RefusalsPreserveStatusAndGrant))

./internal/daemon ./internal/daemon/execenv
^Test(BuildPrompt(SquadLeader|NonSquadLeader|ProtocolHeading|ColdStartThreadRead|Resumed|DroppedResume|OlderFallbackSession)|BuildCommentPrompt(LabelsDelegatedFailure|Coalesced)|SquadLeaderIssueWorkflowKeepsParentInProgress|InstructionPrecedenceOnlyAppliesToIssueWorkflow|IssueWorkflow|BriefSkillsListIsNamesOnly|ProtocolHeadingInInstructionsGetsNoLeaderBrief|BriefByteIdenticalAcrossRunsForEveryKind|BuildQuickCreatePromptSquadDefaultsToSquad|BuildChatPromptAgentIntro)

./internal/daemon/execenv
^Test(PrepareLocalWorktreeAlwaysGivesANewBranchACommitOfItsOwn|PrepareLocalWorktreeContinuesTheConversationBranch|PrepareLocalWorktreeSeparatesIdenticallyNamedConversations|FinalizeCommitsLeftoversAndKeepsBranch|BranchRecordPinsTheDeliveredCommitNotTheLiveRef)$
```

## 5. 独立复验

下方 Python 脚本从本文提取两个 Go 代码块，用临时 overlay 添加 3 项观测，不覆盖产品源码。在有现成 Go 依赖、Git、Python 3、Docker、psql 及本地 `pgvector/pgvector:pg17` 镜像的环境中，将 Python 代码另存为临时脚本，从仓库根目录运行，并将本文路径作为第一个参数。脚本只启动一个临时容器，使用随机密码、回环地址和内存数据卷，结束时停止该容器。独立复验运行 3 项探针，原有测试的范围见上一节。

<details>
<summary>复验入口</summary>

```python
# Run in the repository root with this evidence file as the first argument.
import json, os, pathlib, re, secrets, subprocess, sys, tempfile, time

def call(*args, env=None):
    return subprocess.check_output(args, env=env, text=True).strip()

here = pathlib.Path.cwd()
blocks = re.findall(r"^```go\n(.*?)^```$", pathlib.Path(sys.argv[1]).read_text(), re.M | re.S)
assert len(blocks) == 2 and (here/"server/go.mod").is_file()
with tempfile.TemporaryDirectory() as tmp:
    work = pathlib.Path(tmp).resolve()
    replace = {}
    for pkg, body in zip(["handler", "daemon/execenv"], blocks):
        source = work / (pkg.split("/")[-1] + "_test.go")
        source.write_text(body)
        replace[str(here/"server/internal"/pkg/"zz_audit_test.go")] = str(source)
    overlay = work/"overlay.json"
    overlay.write_text(json.dumps({"Replace": replace}))
    env = {**os.environ, "TMPDIR": str(work)}
    env.pop("DATABASE_URL", None)
    cmd = ["go", "-C", "server", "test", "-count=1", "-overlay", str(overlay)]
    subprocess.run(cmd + ["-v", "./internal/daemon/execenv", "-run", "^TestAuditCrossAgentCandidate$"], env=env, check=True)
    pw = secrets.token_hex(16)
    cid = call("docker", "run", "--pull=never", "--rm", "-d", "-p", "127.0.0.1::5432",
               "-e", "POSTGRES_PASSWORD", "--tmpfs", "/var/lib/postgresql/data:rw",
               "pgvector/pgvector:pg17", env={**env, "POSTGRES_PASSWORD": pw})
    try:
        for i in range(120):
            if subprocess.run(["docker","exec",cid,"pg_isready","-U","postgres","-h","127.0.0.1"],capture_output=True).returncode == 0:
                break
            time.sleep(1)
        else:
            raise RuntimeError("isolated PostgreSQL did not start")
        port = call("docker","port",cid,"5432/tcp").rsplit(":",1)[1]
        call("docker","exec",cid,"createdb","-U","postgres","audit_handler")
        env["DATABASE_URL"] = f"postgresql://postgres:{pw}@127.0.0.1:{port}/audit_handler?sslmode=disable"
        client = {**env,"PGPASSWORD":pw}
        db = call("psql","-X","-h","127.0.0.1","-p",port,"-U","postgres","-d","audit_handler","-Atqc","SELECT current_database()",env=client)
        if db != "audit_handler":
            raise RuntimeError("unexpected database")
        subprocess.run(["go","-C","server","run","./cmd/migrate","up"],env=env,check=True,stdout=subprocess.DEVNULL)
        data = call(*cmd,"-json","./internal/handler","-run","^TestAudit(FeatureReviewLoop|Routing)$",env=env)
        events = [json.loads(row) for row in data.splitlines()]
        for event in events:
            message = event.get("Output","")
            if any(tag in message for tag in ("AUDIT ", "RECOVERY ", "FLOW ")):
                print(message.strip())
        if sum("AUDIT " in e.get("Output","") for e in events) != 44 or any(e["Action"]=="skip" for e in events):
            raise RuntimeError("check roster size and skipped cases")
    finally:
        subprocess.run(["docker","stop",cid],check=True)
```

</details>

<details>
<summary>小队委派、回传与返修</summary>

```go
package handler

import (
	"strings"
	"testing"

	"github.com/multica-ai/multica/server/internal/service"
)

func TestAuditRouting(t *testing.T) {
	for _, squad := range service.SquadTemplates() {
		t.Run(squad.Key, func(t *testing.T) {
			runtime := dbfx.Runtime(t, "Prompt audit fixture")
			staffed := staffSquad(t, squad.Key, map[string]any{"runtime_id": runtime})
			if len(staffed.ReusedAgents) > 0 {
				t.Fatalf("expected new roster")
			}
			s := secRemSquad{runtime: runtime, squad: staffed.Squad.ID, name: staffed.Squad.Name, leader: staffed.Squad.LeaderID, owner: testUserID, byRole: map[string]string{}}
			for _, id := range staffed.CreatedAgents {
				var key string
				dbfx.QueryRow(t, "SELECT template_key FROM agent WHERE id=$1", id).Scan(&key)
				s.byRole[key] = id
			}
			for _, member := range squad.Members {
				t.Run(member.TemplateKey, func(t *testing.T) {
					f := newSecRemFlow(s)
					f.file(t, testUserID, "Synthetic routing probe")
					f.claim(t, f.leader)
					leader := f.task(t, f.leader)
					own, _ := service.AgentRoleTemplateByKey(squad.LeaderTemplateKey)
					if !leader.IsLeaderTask || leader.Agent == nil || !strings.Contains(leader.Agent.Instructions, own.Instructions()) || !strings.Contains(leader.Agent.Instructions, squad.Instructions()) || !strings.Contains(leader.Agent.Instructions, "## Squad Operating Protocol") {
						t.Fatal("missing leader instructions")
					}
					f.setStatus(t, "in_progress")
					who := f.agent(t, member.TemplateKey)
					dispatch := f.say(t, f.leader, "", f.mention(who)+" 请对固定样例回报结果。")
					if len(dispatch.TriggerOutcomes) != 1 || dispatch.TriggerOutcomes[0].Status != DispatchQueued {
						t.Fatal("delegation was not queued")
					}
					f.evaluate(t, "action", "synthetic dispatch")
					f.finish(t, f.leader)
					f.claim(t, who)
					w := f.task(t, who)
					role, _ := service.AgentRoleTemplateByKey(member.TemplateKey)
					if w.IsLeaderTask || w.Agent == nil || !strings.Contains(w.Agent.Instructions, role.Instructions()) || strings.Contains(w.Agent.Instructions, squad.Instructions()) {
						t.Fatal("unexpected worker instructions")
					}
					queued := func() int {
						return dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND agent_id=$2 AND is_leader_task AND squad_id=$3 AND status='queued'", f.issue, f.leader, f.squad)
					}
					before := queued()
					result := f.say(t, who, dispatch.ID, "固定样例 A，检查已结束，结果已记录。")
					var eligible bool
					dbfx.QueryRow(t, "SELECT dispatch_eligible FROM comment WHERE id=$1", result.ID).Scan(&eligible)
					afterComment := queued()
					f.finish(t, who)
					afterCompletion := queued()
					var status string
					dbfx.QueryRow(t, "SELECT status FROM issue WHERE id=$1", f.issue).Scan(&status)
					t.Logf("AUDIT %s %d %s %d %t %d %d %d %s", squad.Key, squad.Version, member.TemplateKey, role.Version, eligible, before, afterComment, afterCompletion, status)
					if before != 0 || afterCompletion > 1 || status != "in_progress" {
						t.Fatal("unexpected control state")
					}
					if afterCompletion == 0 {
						if n := dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND status NOT IN ('completed','failed','cancelled')", f.issue); n != 0 {
							t.Fatalf("nonterminal tasks at rest: %d", n)
						}
						f.ownerSays(t, dispatch.ID, "[@"+f.name+"](mention://squad/"+f.squad+") 请核对已有结果并决定下一步。")
						t.Logf("RECOVERY %s %s %d", squad.Key, member.TemplateKey, queued())
						if queued() != 1 {
							t.Fatal("owner mention did not queue exactly one leader")
						}
					}
					if queued() == 1 {
						f.claim(t, f.leader)
						if !f.task(t, f.leader).IsLeaderTask {
							t.Fatal("return was not a leader task")
						}
						f.evaluate(t, "no_action", "routing probe ends")
						f.finish(t, f.leader)
					}
				})
			}
		})
	}
}

func TestAuditFeatureReviewLoop(t *testing.T) {
	runtime := dbfx.Runtime(t, "Feature flow fixture")
	staffed := staffSquad(t, "feature-delivery", map[string]any{"runtime_id": runtime})
	if len(staffed.ReusedAgents) > 0 {
		t.Fatal("expected fresh roles")
	}
	s := secRemSquad{runtime: runtime, squad: staffed.Squad.ID, name: staffed.Squad.Name, leader: staffed.Squad.LeaderID, owner: testUserID, byRole: map[string]string{}}
	for _, id := range staffed.CreatedAgents {
		var key string
		dbfx.QueryRow(t, "SELECT template_key FROM agent WHERE id=$1", id).Scan(&key)
		s.byRole[key] = id
	}
	f := newSecRemFlow(s)
	f.file(t, testUserID, "Synthetic feature handoff with a review round trip")
	f.claim(t, f.leader)
	f.setStatus(t, "in_progress")
	for _, step := range []struct{ role, result string }{
		{"implementer", "A submitted"}, {"qa-engineer", "A functional checks complete"},
		{"code-reviewer", "A must fix: compatibility issue"}, {"implementer", "B fixes the review finding"},
		{"qa-engineer", "B functional checks complete"}, {"code-reviewer", "B no blocking finding"},
	} {
		parent := ""
		if p := f.task(t, f.leader).TriggerCommentID; p != nil {
			parent = *p
		}
		id := f.agent(t, step.role)
		dispatch := f.say(t, f.leader, parent, f.mention(id)+" Please report this stage.")
		f.evaluate(t, "action", step.role)
		f.finish(t, f.leader)
		f.claim(t, id)
		f.say(t, id, dispatch.ID, step.result)
		f.finish(t, id)
		var status string
		dbfx.QueryRow(t, "SELECT status FROM issue WHERE id=$1", f.issue).Scan(&status)
		active := func() int {
			return dbfx.Count(t, "SELECT count(*) FROM agent_task_queue WHERE issue_id=$1 AND status NOT IN ('completed','failed','cancelled')", f.issue)
		}
		n := active()
		t.Logf("FLOW %s | %s | active=%d | %s", step.role, step.result, n, status)
		if status != "in_progress" {
			t.Fatal("stage changed parent status")
		}
		if n == 0 {
			f.ownerSays(t, dispatch.ID, "[@"+s.name+"](mention://squad/"+s.squad+") Review the result and continue.")
			t.Logf("FLOW owner mention | active=%d", active())
		}
		if active() != 1 {
			t.Fatal("expected one follow-up")
		}
		f.claim(t, f.leader)
		if !f.task(t, f.leader).IsLeaderTask {
			t.Fatal("wrong role")
		}
	}
	f.setStatus(t, "in_review")
	f.evaluate(t, "no_action", "end of scripted flow")
	f.finish(t, f.leader)
	var final string
	dbfx.QueryRow(t, "SELECT status FROM issue WHERE id=$1", f.issue).Scan(&final)
	if final != "in_review" {
		t.Fatal("status not retained")
	}
	t.Logf("FLOW scripted leader status | %s", final)
}
```

</details>

<details>
<summary>工作树与回归用例</summary>

```go
package execenv

import (
	"bytes"
	"os/exec"
	"path/filepath"
	"testing"
)

func TestAuditCrossAgentCandidate(t *testing.T) {
	repo := newTestRepo(t)
	writeFile(t, filepath.Join(repo, "retry.go"), "package retry\nfunc canRetry(failures int) bool { return failures < 3 }\n")
	writeFile(t, filepath.Join(repo, "retry_test.go"), "package retry\nimport \"testing\"\nfunc TestStopsAtLimit(t *testing.T) { if canRetry(3) { t.Fatal(\"unexpected fourth attempt\") } }\n")
	gitRun(t, repo, "add", "retry.go", "retry_test.go")
	gitRun(t, repo, "commit", "-m", "Pin the retry limit")
	base := gitRun(t, repo, "rev-parse", "HEAD")
	prepare := func(id, name, task string) *LocalWorktree {
		wt, err := PrepareLocalWorktree(LocalWorktreeParams{LocalPath: repo, EnvRoot: t.TempDir(), AgentName: name, TaskID: task, ConversationKey: "DEMO-1", WorkspaceID: testBranchOwner.WorkspaceID, AgentID: id, ConversationID: testBranchOwner.ConversationID}, worktreeTestLogger())
		if err != nil {
			t.Fatal(err)
		}
		return wt
	}
	run := func(label, dir string, expectFailure bool) {
		cmd := exec.Command("go", "test", "-count=1", "-run", "^TestStopsAtLimit$", "-v", "retry.go", "retry_test.go")
		cmd.Dir = dir
		out, err := cmd.CombinedOutput()
		t.Logf("AUDIT %s exit=%d\n%s", label, cmd.ProcessState.ExitCode(), out)
		if expectFailure {
			if err == nil || cmd.ProcessState.ExitCode() != 1 || !bytes.Contains(out, []byte("unexpected fourth attempt")) {
				t.Fatal("did not detect the seeded regression")
			}
		} else if err != nil || !bytes.Contains(out, []byte("--- PASS: TestStopsAtLimit")) {
			t.Fatal("expected a passing control")
		}
	}
	impl := prepare(testBranchOwner.AgentID, "Implementer", turnOneTask)
	writeFile(t, filepath.Join(impl.WorkDir, "retry.go"), "package retry\nfunc canRetry(failures int) bool { return failures <= 3 }\n")
	candidate := finalizeOK(t, impl)
	tip := gitRun(t, repo, "rev-parse", candidate.Branch)
	qa := prepare("11112222-3333-4444-5555-000000000004", "QA", turnTwoTask)
	tree := func(commit string) string { return gitRun(t, repo, "rev-parse", commit+"^{tree}") }
	t.Logf("AUDIT base=%s delivered=%s QA_base=%s", base, tip, qa.BaseCommit)
	t.Logf("AUDIT base_tree=%s QA_tree=%s delivered_tree=%s", tree(base), tree(qa.BaseCommit), tree(tip))
	if tree(tip) == tree(base) || tree(qa.BaseCommit) != tree(base) || gitRun(t, repo, "rev-parse", qa.BaseCommit+"^") != base || gitRun(t, repo, "diff", "--name-only", qa.BaseCommit, tip) != "retry.go" {
		t.Fatal("recheck branch ownership or fixture")
	}
	run("QA_default", qa.WorkDir, false)
	exact := t.TempDir()
	for _, name := range []string{"retry.go", "retry_test.go"} {
		writeFile(t, filepath.Join(exact, name), gitRun(t, qa.WorkDir, "show", tip+":"+name)+"\n")
	}
	if readFile(t, filepath.Join(exact, "retry_test.go")) != readFile(t, filepath.Join(qa.WorkDir, "retry_test.go")) {
		t.Fatal("test changed")
	}
	run("QA_exact_candidate", exact, true)
	finalizeOK(t, qa)
	same := prepare(testBranchOwner.AgentID, "Implementer", turnThreeTask)
	if same.BaseCommit != tip {
		t.Fatal("same-agent control failed")
	}
	t.Logf("AUDIT same_agent_base=%s", same.BaseCommit)
	run("same_agent", same.WorkDir, true)
	finalizeOK(t, same)
}
```

</details>
