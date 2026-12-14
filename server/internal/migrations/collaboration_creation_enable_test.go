package migrations

import "testing"

const creationEnableMigration = "925_collaboration_creation_enable"

const creationEnableSetup = `
CREATE TABLE collaboration_execution_gate (
	LIKE public.collaboration_execution_gate INCLUDING DEFAULTS INCLUDING CONSTRAINTS INCLUDING INDEXES
);
ALTER TABLE collaboration_execution_gate ALTER COLUMN creation_enabled SET DEFAULT false;
INSERT INTO collaboration_execution_gate (id, creation_enabled, epoch) VALUES (1, false, 7);
`

func TestCollaborationCreationEnableOpensClosedAndPreservesOtherFields(t *testing.T) {
	for _, tc := range []struct {
		name     string
		creation bool
	}{
		{name: "closed gate opens", creation: false},
		{name: "open gate stays open", creation: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, conn, _ := adminRollbackConnections(t, adminRollbackCase{setup: creationEnableSetup})
			if _, err := conn.Exec(ctx, `UPDATE collaboration_execution_gate SET creation_enabled=$1,
				freeze_operation_id=gen_random_uuid(), freeze_progress=gen_random_uuid() WHERE id=1`, tc.creation); err != nil {
				t.Fatal(err)
			}
			var before, after string
			if err := conn.QueryRow(ctx, `SELECT (to_jsonb(g)-'creation_enabled')::text FROM collaboration_execution_gate g`).Scan(&before); err != nil {
				t.Fatal(err)
			}
			applyMigrationFile(t, ctx, conn, creationEnableMigration+".up.sql")
			var enabled bool
			if err := conn.QueryRow(ctx, `SELECT creation_enabled, (to_jsonb(g)-'creation_enabled')::text FROM collaboration_execution_gate g`).Scan(&enabled, &after); err != nil {
				t.Fatal(err)
			}
			if !enabled {
				t.Fatalf("creation_enabled=false, want true")
			}
			if before != after {
				t.Fatalf("migration changed unrelated gate state: %s -> %s", before, after)
			}
		})
	}
}

func TestCollaborationCreationEnableInsertsMissingRowAndDownPreservesState(t *testing.T) {
	ctx, conn, _ := adminRollbackConnections(t, adminRollbackCase{setup: creationEnableSetup})
	if _, err := conn.Exec(ctx, `DELETE FROM collaboration_execution_gate`); err != nil {
		t.Fatal(err)
	}
	applyMigrationFile(t, ctx, conn, creationEnableMigration+".up.sql")
	var creation, execution, host bool
	if err := conn.QueryRow(ctx, `SELECT creation_enabled, enabled, host_execution_enabled FROM collaboration_execution_gate WHERE id=1`).Scan(&creation, &execution, &host); err != nil {
		t.Fatal(err)
	}
	if !creation || execution || host {
		t.Fatalf("inserted gate row: creation=%t execution=%t host=%t, want true/false/false", creation, execution, host)
	}
	var columnDefault string
	if err := conn.QueryRow(ctx, `SELECT column_default FROM information_schema.columns WHERE table_schema=current_schema()
		AND table_name='collaboration_execution_gate' AND column_name='creation_enabled'`).Scan(&columnDefault); err != nil || columnDefault != "true" {
		t.Fatalf("column default=%q, err=%v", columnDefault, err)
	}
	if _, err := conn.Exec(ctx, `UPDATE collaboration_execution_gate SET creation_enabled=false WHERE id=1`); err != nil {
		t.Fatal(err)
	}
	applyMigrationFile(t, ctx, conn, creationEnableMigration+".down.sql")
	if err := conn.QueryRow(ctx, `SELECT creation_enabled FROM collaboration_execution_gate WHERE id=1`).Scan(&creation); err != nil || creation {
		t.Fatalf("down migration changed stored state: creation=%t, err=%v", creation, err)
	}
}
