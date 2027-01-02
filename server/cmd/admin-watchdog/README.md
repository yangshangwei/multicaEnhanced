# Independent administration watchdog

Run one supervised copy on a different host from the API. It checks the API,
database and alert detector even when the console is closed or the normal
delivery queue cannot run. It works on a private network. It needs no platform
account, interactive session or model credentials.

## Installation

Apply migrations through 982 and run the matching API with platform administration and
managed installations enabled. Build from the repository root, then copy the
binary to the monitoring host.

```sh
go -C server build -o bin/admin-watchdog ./cmd/admin-watchdog
server/bin/admin-watchdog -once
```

Supply these values in a protected service environment before the first check.
Use HTTPS and authenticated database transport outside an isolated test.
Treat destination URLs and database credentials as secrets.

| Variable | Purpose |
|---|---|
| `MULTICA_WATCHDOG_API_URL` | Required API base URL. The command appends `/health` and `/readyz`. |
| `MULTICA_WATCHDOG_DATABASE_URL` | Required PostgreSQL URL with explicit user, host and database for the same deployment. |
| `MULTICA_WATCHDOG_MODEL_URL` | Optional internal model gateway health URL returning HTTP 200 and JSON `{"status":"ok"}`. No inference runs. Omission leaves the model out of the snapshot. |
| `MULTICA_WATCHDOG_WEBHOOK_URL` | Optional incident receiver under operator control. Leaving this unset keeps all results local. |
| `MULTICA_WATCHDOG_ESCALATION_URL` | Optional second receiver for escalation and subsequent recovery. Requires the primary webhook. |

Provision a dedicated database login with CONNECT on the target database,
USAGE on the public schema, and only these column grants. Replace
`watchdog_reader` with the login name.

```sql
GRANT SELECT (id, internal, state) ON public.organization TO watchdog_reader;
GRANT SELECT (organization_id, rule, source_state, scan_complete,
              cycle_unknown_count, last_successful_at)
  ON public.admin_alert_detector_state TO watchdog_reader;
```

The client requests read-only transactions and a 2.5 second statement timeout.
Each observation opens a fresh connection and reads at most nine rows
to check all eight rules and detect unexpected extra rows. HTTP
requests have a three second timeout, reject redirects and inspect at most
4 KiB of probe JSON. Only fixed status codes and allowlisted rule names leave
the process. Probe responses, errors, URLs and account data stay out of logs.

## Operation

`-once` prints one JSON snapshot without calling either webhook. Exit codes are
0 for healthy evidence, 1 for an abnormal or uncertain check, and 2 for invalid
configuration. The database check reports direct connectivity. Readiness records
the API's database and migration checks separately. A detector with missing
evidence is `unknown`, an unfinished scan or incomplete source is `incomplete`,
a successful observation older than one minute is `overdue`, an explicit source
failure is `unavailable`, and a failed metadata query is `query_error`. Verify
the reported rule in the admin health view. Confirm a model gateway incident
using its own telemetry before acting on a specific model.

Omit `-once` for continuous checks every 30 seconds. Two consecutive abnormal
samples open one incident for the deployment. Changed evidence triggers an
update after it remains stable for two checks. Five minutes after opening,
an outstanding incident escalates once to the second receiver or the primary
if no second receiver is configured. Two fully healthy samples trigger
recovery. A receiver that received escalation also receives recovery.

Each Webhook POST includes `event_id`, `incident_id`, `event` (`opened`, `updated`,
`escalated`, `recovered`), `time`, `checks` and `escalated`. Deduplicate using
`Idempotency-Key`, which equals `event_id`. A 2xx response acknowledges transport.
Network errors, HTTP 408, 429 and 5xx trigger two more attempts after one and
two seconds. The process reports exhausted attempts on stderr. Route those
logs and missing snapshots to the supervisor. State is in memory, so a restart
can open a new incident for an ongoing outage. There is no persistent replay
or synchronization with the API's alert list. Stop the supervisor to disable
this independent check. It writes no database records.
