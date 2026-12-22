# Personal Knowledge Base — source map

Every claim in `SKILL.md` traces to the sources below. Re-verify against the
current tree before relying on specific line numbers.

## CLI contract (`multica kb` / `multica knowledge`)

| Fact | Source |
| --- | --- |
| Command `kb` with alias `knowledge`, subcommands `search [query]`, `list`, `get <id>` | `server/cmd/multica/cmd_kb.go` (`kbCmd`, `kbSearchCmd`, `kbListCmd`, `kbGetCmd`) |
| `search` / `list` flags: `--tag`, `--folder` (folder ID or `unfiled`), `--kind` (`note`, `card`, `memory`), `--limit` (default 20), `--output` (`json` default, or `table`) | `server/cmd/multica/cmd_kb.go` (`init`, `fetchAndRenderKBList`) |
| `search` / `list` always sends `status=active` and `include_content=false`, emitting compact catalog fields (`id`, `folder_id`, `kind`, `title`, `summary`, `tags`, `updated_at`) in JSON mode | `server/cmd/multica/cmd_kb.go` (`fetchAndRenderKBList`) |
| Same-owner direct tasks attach up to 5 compact `suggested_knowledge` pointers (`id`, `kind`, `title`, `summary`, `tags`; never full bodies) rendered in `## Suggested Personal Knowledge` capped at 1,536 bytes; cross-user and group-chat tasks receive zero automatic suggestions | `server/internal/handler/personal_knowledge.go` (`populateReferencedPersonalKnowledge`), `server/internal/service/personal_knowledge_suggest.go` (`SuggestKnowledgeForTask`), `server/internal/daemon/prompt.go` (`buildSuggestedKnowledgeBlock`) |
| `get <id>` flag: `--output` (`markdown` default, or `json`), calls `GET /api/me/knowledge/documents/{id}` | `server/cmd/multica/cmd_kb.go` (`runKBGet`) |
| No write subcommands (`create` / `update` / `delete`) exist in `cmd_kb.go` | `server/cmd/multica/cmd_kb.go` |

## Server-side `task_token` isolation

| Rule | Source |
| --- | --- |
| Group / shared IM channels and non-human-initiated runs are denied (`403`) | `server/internal/handler/personal_knowledge.go` (`resolveAgentKnowledgeScope`) |
| Cross-user runs (originator != runtime owner): collection/search endpoints return `403`, while `GET /api/me/knowledge/documents/{id}` permits only explicitly `@`-mentioned active notes owned by the originator (capped at 10) | `server/internal/handler/personal_knowledge.go` (`resolveAgentKnowledgeScope`, `collectTaskExplicitKnowledgeIDs`) |
| Agent reads only return `status = 'active'` notes | `server/internal/handler/personal_knowledge.go` (`ListPersonalKnowledgeDocuments`, `GetPersonalKnowledgeDocument`) |

## Mention grammar

| Fact | Source |
| --- | --- |
| `util.MentionRe` recognizes `knowledge` alongside `member`, `agent`, `squad`, `issue`, `all` | `server/internal/util/mention.go` (`MentionRe`) |
| `knowledge` mentions do not enqueue agent tasks | `server/internal/handler/comment.go` (`resolveMentionedAgentCommentTriggers`) |
