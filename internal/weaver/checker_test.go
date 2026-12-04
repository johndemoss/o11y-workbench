package weaver

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/johndemoss/o11y-workbench/internal/weaver/fakeweaver"
)

func TestMain(m *testing.M) {
	fakeweaver.MaybeMain()
	os.Exit(m.Run())
}

const fixtureTrace = `{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"fixture-service"}}]},"scopeSpans":[{"scope":{"name":"fixture-scope"},"spans":[
 {"traceId":"4f2e8c3a1b7d9e5f6a0c2d8e4b6f1a3c","spanId":"1010101010101010","name":"span-to-add","kind":1},
 {"traceId":"4f2e8c3a1b7d9e5f6a0c2d8e4b6f1a3c","spanId":"2020202020202020","name":"span-to-remove","kind":1},
 {"traceId":"4f2e8c3a1b7d9e5f6a0c2d8e4b6f1a3c","spanId":"3030303030303030","name":"span-to-modify","kind":1,"attributes":[{"key":"attr1","value":{"stringValue":"original"}}]}
]}]}]}`

// fakeWeaver points a Config at this test binary acting as the fake Weaver and
// sets the fake's environment. report is a file or a directory of
// report-<n>.json files, one per live-check process.
func fakeWeaver(t *testing.T, mode, report string) Config {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	t.Setenv(fakeweaver.Env, "1")
	t.Setenv(fakeweaver.ModeEnv, mode)
	t.Setenv(fakeweaver.DirEnv, dir)
	t.Setenv(fakeweaver.ReportEnv, report)
	cfg := DefaultConfig()
	cfg.Bin = exe
	cfg.RegistryPath = t.TempDir()
	cfg.RegistryVersion = "1.30.0"
	cfg.StartupTimeout = 5 * time.Second
	cfg.ExportTimeout = 5 * time.Second
	cfg.ReportTimeout = 5 * time.Second
	cfg.TotalTimeout = 15 * time.Second
	cfg.StopGrace = 500 * time.Millisecond
	cfg.HealthInterval = 20 * time.Millisecond
	t.Cleanup(func() { assertNoFakeLeft(t, dir) })
	return cfg
}

// fakeDir reads the fake's state directory from the environment.
func fakeDir(t *testing.T) string {
	t.Helper()
	dir := os.Getenv(fakeweaver.DirEnv)
	if dir == "" {
		t.Fatal("fake weaver dir not set")
	}
	return dir
}

func fakePID(t *testing.T, dir string) int {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(dir, "pid"))
	if err != nil {
		return 0
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(data)))
	return pid
}

func processAlive(pid int) bool {
	if pid <= 0 {
		return false
	}
	return syscall.Kill(pid, 0) == nil
}

