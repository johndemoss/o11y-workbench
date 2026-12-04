package server

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/johndemoss/o11y-workbench/internal/weaver"
	"github.com/johndemoss/o11y-workbench/internal/weaver/fakeweaver"
)

// fakeWeaverConfig builds a checker config that runs this test binary as the
// fake Weaver in mode, serving the before/after report fixtures.
func fakeWeaverConfig(t *testing.T, mode string) (weaver.Config, string) {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	reports := t.TempDir()
	for _, pair := range [][2]string{{"report-before.json", "report-1.json"}, {"report-after.json", "report-2.json"}} {
		data, err := os.ReadFile(filepath.Join("..", "weaver", "testdata", pair[0]))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(reports, pair[1]), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv(fakeweaver.Env, "1")
	t.Setenv(fakeweaver.ModeEnv, mode)
	t.Setenv(fakeweaver.DirEnv, dir)
	t.Setenv(fakeweaver.ReportEnv, reports)
	cfg := weaver.DefaultConfig()
	cfg.Bin, cfg.RegistryPath, cfg.RegistryVersion = exe, t.TempDir(), "1.30.0"
	cfg.StartupTimeout, cfg.ExportTimeout, cfg.ReportTimeout = 5*time.Second, 5*time.Second, 5*time.Second
	cfg.TotalTimeout, cfg.StopGrace, cfg.HealthInterval = 15*time.Second, 500*time.Millisecond, 20*time.Millisecond
	return cfg, dir
}

// provokePipeline is the transform the after-report fixture was produced with.
const provokePipeline = `
stages:
  - id: transform/provoke
    type: transform
    processor_ref: transform/provoke
processors:
  transform/provoke:
    trace_statements:
      - context: span
        statements:
          - set(attributes["db.system"], "postgresql")
          - set(attributes["http.request.method"], "FETCH")
          - set(attributes["server.port"], "8080")
          - set(attributes["http.status_code"], "200")
`

func completedFileRun(t *testing.T, store *RunStore, traceData json.RawMessage) *Run {
	t.Helper()
	run := &Run{ID: fmt.Sprintf("run-%d", runIDCounter.Add(1)), Status: RunStatusCompleted, Output: "file", TraceData: &traceData}
	store.Add(run)
	return run
}

func weaverCheckRequest(t *testing.T, runID, body string) *http.Request {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/api/ottl/pipeline/weaver-check?run_id="+runID, bytes.NewReader([]byte(body)))
	req.Header.Set("Content-Type", "application/x-yaml")
	return req
}

func TestHandlePipelineWeaverCheck_ChecksTheServersOwnOutput(t *testing.T) {
	fixtureData, err := os.ReadFile("../ottl/testdata/pipeline-fixture.json")
	if err != nil {
		t.Fatal(err)
	}
	var fixture struct {
		TraceData json.RawMessage `json:"trace_data"`
	}
	if err := json.Unmarshal(fixtureData, &fixture); err != nil {
		t.Fatal(err)
	}
	cfg, dir := fakeWeaverConfig(t, "ok")
	store := NewRunStore()
	run := completedFileRun(t, store, fixture.TraceData)
	srv := &Server{store: store, pipelineEnabled: true, weaver: weaver.NewChecker(cfg)}

	rr := httptest.NewRecorder()
	srv.handlePipelineWeaverCheck(rr, weaverCheckRequest(t, run.ID, provokePipeline))
	if rr.Code != http.StatusOK {
		t.Fatalf("status %d, body: %s", rr.Code, rr.Body.String())
	}
	var res weaver.CheckResult
	if err := json.Unmarshal(rr.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Status != weaver.StatusFindings || res.Signal != "traces" || res.WeaverVersion != "0.28.0" || res.Registry != "semconv 1.30.0" {
		t.Fatalf("result = %s %s %q %q (%s)", res.Status, res.Signal, res.WeaverVersion, res.Registry, res.Message)
	}
	if res.Checked != (weaver.Counts{InputTotal: 3, InputChecked: 3, OutputTotal: 3, OutputChecked: 3}) {
		t.Errorf("checked = %+v", res.Checked)
	}
	if len(res.Introduced) == 0 || len(res.Unchanged) != 2 || res.Levels.After["violation"] != 13 {
		t.Errorf("introduced %d, unchanged %d, levels %+v", len(res.Introduced), len(res.Unchanged), res.Levels)
	}
	// The input reached Weaver untouched and the final output carried the
	// transform's attributes: the server checked its own re-execution, not a
	// payload from the request (the body was YAML only).
	before, err := os.ReadFile(filepath.Join(dir, "exports", "traces-p1-01.json"))
	if err != nil {
		t.Fatal(err)
	}
	after, err := os.ReadFile(filepath.Join(dir, "exports", "traces-p2-01.json"))
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(before), "server.port") || !strings.Contains(string(after), "server.port") || !strings.Contains(string(after), "FETCH") {
		t.Errorf("exports do not reflect input → transformed output\nbefore: %s\nafter: %s", before, after)
	}
	if strings.Contains(rr.Body.String(), "resourceSpans") {
		t.Error("the response echoed a payload")
	}
}

func TestHandlePipelineWeaverCheck_Eligibility(t *testing.T) {
	cfg, _ := fakeWeaverConfig(t, "ok")
	tests := []struct {
		name   string
		mutate func(*Run)
		want   string
	}{
		{name: "imported", mutate: func(r *Run) { r.Output, r.Scenario = "import", "imported" }, want: "Imported telemetry is not checked"},
		{name: "remote tap", mutate: func(r *Run) { r.Source = "remotetap" }, want: "Remote TAP captures are not checked"},
		{name: "other source", mutate: func(r *Run) { r.Source = "replay" }, want: "Runs from replay are not checked"},
		{name: "otlp destination", mutate: func(r *Run) { r.Output = "otlp" }, want: "Runs sent to an OTLP destination are not checked"},
		{name: "other output", mutate: func(r *Run) { r.Output = "" }, want: "Only runs written to the workbench's file output are checked"},
		{name: "stopped", mutate: func(r *Run) { r.Status = RunStatusStopped }, want: "Only completed runs are checked; this run is stopped"},
		{name: "running", mutate: func(r *Run) { r.Status = RunStatusRunning }, want: "Only completed runs are checked; this run is running"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			data := json.RawMessage(`{"resourceSpans":[]}`)
			store := NewRunStore()
			run := completedFileRun(t, store, data)
			tc.mutate(run)
			srv := &Server{store: store, pipelineEnabled: true, weaver: weaver.NewChecker(cfg)}
			rr := httptest.NewRecorder()
			srv.handlePipelineWeaverCheck(rr, weaverCheckRequest(t, run.ID, provokePipeline))
			if rr.Code != http.StatusOK {
				t.Fatalf("status %d, body: %s", rr.Code, rr.Body.String())
			}
			var res weaver.CheckResult
			if err := json.Unmarshal(rr.Body.Bytes(), &res); err != nil {
				t.Fatal(err)
			}
			if res.Status != weaver.StatusUnavailable || !strings.Contains(res.Message, tc.want) {
				t.Errorf("result = %s %q, want unavailable containing %q", res.Status, res.Message, tc.want)
			}
			if _, err := os.Stat(filepath.Join(os.Getenv(fakeweaver.DirEnv), "pid")); !os.IsNotExist(err) {
				t.Error("a Weaver process was started for an ineligible run")
			}
		})
	}
}

