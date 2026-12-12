"""Generate read-only aggregate SQL for an explicitly selected local development DB.
No connection or other I/O is made outside the source tree by this generator.
"""
from hashlib import sha256
from pathlib import Path

root = Path(__file__).resolve().parents[3] / "server/internal/service"
print("""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '8s';
SELECT 'read_only', current_setting('transaction_read_only');
SELECT 'project',coalesce(policy.mode,'default'),count(*) FROM project p
LEFT JOIN LATERAL (SELECT mode FROM project_delivery_policy WHERE project_id=p.id
 AND workspace_id=p.workspace_id ORDER BY revision DESC LIMIT 1) policy ON true GROUP BY 2;
SELECT 'runs',status,count(*),count(*) FILTER(WHERE is_leader_task),
 count(*) FILTER(WHERE issue_id IS NOT NULL),count(branch_name),min(created_at)::date,max(created_at)::date
 FROM agent_task_queue GROUP BY 2 ORDER BY 2;
SELECT 'feature_runs',q.status,count(*),count(q.started_at),count(q.result)
 FROM agent_task_queue q JOIN squad s ON s.id=q.squad_id
 WHERE s.template_key='feature-delivery' GROUP BY 2;
SELECT 'seats',a.template_key,a.template_version,count(*),count(*) FILTER(WHERE a.archived_at IS NOT NULL),
 count(*) FILTER(WHERE r.status='online'),count(*) FILTER(WHERE r.status='online'
 AND r.last_seen_at >= now()-interval '150 seconds'),count(DISTINCT s.id)
 FROM squad s JOIN squad_member m ON m.squad_id=s.id AND m.member_type='agent'
 JOIN agent a ON a.id=m.member_id AND a.workspace_id=s.workspace_id
 LEFT JOIN agent_runtime r ON r.id=a.runtime_id
 WHERE s.template_key='feature-delivery' AND s.archived_at IS NULL GROUP BY 2,3 ORDER BY 2,3;
SELECT 'leaders',a.template_version,count(*),count(*) FILTER(WHERE r.status='online'),
 count(*) FILTER(WHERE r.status='online' AND r.last_seen_at >= now()-interval '150 seconds')
 FROM squad s JOIN agent a ON s.leader_id=a.id LEFT JOIN agent_runtime r ON r.id=a.runtime_id
 WHERE s.template_key='feature-delivery' AND s.archived_at IS NULL GROUP BY 2;
SELECT 'run_link',coalesce(nullif(a.template_key,''),'other'),a.template_version,q.status,
 count(*),count(*) FILTER(WHERE q.delegated_from_task_id IS NOT NULL),
 count(*) FILTER(WHERE EXISTS(SELECT 1 FROM comment c WHERE c.source_task_id=q.id AND c.author_id=a.id AND c.author_type='agent')),
 count(*) FILTER(WHERE EXISTS(SELECT 1 FROM comment c JOIN agent_task_queue n ON n.trigger_comment_id=c.id
 WHERE c.source_task_id=q.id AND n.is_leader_task AND n.issue_id=q.issue_id)),count(q.branch_name)
 FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id
 WHERE a.template_key IN ('feature-delivery-lead','implementer','qa-engineer','code-reviewer','maintenance-lead')
 GROUP BY 2,3,4 ORDER BY 2,3,4;
WITH chain AS (
 SELECT q.issue_id, min(q.created_at) t0, string_agg(a.template_key||'/'||q.status, ' > ' ORDER BY q.created_at,q.id) AS trace
 FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id
 WHERE q.issue_id IS NOT NULL AND nullif(a.template_key,'') IS NOT NULL
 GROUP BY q.issue_id HAVING count(DISTINCT a.template_key)>1)
 SELECT 'chain',t0::date,trace,i.status FROM chain JOIN issue i ON i.id=chain.issue_id ORDER BY t0;
""")
for kind, table, key, body, file in [
    ("agent_templates","agent","template_key","instructions","INSTRUCTIONS.md"),
    ("squad_templates","squad","template_key","instructions","INSTRUCTIONS.md"),
    ("role_skills","skill","name","content","SKILL.md")]:
    rows = []
    for f in sorted((root/("builtin_"+kind)).glob("*/"+file)):
        digest = sha256(f.read_bytes().rstrip(b"\n")).hexdigest()
        rows.append("('%s','%s')" % (f.parent.name, digest))
    version = "0" if table == "skill" else "x.template_version"
    active = "" if table == "skill" else "WHERE x.archived_at IS NULL"
    print(f"""WITH baseline(k,h) AS (VALUES {','.join(rows)})
SELECT '{table}',b.k,{version},count(*),count(*) FILTER(WHERE
 encode(sha256(convert_to(rtrim(coalesce(x.{body},''),chr(10)),'UTF8')),'hex')=b.h)
 FROM baseline b JOIN {table} x ON x.{key}=b.k {active} GROUP BY 2,3 ORDER BY 2,3;""")
