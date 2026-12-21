package collaboration

import (
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestZeroDBImportBoundary(t *testing.T) {
	forbiddenPrefixes := []string{
		"github.com/multica-ai/multica/server/pkg/db",
		"github.com/jackc/pgx",
		"github.com/multica-ai/multica/server/internal/service",
		"github.com/multica-ai/multica/server/internal/handler",
		"github.com/multica-ai/multica/server/internal/iteration",
		"github.com/multica-ai/multica/server/internal/util",
		"github.com/multica-ai/multica/server/pkg/llm",
		"net/http",
	}
	const authImport = "github.com/multica-ai/multica/server/internal/auth"
	const rootImport = "github.com/multica-ai/multica/server/internal/collaboration"

	fset := token.NewFileSet()
	checked := 0
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		checked++
		file, err := parser.ParseFile(fset, path, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}
		rel := filepath.ToSlash(path)
		inSubpackage := strings.Contains(rel, "/")
		for _, spec := range file.Imports {
			imp, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				t.Fatalf("unquote import in %s: %v", rel, err)
			}
			for _, prefix := range forbiddenPrefixes {
				if imp == prefix || strings.HasPrefix(imp, prefix+"/") {
					t.Errorf("%s imports forbidden package %q", rel, imp)
				}
			}
			if imp == authImport || strings.HasPrefix(imp, authImport+"/") {
				if rel != "access.go" {
					t.Errorf("%s imports %q; only access.go may import internal/auth", rel, imp)
				}
			}
			if inSubpackage && imp == rootImport {
				// Prevent subpackages from pulling in root access.go -> internal/auth transitively.
				t.Errorf("%s imports root %q, which would transitively pull in internal/auth", rel, imp)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk collaboration package tree: %v", err)
	}
	if checked == 0 {
		t.Fatal("expected to inspect at least one non-test Go file")
	}
}
