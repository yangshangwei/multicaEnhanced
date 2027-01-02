package db

import (
	"context"

	"github.com/jackc/pgx/v5"
)

// A generic prepared plan cannot resolve the created/finished CASE in ORDER BY.
// PostgreSQL then sorts every matching task and joins private metadata before
// the page limit. Use an unnamed parameterized statement just for this query,
// so the planner can choose the matching time index or a point lookup.
func (q *Queries) ListAdminTasksForFilters(ctx context.Context, filters ListAdminTasksParams) ([]ListAdminTasksRow, error) {
	return New(adminTaskDB{q.db}).ListAdminTasks(ctx, filters)
}

type adminTaskDB struct{ DBTX }

func (db adminTaskDB) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return db.DBTX.Query(ctx, sql, append([]any{pgx.QueryExecModeExec}, args...)...)
}