func waitGone(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for processAlive(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("fake weaver pid %d is still running", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func assertNoFakeLeft(t *testing.T, dir string) {
	t.Helper()
	if pid := fakePID(t, dir); pid > 0 {
		waitGone(t, pid)
	}
}

func checkOnce(t *testing.T, cfg Config, signal, input, output string) *CheckResult {
	t.Helper()
	c := NewChecker(cfg)
	t.Cleanup(func() { _ = c.Close() })
	if !c.Provisioned() {
		t.Fatalf("checker not provisioned: %s", c.Reason())
	}
	res, err := c.Check(context.Background(), signal, []byte(input), []byte(output))
	if err != nil {
		t.Fatalf("Check: %v", err)
	}
	return res
}

func findGroup(groups []FindingGroup, id, key string) (FindingGroup, bool) {
	for _, g := range groups {
		if g.ID == id && g.Key == key {
			return g, true
		}
	}
	return FindingGroup{}, false
}

// reportDir copies the two fixtures into a fresh report directory: the input's
// live-check process serves report-1.json (before), the output's report-2.json.
func reportDir(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	for _, pair := range [][2]string{{"report-before.json", "report-1.json"}, {"report-after.json", "report-2.json"}} {
		data, err := os.ReadFile(filepath.Join("testdata", pair[0]))
		if err != nil {
			t.Fatal(err)
		}
		mustWrite(t, filepath.Join(dir, pair[1]), data)
	}
	return dir
}

func TestCheck_Lifecycle(t *testing.T) {
	cfg := fakeWeaver(t, "ok", reportDir(t))
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusFindings {
		t.Fatalf("status = %s (%s), want findings", res.Status, res.Message)
	}
	if res.WeaverVersion != "0.28.0" || res.Registry != "semconv 1.30.0" {
		t.Errorf("versions = %q / %q", res.WeaverVersion, res.Registry)
	}
	if res.Checked != (Counts{InputTotal: 3, InputChecked: 3, OutputTotal: 3, OutputChecked: 3}) {
		t.Errorf("checked = %+v", res.Checked)
	}
	if res.Partial {
		t.Errorf("partial = true (%s), want a complete sample", res.PartialReason)
	}
	if len(res.Introduced) != 7 || len(res.Resolved) != 0 || len(res.Unchanged) != 2 {
		t.Errorf("introduced/resolved/unchanged = %d/%d/%d, want 7/0/2", len(res.Introduced), len(res.Resolved), len(res.Unchanged))
	}
	if g, ok := findGroup(res.Introduced, "type_mismatch", "server.port"); !ok || g.Before != 0 || g.After != 3 || g.Level != "violation" || g.Kind != "span attribute" {
		t.Errorf("introduced server.port group = %+v (found %v)", g, ok)
	}
	if g, ok := findGroup(res.Unchanged, "missing_attribute", "attr1"); !ok || g.Before != 1 || g.After != 1 {
		t.Errorf("unchanged attr1 group = %+v (found %v)", g, ok)
	}
	if res.Levels.After["violation"] != 13 || res.Levels.Before["improvement"] != 1 {
		t.Errorf("levels = %+v", res.Levels)
	}
	// Both sides reached the fake, input first, output second.
	names := exportFiles(t, fakeDir(t))
	if strings.Join(names, ",") != "traces-p1-01.json,traces-p2-01.json" {
		t.Fatalf("exports = %v, want one trace export per live-check process", names)
	}
	if pid := fakePID(t, fakeDir(t)); pid > 0 && processAlive(pid) {
		t.Errorf("fake weaver pid %d still running after a finished check", pid)
	}
}

func TestCheck_ResolvedWhenFindingsDisappear(t *testing.T) {
	// The input's live-check process serves the "after" report and the output's
	// the "before" one: every finding is resolved.
	dir := t.TempDir()
	before, _ := os.ReadFile(filepath.Join("testdata", "report-before.json"))
	after, _ := os.ReadFile(filepath.Join("testdata", "report-after.json"))
	mustWrite(t, filepath.Join(dir, "report-1.json"), after)
	mustWrite(t, filepath.Join(dir, "report-2.json"), before)
	cfg := fakeWeaver(t, "ok", dir)
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusFindings || len(res.Introduced) != 0 || len(res.Resolved) != 7 || len(res.Unchanged) != 2 {
		t.Fatalf("status %s introduced/resolved/unchanged = %d/%d/%d, want findings 0/7/2", res.Status, len(res.Introduced), len(res.Resolved), len(res.Unchanged))
	}
}

func TestCheck_NoFindings(t *testing.T) {
	cfg := fakeWeaver(t, "ok", writeReport(t, `{"samples":[],"statistics":{"total_advisories":0,"advice_level_counts":{}}}`))
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusNoFindings {
		t.Fatalf("status = %s, want no_findings", res.Status)
	}
	if len(res.Unchanged) != 0 {
		t.Errorf("unchanged = %d, want 0", len(res.Unchanged))
	}
}

func TestCheck_NoOutputStartsNoWeaver(t *testing.T) {
	cfg := fakeWeaver(t, "ok", "testdata")
	res := checkOnce(t, cfg, "traces", fixtureTrace, `{"resourceSpans":[]}`)
	if res.Status != StatusNoOutput || res.Checked.OutputTotal != 0 || res.Checked.InputTotal != 3 {
		t.Fatalf("status %s, checked %+v", res.Status, res.Checked)
	}
	if _, err := os.Stat(filepath.Join(fakeDir(t), "pid")); !os.IsNotExist(err) {
		t.Error("a Weaver process was started for an empty output")
	}
	if res.Introduced == nil || res.Levels.Before == nil {
		t.Error("lists and maps must be non-nil so the JSON has [] and {}, not null")
	}
}

func TestCheck_PartialSample(t *testing.T) {
	cfg := fakeWeaver(t, "ok", "testdata")
	cfg.SampleCap = 2
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if !res.Partial || res.Checked != (Counts{InputTotal: 3, InputChecked: 2, OutputTotal: 3, OutputChecked: 2}) {
		t.Fatalf("partial %v (%s), checked %+v", res.Partial, res.PartialReason, res.Checked)
	}
	if res.PartialReason != "first 2 of 3 spans in the input checked; first 2 of 3 spans in the final output checked" {
		t.Errorf("partial reason = %q", res.PartialReason)
	}
}

func TestCheck_LargePayloadInOneExport(t *testing.T) {
	cfg := fakeWeaver(t, "ok", writeReport(t, `{"samples":[],"statistics":{"total_advisories":0,"advice_level_counts":{}}}`))
	res := checkOnce(t, cfg, "traces", manySpans(1000), manySpans(1000))
	if res.Status != StatusNoFindings || res.Checked != (Counts{InputTotal: 1000, InputChecked: 1000, OutputTotal: 1000, OutputChecked: 1000}) || res.Partial {
		t.Fatalf("status %s, checked %+v, partial %v", res.Status, res.Checked, res.Partial)
	}
	if names := exportFiles(t, fakeDir(t)); len(names) != 2 {
		t.Errorf("exports = %v, want one per side", names)
	}
	cfg.SampleCap = 999
	res = checkOnce(t, NewCheckerCopy(cfg), "traces", manySpans(1000), manySpans(1000))
	if !res.Partial || res.Checked.OutputChecked != 999 {
		t.Errorf("capped: partial %v, checked %+v", res.Partial, res.Checked)
	}
}

// NewCheckerCopy re-reads a config; it exists so a test can mutate its copy.
func NewCheckerCopy(cfg Config) Config { return cfg }

func TestCheck_AllSignals(t *testing.T) {
	const logs = `{"resourceLogs":[{"resource":{},"scopeLogs":[{"logRecords":[{"traceId":"4f2e8c3a1b7d9e5f6a0c2d8e4b6f1a3c","spanId":"1010101010101010","body":{"stringValue":"hello"},"severityNumber":9}]}]}]}`
	const metrics = `{"resourceMetrics":[{"resource":{},"scopeMetrics":[{"metrics":[{"name":"http.requests","gauge":{"dataPoints":[{"asInt":3}]}},{"name":"cpu.utilization","sum":{"aggregationTemporality":2,"dataPoints":[{"asDouble":0.5}]}}]}]}]}`
	cfg := fakeWeaver(t, "ok", writeReport(t, `{"samples":[],"statistics":{"total_advisories":0,"advice_level_counts":{}}}`))
	for _, tc := range []struct{ signal, payload, noun string }{{"logs", logs, "log records"}, {"metrics", metrics, "metrics"}} {
		res := checkOnce(t, cfg, tc.signal, tc.payload, tc.payload)
		if res.Status != StatusNoFindings || res.Checked.OutputTotal == 0 {
			t.Errorf("%s: status %s, checked %+v", tc.signal, res.Status, res.Checked)
		}
	}
	names := exportFiles(t, fakeDir(t))
	joined := strings.Join(names, ",")
	if !strings.Contains(joined, "logs-") || !strings.Contains(joined, "metrics-") {
		t.Errorf("exports = %v, want log and metric exports", names)
	}
	cfg.SampleCap = 1
	res := checkOnce(t, cfg, "metrics", metrics, metrics)
	if !res.Partial || !strings.Contains(res.PartialReason, "first 1 of 2 metrics") {
		t.Errorf("metrics partial = %v %q", res.Partial, res.PartialReason)
	}
}

func TestCheck_StartupTimeout(t *testing.T) {
	cfg := fakeWeaver(t, "noports", "testdata")
	cfg.StartupTimeout = 700 * time.Millisecond
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusTimeout || !strings.Contains(res.Message, "did not report its listeners within 700ms") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	waitGone(t, fakePID(t, fakeDir(t)))
}

func TestCheck_ReportTimeout(t *testing.T) {
	cfg := fakeWeaver(t, "hang", "testdata")
	cfg.ReportTimeout = 600 * time.Millisecond
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusTimeout || !strings.Contains(res.Message, "did not produce its report within 600ms") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	// A failure at any step carries Weaver's last output, here its start-up lines.
	if !strings.Contains(res.Message, "Weaver's last output:\n") || !strings.Contains(res.Message, "OTLP gRPC listener started") {
		t.Errorf("timeout message lacks Weaver's last output: %q", res.Message)
	}
	waitGone(t, fakePID(t, fakeDir(t)))
}

func TestCheck_ExportCrashCarriesWeaversLastOutput(t *testing.T) {
	cfg := fakeWeaver(t, "crashexport", "testdata")
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusError || !strings.Contains(res.Message, "Weaver failed while checking the executed input") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	if !strings.Contains(res.Message, "traces export crashed on purpose") {
		t.Errorf("error message lacks Weaver's last output: %q", res.Message)
	}
	waitGone(t, fakePID(t, fakeDir(t)))
}

func TestCheck_TotalDeadlineDuringExportIsATimeout(t *testing.T) {
	cfg := fakeWeaver(t, "hangexport", "testdata")
	cfg.ExportTimeout = 10 * time.Second
	cfg.TotalTimeout = 800 * time.Millisecond
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusTimeout || !strings.Contains(res.Message, "the check did not finish within 800ms: weaver was still receiving the export") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	waitGone(t, fakePID(t, fakeDir(t)))
}

func TestCheck_TotalTimeout(t *testing.T) {
	cfg := fakeWeaver(t, "hang", "testdata")
	cfg.ReportTimeout = 10 * time.Second
	cfg.TotalTimeout = 900 * time.Millisecond
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusTimeout || !strings.Contains(res.Message, "did not finish checking the executed input") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	waitGone(t, fakePID(t, fakeDir(t)))
}

func TestCheck_WeaverExitsEarly(t *testing.T) {
	cfg := fakeWeaver(t, "exit", "testdata")
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusError || !strings.Contains(res.Message, "exited before serving (exit status 2)") || !strings.Contains(res.Message, "boom") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	if pid := fakePID(t, fakeDir(t)); processAlive(pid) {
		t.Errorf("fake weaver pid %d still running", pid)
	}
}

func TestCheck_ReportTooLarge(t *testing.T) {
	cfg := fakeWeaver(t, "bigreport", "testdata")
	cfg.MaxReportBytes = 1024
	res := checkOnce(t, cfg, "traces", fixtureTrace, fixtureTrace)
	if res.Status != StatusError || !strings.Contains(res.Message, "exceeds 1024 bytes") || !strings.Contains(res.Message, "Weaver's last output:") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
}

func TestCheck_UndecodablePayloadIsAnErrorStatus(t *testing.T) {
	cfg := fakeWeaver(t, "ok", "testdata")
	res := checkOnce(t, cfg, "traces", `{not json`, fixtureTrace)
	if res.Status != StatusError || !strings.Contains(res.Message, "could not be decoded") {
		t.Fatalf("status %s: %s", res.Status, res.Message)
	}
	if _, err := os.Stat(filepath.Join(fakeDir(t), "pid")); !os.IsNotExist(err) {
		t.Error("a Weaver process was started for an undecodable input")
	}
}

func TestClose_CancelsInFlight(t *testing.T) {
	cfg := fakeWeaver(t, "hang", "testdata")
	cfg.ReportTimeout = time.Minute
	cfg.TotalTimeout = time.Minute
	c := NewChecker(cfg)
	done := make(chan struct{})
	var res *CheckResult
	var err error
	go func() {
		defer close(done)
		res, err = c.Check(context.Background(), "traces", []byte(fixtureTrace), []byte(fixtureTrace))
	}()
	dir := fakeDir(t)
	deadline := time.Now().Add(5 * time.Second)
	for fakePID(t, dir) == 0 {
		if time.Now().After(deadline) {
			t.Fatal("fake weaver never started")
		}
		time.Sleep(10 * time.Millisecond)
	}
	pid := fakePID(t, dir)
	closed := time.Now()
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	if time.Since(closed) > 3*time.Second {
		t.Errorf("Close took %s", time.Since(closed))
	}
	<-done
	if err != context.Canceled || res != nil {
		t.Errorf("Check after Close = (%v, %v), want (nil, context.Canceled)", res, err)
	}
	waitGone(t, pid)
	if _, err := c.Check(context.Background(), "traces", []byte(fixtureTrace), []byte(fixtureTrace)); err != context.Canceled {
		t.Errorf("Check on a closed checker = %v, want context.Canceled", err)
	}
}

func TestCheck_Unavailable(t *testing.T) {
	c := NewChecker(Config{})
	res, err := c.Check(context.Background(), "traces", []byte(fixtureTrace), []byte(fixtureTrace))
	if err != nil || res.Status != StatusUnavailable || !strings.Contains(res.Message, EnvBin) || !strings.Contains(res.Message, EnvRegistry) {
		t.Fatalf("unavailable check = (%+v, %v)", res, err)
	}
}

func TestCheck_CallerCancellationIsAnError(t *testing.T) {
	cfg := fakeWeaver(t, "hang", "testdata")
	c := NewChecker(cfg)
	defer c.Close()
	ctx, cancel := context.WithCancel(context.Background())
	go func() {
		deadline := time.Now().Add(5 * time.Second)
		for fakePID(t, fakeDir(t)) == 0 {
			if time.Now().After(deadline) {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
		cancel()
	}()
	start := time.Now()
	res, err := c.Check(ctx, "traces", []byte(fixtureTrace), []byte(fixtureTrace))
	if err != context.Canceled || res != nil {
		t.Errorf("Check = (%v, %v), want (nil, context.Canceled)", res, err)
	}
	if time.Since(start) > 5*time.Second {
		t.Errorf("cancellation took %s", time.Since(start))
	}
}

func TestParseVersion(t *testing.T) {
	tests := []struct {
		in   string
		want string
		err  string
	}{
		{in: "weaver 0.28.0\n", want: "0.28.0"},
		{in: "weaver 1.2.3", want: "1.2.3"},
		{in: "", err: `unexpected --version output ""`},
		{in: "weaver\n", err: `unexpected --version output "weaver"`},
		{in: "other 1.0.0", err: `unexpected --version output "other 1.0.0"`},
	}
	for _, tc := range tests {
		got, err := parseVersion([]byte(tc.in))
		if tc.err != "" {
			if err == nil || err.Error() != tc.err {
				t.Errorf("parseVersion(%q) error = %v, want %q", tc.in, err, tc.err)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("parseVersion(%q) = %q, %v; want %q", tc.in, got, err, tc.want)
		}
	}
}

func TestWeaverOutput(t *testing.T) {
	out := &weaverOutput{grpcLine: grpcListenerLine, adminLine: adminStopLine, ports: make(chan livePorts, 1)}
	fmt.Fprint(out, "Weaver Registry Live Check\nℹ OTLP gRPC listener started on 127.0.0.1:36555\n  - or POST to http://127.0.0.1:34905/stop\n")
	select {
	case p := <-out.ports:
		if p != (livePorts{grpc: 36555, admin: 34905}) {
			t.Errorf("ports = %+v", p)
		}
	default:
		t.Fatal("ports were not announced")
	}
	fmt.Fprint(out, "partial line without newline")
	if tail := out.tailSuffix(); !strings.Contains(tail, "Weaver Registry Live Check") || !strings.Contains(tail, "partial line without newline") {
		t.Errorf("tail = %q", tail)
	}
	// A long output keeps only the end and never blocks.
	fmt.Fprint(out, strings.Repeat("x\n", 10_000))
	if tail := out.tailSuffix(); strings.Contains(tail, "Registry Live Check") || len(tail) > 700 {
		t.Errorf("tail after 10k lines = %d bytes, still has the start: %v", len(tail), strings.Contains(tail, "Registry Live Check"))
	}
	// The cut never opens with half a rune: with 7-byte lines, cutting 600
	// bytes from the end lands inside the first "⚠" unless it backs up.
	out.tail = []byte(strings.Repeat("⚠ xy\n", 100))
	tail := out.tailSuffix()
	if !strings.HasPrefix(tail, "\nWeaver's last output:\n…⚠ xy") || !utf8.ValidString(tail) {
		t.Errorf("tail does not start at a rune boundary: %q", tail[:40])
	}
	if (&weaverOutput{}).tailSuffix() != "" {
		t.Error("empty output should add nothing")
	}
	// Loopback-only: other hosts are ignored.
	other := &weaverOutput{grpcLine: grpcListenerLine, adminLine: adminStopLine, ports: make(chan livePorts, 1)}
	fmt.Fprint(other, "OTLP gRPC listener started on 0.0.0.0:1\nPOST to http://127.0.0.1:2/stop\n")
	select {
	case p := <-other.ports:
		t.Errorf("ports = %+v for a non-loopback listener", p)
	default:
	}
}

func exportFiles(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(filepath.Join(dir, "exports"))
	if err != nil {
		return nil
	}
	names := make([]string, 0, len(entries))
	for _, e := range entries {
		names = append(names, e.Name())
	}
	return names
}

func writeReport(t *testing.T, content string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "report.json")
	mustWrite(t, path, []byte(content))
	return path
}

func mustWrite(t *testing.T, path string, data []byte) {
	t.Helper()
	if err := os.WriteFile(path, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

// manySpans builds a trace payload with n spans under one resource.
func manySpans(n int) string {
	spans := make([]string, 0, n)
	for i := range n {
		spans = append(spans, fmt.Sprintf(`{"traceId":"4f2e8c3a1b7d9e5f6a0c2d8e4b6f1a3c","spanId":"%016x","name":"span-%d","kind":1}`, i, i))
	}
	return `{"resourceSpans":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"many"}}]},"scopeSpans":[{"scope":{"name":"many"},"spans":[` + strings.Join(spans, ",") + `]}]}]}`
}
