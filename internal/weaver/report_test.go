package weaver

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func loadReport(t *testing.T, name string) *report {
	t.Helper()
	data, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	r, err := parseReport(data)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// The fixtures are Weaver 0.28.0 reports for the pipeline fixture, before and
// after a transform that adds deprecated, mistyped and undocumented attributes.
func TestGroupAndDiff(t *testing.T) {
	before := newFindingSet(loadReport(t, "report-before.json"))
	after := newFindingSet(loadReport(t, "report-after.json"))

	if len(before.groups) != 2 {
		t.Fatalf("before has %d groups, want 2: %+v", len(before.groups), before.groups)
	}
	attr1, ok := findGroup(before.groups, "missing_attribute", "attr1")
	if !ok || attr1.Before != 1 || attr1.Level != "violation" || attr1.Kind != "span attribute" || attr1.Message != "Attribute 'attr1' does not exist in the registry." {
		t.Errorf("before attr1 = %+v", attr1)
	}

	introduced, resolved, unchanged := diffFindings(before, after)
	if len(introduced) != 7 || len(resolved) != 0 || len(unchanged) != 2 {
		t.Fatalf("introduced/resolved/unchanged = %d/%d/%d, want 7/0/2", len(introduced), len(resolved), len(unchanged))
	}
	if introduced == nil || resolved == nil || unchanged == nil {
		t.Fatal("partitions must be non-nil so the JSON has [] instead of null")
	}
	// Violations first, then by kind and key.
	// Deprecated advice has no value in its context; enum advice does.
	wantFirst := FindingGroup{Kind: "span attribute", ID: "deprecated", Level: "violation", Key: "db.system", Value: "", Before: 0, After: 3}
	if introduced[0].Kind != wantFirst.Kind || introduced[0].ID != wantFirst.ID || introduced[0].Key != wantFirst.Key || introduced[0].Value != wantFirst.Value || introduced[0].Before != 0 || introduced[0].After != 3 {
		t.Errorf("introduced[0] = %+v, want %+v", introduced[0], wantFirst)
	}
	// The value is part of the signature only where Weaver reports one.
	method, ok := findGroup(introduced, "undefined_enum_variant", "http.request.method")
	if !ok || method.Value != "FETCH" || method.Level != "information" {
		t.Errorf("http.request.method = %+v", method)
	}
	port, ok := findGroup(introduced, "type_mismatch", "server.port")
	if !ok || port.Value != "" {
		t.Errorf("type_mismatch carries no value in its context, got %+v", port)
	}
	for _, g := range unchanged {
		if g.Key != "attr1" || g.Before != 1 || g.After != 1 {
			t.Errorf("unchanged = %+v", g)
		}
	}

	// Reversed, every introduced finding is resolved.
	introduced, resolved, unchanged = diffFindings(after, before)
	if len(introduced) != 0 || len(resolved) != 7 || len(unchanged) != 2 {
		t.Fatalf("reversed: introduced/resolved/unchanged = %d/%d/%d, want 0/7/2", len(introduced), len(resolved), len(unchanged))
	}
	if resolved[0].Before != 3 || resolved[0].After != 0 {
		t.Errorf("resolved[0] = %+v", resolved[0])
	}
}

func TestGroupFindings_KindsAndEntities(t *testing.T) {
	r, err := parseReport([]byte(`{
	  "samples": [
	    {"resource": {"name": "", "attributes": [{"name": "cloud.provider", "value": "o11y-workbench", "live_check_result": {"all_advice": [
	      {"id": "not_stable", "level": "improvement", "message": "not stable", "context": {"attribute_key": "cloud.provider"}},
	      {"id": "undefined_enum_variant", "level": "information", "message": "undocumented", "context": {"attribute_key": "cloud.provider", "attribute_value": "o11y-workbench"}}]}}]}},
	    {"instrumentation_scope": {"name": "scope", "attributes": [], "live_check_result": {"all_advice": [
	      {"id": "scope_advice", "level": "information", "message": "m", "context": null}]}}},
	    {"span": {"name": "root", "attributes": [{"name": "span.depth", "live_check_result": {"all_advice": [
	      {"id": "missing_attribute", "level": "violation", "message": "missing", "context": {"attribute_key": "span.depth"}}]}}]}},
	    {"span": {"name": "root", "attributes": [{"name": "span.depth", "live_check_result": {"all_advice": [
	      {"id": "missing_attribute", "level": "violation", "message": "missing", "context": {"attribute_key": "span.depth"}}]}}]}},
	    {"metric": {"name": "memory.usage", "data_points": [{"attributes": [{"name": "state", "live_check_result": {"all_advice": [
	      {"id": "missing_attribute", "level": "violation", "message": "missing", "context": {"attribute_key": "state"}}]}}], "live_check_result": {"all_advice": [
	      {"id": "low_cardinality", "level": "improvement", "message": "many points", "context": null}]}}], "live_check_result": {"all_advice": [
	      {"id": "missing_metric", "level": "violation", "message": "Metric does not exist in the registry.", "context": null, "signal_name": "memory.usage"}]}}}
	  ],
	  "statistics": {"total_advisories": 7, "advice_level_counts": {"violation": 3, "improvement": 2, "information": 2}}
	}`))
	if err != nil {
		t.Fatal(err)
	}
	set := newFindingSet(r)
	want := map[string]int{
		"resource attribute|not_stable|improvement|cloud.provider|":                           1,
		"resource attribute|undefined_enum_variant|information|cloud.provider|o11y-workbench": 1,
		"instrumentation_scope|scope_advice|information|scope|":                               1,
		"span attribute|missing_attribute|violation|span.depth|":                              2,
		"metric|missing_metric|violation|memory.usage|":                                       1,
		"metric|low_cardinality|improvement|memory.usage|":                                    1,
		"metric attribute|missing_attribute|violation|state|":                                 1,
	}
	got := map[string]int{}
	for _, g := range set.groups {
		got[g.Kind+"|"+g.ID+"|"+g.Level+"|"+g.Key+"|"+g.Value] += g.Before
	}
	for sig, n := range want {
		if got[sig] != n {
			t.Errorf("%s = %d, want %d (all: %v)", sig, got[sig], n, got)
		}
	}
	if len(got) != len(want) {
		t.Errorf("got %d groups, want %d: %v", len(got), len(want), got)
	}
}

func TestParseReport_IgnoresSeenRegistry(t *testing.T) {
	r, err := parseReport([]byte(`{"samples":[],"statistics":{"total_advisories":0,"advice_level_counts":{},"seen_registry_attributes":{"a":0},"seen_registry_metrics":{"m":0}}}`))
	if err != nil || r.Statistics.TotalAdvisories != 0 {
		t.Fatalf("parseReport = %+v, %v", r, err)
	}
	if _, err := parseReport([]byte(`{`)); err == nil {
		t.Error("invalid JSON parsed without an error")
	}
}

func TestUnavailableResultIsEmptyNotNull(t *testing.T) {
	data, err := json.Marshal(Unavailable("traces", "not provisioned", "", ""))
	if err != nil {
		t.Fatal(err)
	}
	got := string(data)
	for _, want := range []string{`"status":"unavailable"`, `"introduced":[]`, `"resolved":[]`, `"unchanged":[]`, `"levels":{"before":{},"after":{}}`} {
		if !strings.Contains(got, want) {
			t.Errorf("Unavailable JSON lacks %s: %s", want, got)
		}
	}
	if strings.Contains(got, "null") {
		t.Errorf("Unavailable JSON has a null: %s", got)
	}
}
