package weaver

import (
	"bytes"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
)

// Status is the outcome of one check. Everything Weaver does is reported as a
// status, never as a request failure, so a Weaver problem can never hide the
// transformed payload the card sits beside.
type Status string

const (
	StatusFindings    Status = "findings"    // the final output has findings
	StatusNoFindings  Status = "no_findings" // checked; Weaver reports nothing
	StatusNoOutput    Status = "no_output"   // the pipeline produced nothing to check
	StatusUnavailable Status = "unavailable" // not provisioned, or the run is not eligible
	StatusTimeout     Status = "timeout"     // a deadline passed before a report was read
	StatusError       Status = "error"       // Weaver failed; Message carries its last output
)

// CheckResult is what the Results card renders. The Go struct is the source of
// truth; pipeline-ui mirrors it as interfaces.
type CheckResult struct {
	Status        Status         `json:"status"`
	Message       string         `json:"message,omitempty"`
	Signal        string         `json:"signal"`
	WeaverVersion string         `json:"weaver_version,omitempty"`
	Registry      string         `json:"registry,omitempty"`
	DurationMs    int64          `json:"duration_ms"`
	Checked       Counts         `json:"checked"`
	Partial       bool           `json:"partial,omitempty"`
	PartialReason string         `json:"partial_reason,omitempty"`
	Levels        LevelCounts    `json:"levels"`
	Introduced    []FindingGroup `json:"introduced"`
	Resolved      []FindingGroup `json:"resolved"`
	Unchanged     []FindingGroup `json:"unchanged"`
}

// Unavailable is the result of a check that cannot run: not provisioned, or a
// run the check does not cover. Its lists and maps are empty, not null, like
// every other result.
func Unavailable(signal, message, weaverVersion, registry string) *CheckResult {
	return &CheckResult{
		Status:        StatusUnavailable,
		Message:       message,
		Signal:        signal,
		WeaverVersion: weaverVersion,
		Registry:      registry,
		Levels:        LevelCounts{Before: map[string]int{}, After: map[string]int{}},
		Introduced:    []FindingGroup{},
		Resolved:      []FindingGroup{},
		Unchanged:     []FindingGroup{},
	}
}

// Counts says how many entities each side held and how many were checked.
// Entities are spans, log records or metrics.
type Counts struct {
	InputTotal    int `json:"input_total"`
	InputChecked  int `json:"input_checked"`
	OutputTotal   int `json:"output_total"`
	OutputChecked int `json:"output_checked"`
}

// LevelCounts are Weaver's own advice counts per level in the input and output.
type LevelCounts struct {
	Before map[string]int `json:"before"`
	After  map[string]int `json:"after"`
}

// FindingGroup bundles the findings that share one signature. Before and After
// are the occurrence counts in the executed input and in the final output.
type FindingGroup struct {
	Kind    string `json:"kind"`            // resource, resource attribute, span, span attribute, log, log attribute, metric, metric attribute
	ID      string `json:"id"`              // Weaver's advice id, e.g. missing_attribute or type_mismatch
	Level   string `json:"level"`           // violation, improvement or information
	Key     string `json:"key"`             // attribute key or metric name; empty for the entity itself
	Value   string `json:"value,omitempty"` // the offending value, for advice that depends on it
	Message string `json:"message"`         // Weaver's message
	Before  int    `json:"before"`
	After   int    `json:"after"`
}

func (g FindingGroup) signature() string {
	return strings.Join([]string{g.Kind, g.ID, g.Level, g.Key, g.Value}, "\x00")
}

// report is the part of Weaver's live-check report the check reads. The
// seen_registry_* maps are deliberately absent: they are most of the bytes and
// carry no findings.
type report struct {
	Samples    []sample `json:"samples"`
	Statistics struct {
		TotalAdvisories   int            `json:"total_advisories"`
		AdviceLevelCounts map[string]int `json:"advice_level_counts"`
	} `json:"statistics"`
}

// sample is one checked entity. Exactly one field is set.
type sample struct {
	Resource             *entity `json:"resource"`
	InstrumentationScope *entity `json:"instrumentation_scope"`
	Span                 *entity `json:"span"`
	Log                  *entity `json:"log"`
	Metric               *entity `json:"metric"`
}

type entity struct {
	Name       string      `json:"name"`
	Attributes []attribute `json:"attributes"`
	DataPoints []entity    `json:"data_points"` // metric data points carry attributes and advice of their own
	LiveCheck  liveCheck   `json:"live_check_result"`
}

type attribute struct {
	Name      string    `json:"name"`
	LiveCheck liveCheck `json:"live_check_result"`
}

type liveCheck struct {
	AllAdvice []advice `json:"all_advice"`
}