func TestHandlePipelineWeaverCheck_NotProvisioned(t *testing.T) {
	for name, checker := range map[string]*weaver.Checker{"nil": nil, "unconfigured": weaver.NewChecker(weaver.Config{})} {
		t.Run(name, func(t *testing.T) {
			data := json.RawMessage(`{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"a"}]}]}]}`)
			store := NewRunStore()
			run := completedFileRun(t, store, data)
			srv := &Server{store: store, pipelineEnabled: true, weaver: checker}
			rr := httptest.NewRecorder()
			srv.handlePipelineWeaverCheck(rr, weaverCheckRequest(t, run.ID, provokePipeline))
			if rr.Code != http.StatusOK {
				t.Fatalf("status %d, body: %s", rr.Code, rr.Body.String())
			}
			var res weaver.CheckResult
			if err := json.Unmarshal(rr.Body.Bytes(), &res); err != nil {
				t.Fatal(err)
			}
			if res.Status != weaver.StatusUnavailable || !strings.Contains(res.Message, "O11Y_WEAVER_BIN") || !strings.Contains(res.Message, "O11Y_WEAVER_REGISTRY") {
				t.Errorf("result = %s %q", res.Status, res.Message)
			}
		})
	}
}

func TestHandlePipelineWeaverCheck_RequestErrors(t *testing.T) {
	cfg, _ := fakeWeaverConfig(t, "ok")
	data := json.RawMessage(`{"resourceSpans":[]}`)
	store := NewRunStore()
	run := completedFileRun(t, store, data)
	srv := &Server{store: store, pipelineEnabled: true, weaver: weaver.NewChecker(cfg)}
	tests := []struct {
		name   string
		build  func() *http.Request
		server *Server
		status int
	}{
		{name: "disabled", build: func() *http.Request { return weaverCheckRequest(t, run.ID, provokePipeline) }, server: &Server{store: store}, status: http.StatusNotFound},
		{name: "missing run_id", build: func() *http.Request {
			return httptest.NewRequest(http.MethodPost, "/api/ottl/pipeline/weaver-check", strings.NewReader(provokePipeline))
		}, server: srv, status: http.StatusBadRequest},
		{name: "unknown run", build: func() *http.Request { return weaverCheckRequest(t, "run-nope", provokePipeline) }, server: srv, status: http.StatusNotFound},
		{name: "invalid body", build: func() *http.Request {
			req := httptest.NewRequest(http.MethodPost, "/api/ottl/pipeline/weaver-check?run_id="+run.ID, strings.NewReader("{not json"))
			req.Header.Set("Content-Type", "application/json")
			return req
		}, server: srv, status: http.StatusBadRequest},
		{name: "invalid pipeline", build: func() *http.Request {
			return weaverCheckRequest(t, run.ID, "stages:\n  - id: x\n    type: transform\n    processor_ref: missing\nprocessors: {}\n")
		}, server: srv, status: http.StatusBadRequest},
	}
	logOnly := NewRunStore()
	logRun := completedFileRun(t, logOnly, data)
	logRun.TraceData = nil
	tests = append(tests, struct {
		name   string
		build  func() *http.Request
		server *Server
		status int
	}{name: "no trace data", build: func() *http.Request { return weaverCheckRequest(t, logRun.ID, provokePipeline) }, server: &Server{store: logOnly, pipelineEnabled: true, weaver: srv.weaver}, status: http.StatusBadRequest})
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			tc.server.handlePipelineWeaverCheck(rr, tc.build())
			if rr.Code != tc.status {
				t.Errorf("status %d, want %d; body: %s", rr.Code, tc.status, rr.Body.String())
			}
			var body map[string]any
			if err := json.Unmarshal(rr.Body.Bytes(), &body); err != nil || body["error"] == nil {
				t.Errorf("body = %s, want an error object", rr.Body.String())
			}
		})
	}
}