print("""SELECT 'binding',a.template_key,a.template_version,count(*),count(*) FILTER(WHERE EXISTS(
 SELECT 1 FROM agent_skill j JOIN skill s ON s.id=j.skill_id WHERE j.agent_id=a.id AND j.enabled
 AND s.name=CASE WHEN a.template_key='code-reviewer' THEN 'multica-code-review' ELSE 'multica-test-report' END))
 FROM agent a WHERE a.template_key IN ('implementer','qa-engineer','code-reviewer') AND a.archived_at IS NULL
 GROUP BY 2,3 ORDER BY 2,3;
WITH ids AS (
 SELECT DISTINCT q.issue_id FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id
 WHERE a.template_key='implementer' AND q.issue_id IS NOT NULL),
 cases AS (SELECT row_number() OVER(ORDER BY i.created_at,i.id) AS n,i.id,i.status FROM issue i JOIN ids ON i.id=ids.issue_id)
 SELECT 'trace',cases.n,cases.status,coalesce(nullif(a.template_key,''),'other'),a.template_version,q.status,
 coalesce(q.is_leader_task,false),q.started_at IS NOT NULL,
 (SELECT count(*) FROM task_message m WHERE m.task_id=q.id),
 (SELECT count(*) FROM task_usage u WHERE u.task_id=q.id),
 (SELECT count(*) FROM comment c WHERE c.source_task_id=q.id AND c.author_type='agent' AND c.author_id=q.agent_id),
 (SELECT count(*) FROM comment c JOIN agent_task_queue nq ON nq.trigger_comment_id=c.id
 WHERE c.source_task_id=q.id AND nq.is_leader_task AND nq.issue_id=q.issue_id),
 nullif(q.result->>'pr_url','') IS NOT NULL,q.branch_name IS NOT NULL
 FROM cases JOIN agent_task_queue q ON q.issue_id=cases.id LEFT JOIN agent a ON a.id=q.agent_id ORDER BY cases.n,q.created_at,q.id;
WITH ids AS (
 SELECT DISTINCT q.issue_id FROM agent_task_queue q JOIN agent a ON a.id=q.agent_id
 WHERE a.template_key='implementer' AND q.issue_id IS NOT NULL),
 cases AS (SELECT row_number() OVER(ORDER BY i.created_at,i.id) AS n,i.id,i.status FROM issue i JOIN ids ON i.id=ids.issue_id)
 SELECT 'decisions',cases.n,cases.status,(SELECT string_agg(concat(l.actor_type,'/',l.details->>'from','->',l.details->>'to'),' > ' ORDER BY l.created_at,l.id) FROM activity_log l WHERE l.issue_id=cases.id AND l.action='status_changed'),
 (SELECT count(*) FROM issue_pull_request p WHERE p.issue_id=cases.id),
 (SELECT count(*) FROM issue_vcs_pull_request p WHERE p.issue_id=cases.id),
 (SELECT count(*) FROM agent_artifact_execution e WHERE e.resource_id=cases.id)
 FROM cases ORDER BY cases.n;
COMMIT;""")
