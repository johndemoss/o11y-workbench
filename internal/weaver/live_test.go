package weaver

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/johndemoss/o11y-workbench/internal/ottl"
)

// TestLiveCheck runs the real Weaver when O11Y_TEST_WEAVER_BIN and
// O11Y_TEST_WEAVER_REGISTRY (<version>=</path>) say where it is; CI has no
// Weaver and skips.
func TestLiveCheck(t *testing.T) {
	bin, registry := os.Getenv("O11Y_TEST_WEAVER_BIN"), os.Getenv("O11Y_TEST_WEAVER_REGISTRY")
	if bin == "" || registry == "" {
		t.Skip("set O11Y_TEST_WEAVER_BIN and O11Y_TEST_WEAVER_REGISTRY to run the live Weaver check")
	}
	version, path, _ := strings.Cut(registry, "=")
	cfg := DefaultConfig()
	cfg.Bin, cfg.RegistryPath, cfg.RegistryVersion = bin, path, version
	c := NewChecker(cfg)
	defer c.Close()
	if !c.Provisioned() {
		t.Fatalf("not provisioned: %s", c.Reason())
	}
	input := fixtureTrace

	t.Run("no-op pipeline", func(t *testing.T) {
		res, err := c.Check(context.Background(), "traces", []byte(input), []byte(input))
		if err != nil {
			t.Fatal(err)
		}
		if res.Status != StatusFindings || res.WeaverVersion != "0.28.0" {
			t.Fatalf("status %s (%s), weaver %q", res.Status, res.Message, res.WeaverVersion)
		}
		if len(res.Introduced) != 0 || len(res.Resolved) != 0 {
			t.Errorf("a no-op pipeline changed findings: %+v %+v", res.Introduced, res.Resolved)
		}
		if _, ok := findGroup(res.Unchanged, "missing_attribute", "attr1"); !ok {
			t.Errorf("attr1 missing_attribute not unchanged: %+v", res.Unchanged)
		}
	})

	t.Run("provoking transform", func(t *testing.T) {
		pipeline := ottl.Pipeline{
			Stages: []ottl.Stage{{ID: "transform/provoke", Type: ottl.StageTypeTransform, ProcessorRef: "transform/provoke"}},
			Processors: map[string]ottl.ProcessorConfig{
				"transform/provoke": {"trace_statements": []any{map[string]any{"context": "span", "statements": []any{
					`set(attributes["db.system"], "postgresql")`,
					`set(attributes["http.request.method"], "FETCH")`,
					`set(attributes["server.port"], "8080")`,
					`set(attributes["http.status_code"], "200")`,
				}}}},
			},
		}
		res, err := ottl.ExecutePipeline(context.Background(), json.RawMessage(input), pipeline)
		if err != nil {
			t.Fatal(err)
		}
		start := time.Now()
		out, err := c.Check(context.Background(), "traces", []byte(input), res.FinalData)
		if err != nil {
			t.Fatal(err)
		}
		if out.Status != StatusFindings || len(out.Introduced) == 0 {
			t.Fatalf("status %s (%s), %d introduced", out.Status, out.Message, len(out.Introduced))
		}
		if g, ok := findGroup(out.Introduced, "type_mismatch", "server.port"); !ok || g.After != 3 {
			t.Errorf("server.port type_mismatch = %+v (found %v), want after 3", g, ok)
		}
		if g, ok := findGroup(out.Introduced, "undefined_enum_variant", "http.request.method"); !ok || g.Value != "FETCH" || g.Level != "information" {
			t.Errorf("http.request.method = %+v (found %v)", g, ok)
		}
		if len(out.Resolved) != 0 {
			t.Errorf("resolved = %+v", out.Resolved)
		}
		t.Logf("live check of 3 spans took %s", time.Since(start))
	})
}