func TestHandlePipelineWeaverCheck_TruncatedCaptureIsPartial(t *testing.T) {
	cfg, _ := fakeWeaverConfig(t, "ok")
	data := json.RawMessage(`{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"a"}]}]}]}`)
	store := NewRunStore()
	run := completedFileRun(t, store, data)
	run.CaptureTruncated, run.CaptureDropped = true, 1200
	srv := &Server{store: store, pipelineEnabled: true, weaver: weaver.NewChecker(cfg)}
	rr := httptest.NewRecorder()
	// The fixtures put findings on the output side, so the status is findings;
	// the truncated retention must be reported beside it.
	srv.handlePipelineWeaverCheck(rr, weaverCheckRequest(t, run.ID, provokePipeline))
	if rr.Code != http.StatusOK {
		t.Fatalf("status %d, body: %s", rr.Code, rr.Body.String())
	}
	var res weaver.CheckResult
	if err := json.Unmarshal(rr.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Status != weaver.StatusFindings || !res.Partial || !strings.Contains(res.PartialReason, "retained capture truncated: 1200 items not retained") {
		t.Errorf("result = %s partial %v %q", res.Status, res.Partial, res.PartialReason)
	}
}

func TestServerClose_StopsWeaverCheckInFlight(t *testing.T) {
	cfg, dir := fakeWeaverConfig(t, "hang")
	data := json.RawMessage(`{"resourceSpans":[{"scopeSpans":[{"spans":[{"name":"a"}]}]}]}`)
	store := NewRunStore()
	run := completedFileRun(t, store, data)
	srv := &Server{store: store, pipelineEnabled: true, weaver: weaver.NewChecker(cfg)}
	done := make(chan *httptest.ResponseRecorder, 1)
	go func() {
		rr := httptest.NewRecorder()
		srv.handlePipelineWeaverCheck(rr, weaverCheckRequest(t, run.ID, provokePipeline))
		done <- rr
	}()
	pidFile := filepath.Join(dir, "pid")
	deadline := time.Now().Add(5 * time.Second)
	for {
		if _, err := os.Stat(pidFile); err == nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("fake weaver never started")
		}
		time.Sleep(10 * time.Millisecond)
	}
	pidBytes, _ := os.ReadFile(pidFile)
	var pid int
	fmt.Sscanf(string(pidBytes), "%d", &pid)
	closed := time.Now()
	if err := srv.Close(); err != nil {
		t.Fatal(err)
	}
	if time.Since(closed) > 3*time.Second {
		t.Errorf("Close took %s", time.Since(closed))
	}
	select {
	case rr := <-done:
		if rr.Body.Len() != 0 {
			t.Errorf("a cancelled check wrote a body: %s", rr.Body.String())
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the handler did not return after Close")
	}
	waitProcessGone(t, pid)
	if err := srv.Close(); err != nil {
		t.Errorf("second Close: %v", err)
	}
}

func waitProcessGone(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for processExists(pid) {
		if time.Now().After(deadline) {
			t.Fatalf("pid %d still running", pid)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func processExists(pid int) bool {
	return syscall.Kill(pid, 0) == nil
}

// Execute infers the signal from a single-signal collector config when the
// request omits it; the check must run on that same signal.
func TestHandlePipelineWeaverCheck_ResolvesSignalLikeExecute(t *testing.T) {
	cfg, dir := fakeWeaverConfig(t, "ok")
	logData := json.RawMessage(`{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"body":{"stringValue":"hello"}}]}]}]}`)
	store := NewRunStore()
	run := &Run{ID: fmt.Sprintf("run-%d", runIDCounter.Add(1)), Status: RunStatusCompleted, Output: "file", LogData: &logData}
	store.Add(run)
	srv := &Server{store: store, pipelineEnabled: true, weaver: weaver.NewChecker(cfg)}
	const config = `receivers:
  otlp:
    protocols:
      grpc:
processors:
  transform/logs:
    log_statements:
      - context: log
        statements:
          - set(attributes["env"], "prod")
exporters:
  debug:
service:
  pipelines:
    logs:
      receivers: [otlp]
      processors: [transform/logs]
      exporters: [debug]
`
	req := httptest.NewRequest(http.MethodPost, "/api/ottl/pipeline/weaver-check?run_id="+run.ID, strings.NewReader(config))
	req.Header.Set("Content-Type", "application/x-yaml")
	rr := httptest.NewRecorder()
	srv.handlePipelineWeaverCheck(rr, req)
	if rr.Code != http.StatusOK {
		t.Fatalf("status %d, body: %s", rr.Code, rr.Body.String())
	}
	var res weaver.CheckResult
	if err := json.Unmarshal(rr.Body.Bytes(), &res); err != nil {
		t.Fatal(err)
	}
	if res.Signal != "logs" || res.Status != weaver.StatusFindings || res.Checked.OutputTotal != 1 {
		t.Errorf("result = %s %s %+v (%s)", res.Status, res.Signal, res.Checked, res.Message)
	}
	if names := exportFiles(dir); strings.Join(names, ",") != "logs-p1-01.json,logs-p2-01.json" {
		t.Errorf("exports = %v, want log exports on both sides", names)
	}
}

func exportFiles(dir string) []string {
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