type advice struct {
	ID         string         `json:"id"`
	Level      string         `json:"level"`
	Message    string         `json:"message"`
	Context    map[string]any `json:"context"`
	SignalName string         `json:"signal_name"`
}

func parseReport(data []byte) (*report, error) {
	var r report
	if err := json.Unmarshal(data, &r); err != nil {
		return nil, fmt.Errorf("parse weaver report: %w", err)
	}
	return &r, nil
}

// findingSet is one side's findings: every group with its occurrence count in
// Before, sorted the same way on both sides.
type findingSet struct {
	groups []FindingGroup
}

// newFindingSet counts every advisory in the report by signature. Attributes
// are reported under "<entity> attribute" with the attribute key; advice on the
// entity itself uses the advice's attribute key when it has one (Weaver puts the
// metric name there for missing_metric), else the entity's name.
func newFindingSet(r *report) *findingSet {
	counts := make(map[string]*FindingGroup)
	var order []string
	add := func(kind string, a advice, key string) {
		g := FindingGroup{Kind: kind, ID: a.ID, Level: a.Level, Key: key, Value: stringOr(a.Context["attribute_value"]), Message: a.Message}
		sig := g.signature()
		if counts[sig] == nil {
			counts[sig] = &g
			order = append(order, sig)
		}
		counts[sig].Before++
	}
	var walk func(kind string, e *entity, owner string)
	walk = func(kind string, e *entity, owner string) {
		for _, a := range e.LiveCheck.AllAdvice {
			key := stringOr(a.Context["attribute_key"])
			if key == "" {
				key = a.SignalName
			}
			if key == "" {
				key = e.Name
			}
			if key == "" {
				key = owner // a metric data point belongs to the metric's name
			}
			add(kind, a, key)
		}
		for _, at := range e.Attributes {
			for _, a := range at.LiveCheck.AllAdvice {
				add(kind+" attribute", a, at.Name)
			}
		}
		for _, dp := range e.DataPoints {
			walk(kind, &dp, e.Name)
		}
	}
	for _, s := range r.Samples {
		for _, k := range []struct {
			name string
			e    *entity
		}{
			{"resource", s.Resource},
			{"instrumentation_scope", s.InstrumentationScope},
			{"span", s.Span},
			{"log", s.Log},
			{"metric", s.Metric},
		} {
			if k.e != nil {
				walk(k.name, k.e, "")
			}
		}
	}
	set := &findingSet{groups: make([]FindingGroup, 0, len(order))}
	for _, sig := range order {
		set.groups = append(set.groups, *counts[sig])
	}
	sortGroups(set.groups)
	return set
}

func (s *findingSet) count(sig string) int {
	for _, g := range s.groups {
		if g.signature() == sig {
			return g.Before
		}
	}
	return 0
}

// diffFindings partitions the union of both sides. A group is introduced when
// the output has more occurrences than the input, resolved when it has fewer,
// and unchanged when the counts match.
func diffFindings(before, after *findingSet) (introduced, resolved, unchanged []FindingGroup) {
	introduced, resolved, unchanged = []FindingGroup{}, []FindingGroup{}, []FindingGroup{}
	seen := make(map[string]bool, len(before.groups)+len(after.groups))
	for _, side := range []*findingSet{before, after} {
		for _, g := range side.groups {
			sig := g.signature()
			if seen[sig] {
				continue
			}
			seen[sig] = true
			g.Before, g.After = before.count(sig), after.count(sig)
			switch {
			case g.After > g.Before:
				introduced = append(introduced, g)
			case g.After < g.Before:
				resolved = append(resolved, g)
			default:
				unchanged = append(unchanged, g)
			}
		}
	}
	sortGroups(introduced)
	sortGroups(resolved)
	sortGroups(unchanged)
	return introduced, resolved, unchanged
}

var levelRank = map[string]int{"violation": 0, "improvement": 1, "information": 2}

func sortGroups(groups []FindingGroup) {
	sort.SliceStable(groups, func(i, j int) bool {
		a, b := groups[i], groups[j]
		if levelRank[a.Level] != levelRank[b.Level] {
			return levelRank[a.Level] < levelRank[b.Level]
		}
		if a.Kind != b.Kind {
			return a.Kind < b.Kind
		}
		if a.Key != b.Key {
			return a.Key < b.Key
		}
		if a.ID != b.ID {
			return a.ID < b.ID
		}
		return a.Value < b.Value
	})
}

// stringOr renders a scalar context value; anything else is empty.
func stringOr(v any) string {
	switch x := v.(type) {
	case string:
		return x
	case float64:
		var b bytes.Buffer
		fmt.Fprintf(&b, "%g", x)
		return b.String()
	case json.Number:
		return x.String()
	case bool:
		if x {
			return "true"
		}
		return "false"
	default:
		return ""
	}
}
