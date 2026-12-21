package jsonvalidate

import (
	"encoding/json"
	"go/parser"
	"go/token"
	"io/fs"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
)

func TestReadCanonicalJSON(t *testing.T) {
	val, err := ReadCanonicalJSON([]byte(`{"num":9007199254740993,"items":[1,true,null,"ok"]}`))
	if err != nil {
		t.Fatalf("ReadCanonicalJSON valid: %v", err)
	}
	obj, ok := val.(map[string]any)
	if !ok {
		t.Fatalf("got %T, want map[string]any", val)
	}
	num, ok := obj["num"].(json.Number)
	if !ok || num.String() != "9007199254740993" {
		t.Fatalf("number not preserved as json.Number: %#v", obj["num"])
	}

	// Nesting depth boundary: 64 nested containers is allowed (root=0..64),
	// depth 65 exceeds the cap of 64.
	deep64 := strings.Repeat("[", 64) + "1" + strings.Repeat("]", 64)
	if _, err := ReadCanonicalJSON([]byte(deep64)); err != nil {
		t.Fatalf("depth 64 should succeed: %v", err)
	}
	deep65 := strings.Repeat("[", 65) + "1" + strings.Repeat("]", 65)
	if _, err := ReadCanonicalJSON([]byte(deep65)); err == nil || !strings.Contains(err.Error(), "too deep") {
		t.Fatalf("depth 65 err=%v, want nesting too deep", err)
	}

	for name, raw := range map[string]string{
		"empty":           "",
		"trailing object": `{} {}`,
		"trailing scalar": `{"a":1} 2`,
		"duplicate key":   `{"a":1,"a":2}`,
		"escaped dup key": `{"a":1,"\u0061":2}`,
		"nested dup key":  `{"outer":[{"k":1,"k":2}]}`,
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := ReadCanonicalJSON([]byte(raw)); err == nil {
				t.Fatalf("accepted invalid JSON %s", raw)
			}
		})
	}
}

func TestValidateObjectJSON(t *testing.T) {
	for name, raw := range map[string]string{
		"empty object":  `{}`,
		"nested object": `{"a":{"b":[{"c":1}]},"d":"ok"}`,
	} {
		t.Run("valid/"+name, func(t *testing.T) {
			if err := ValidateObjectJSON([]byte(raw)); err != nil {
				t.Fatalf("rejected valid object %s: %v", raw, err)
			}
		})
	}

	for name, tc := range map[string]struct {
		raw     string
		wantErr string
	}{
		"null root":          {`null`, "request must be an object"},
		"array root":         {`[]`, "request must be an object"},
		"scalar root":        {`"hello"`, "request must be an object"},
		"trailing json":      {`{} {}`, "expected one JSON value"},
		"exact duplicate":    {`{"a":1,"a":2}`, "duplicate field"},
		"ascii case alias":   {`{"ref":"k1","Ref":"k2"}`, "duplicate field alias"},
		"kelvin sign alias":  {`{"k":1,"\u212a":2}`, "duplicate field alias"},
		"long s alias":       {`{"s":1,"\u017f":2}`, "duplicate field alias"},
		"nested array alias": {`{"items":[{"foo":1,"FOO":2}]}`, "duplicate field alias"},
		"excessive nesting":  {strings.Repeat(`{"a":`, 66) + `1` + strings.Repeat(`}`, 66), "too deep"},
	} {
		t.Run("invalid/"+name, func(t *testing.T) {
			err := ValidateObjectJSON([]byte(tc.raw))
			if err == nil {
				t.Fatalf("accepted invalid JSON %s", tc.raw)
			}
			if tc.wantErr != "" && !strings.Contains(err.Error(), tc.wantErr) {
				t.Fatalf("err=%q, want substring %q", err.Error(), tc.wantErr)
			}
		})
	}
}

func TestStdlibOnlyImports(t *testing.T) {
	fset := token.NewFileSet()
	checked := 0
	err := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		if !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		checked++
		file, err := parser.ParseFile(fset, path, nil, parser.ImportsOnly)
		if err != nil {
			t.Fatalf("parse %s: %v", path, err)
		}
		for _, spec := range file.Imports {
			imp, err := strconv.Unquote(spec.Path.Value)
			if err != nil {
				t.Fatalf("unquote import in %s: %v", path, err)
			}
			if strings.Contains(imp, ".") {
				t.Errorf("%s imports non-stdlib package %q", path, imp)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk jsonvalidate package: %v", err)
	}
	if checked == 0 {
		t.Fatal("expected to inspect at least one non-test Go file")
	}
}
