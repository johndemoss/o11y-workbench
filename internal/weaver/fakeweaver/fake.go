// Package fakeweaver is a stand-in for the Weaver binary, used only by tests.
// A test binary calls MaybeMain from its TestMain; when O11Y_FAKE_WEAVER is set
// the process behaves like `weaver registry live-check --input-source otlp
// --output http` on ephemeral loopback ports, records what it receives and
// exits, so the check's whole lifecycle runs in CI without Weaver.
//
// O11Y_FAKE_WEAVER selects the fake; O11Y_FAKE_WEAVER_MODE picks its behaviour:
// ok (default), exit (fail before serving), noports (never announce its ports),
// hang (never answer /stop), hangexport (never answer an export), crashexport
// (print an error and exit on the first export) and bigreport (serve an
// oversized report).
// O11Y_FAKE_WEAVER_DIR holds pid, received exports and the report to serve.
package fakeweaver

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"

	collectorlogsv1 "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	collectormetricsv1 "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	collectortracev1 "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	"google.golang.org/grpc"
	"google.golang.org/protobuf/encoding/protojson"
	"google.golang.org/protobuf/proto"
)

const (
	// Env selects the fake when the test binary is run as a Weaver binary.
	Env = "O11Y_FAKE_WEAVER"
	// ModeEnv names the behaviour: ok, exit, noports, hang or bigreport.
	ModeEnv = "O11Y_FAKE_WEAVER_MODE"
	// DirEnv is the directory for pid, exports and report files.
	DirEnv = "O11Y_FAKE_WEAVER_DIR"
	// ReportEnv is the report file served at GET /report.
	ReportEnv = "O11Y_FAKE_WEAVER_REPORT"
	// VersionEnv overrides the version printed for --version.
	VersionEnv = "O11Y_FAKE_WEAVER_VERSION"
)

// MaybeMain runs the fake and exits when Env is set in the environment; it
// returns immediately otherwise. Call it first in TestMain.
func MaybeMain() {
	if os.Getenv(Env) == "" {
		return
	}
	os.Exit(run())
}

// EnvFor returns the environment variables that turn a test binary into the
// fake for one test.
func EnvFor(mode, dir, report string) map[string]string {
	return map[string]string{
		Env:       "1",
		ModeEnv:   mode,
		DirEnv:    dir,
		ReportEnv: report,
	}
}

func run() int {
	dir := os.Getenv(DirEnv)
	if dir != "" {
		_ = os.MkdirAll(filepath.Join(dir, "exports"), 0o755)
	}
	args := os.Args[1:]
	if len(args) == 1 && args[0] == "--version" {
		fmt.Printf("weaver %s\n", version())
		return 0
	}
	if err := checkArgs(args); err != nil {
		fmt.Fprintln(os.Stderr, "fake weaver:", err)
		return 2
	}
	mode := os.Getenv(ModeEnv)
	seq := 0
	if dir != "" {
		seq = nextSequence(dir)
		_ = os.WriteFile(filepath.Join(dir, "pid"), []byte(strconv.Itoa(os.Getpid())), 0o644)
	}
	if mode == "exit" {
		fmt.Fprintln(os.Stderr, "fake weaver: boom")
		return 2
	}

	record := &recorder{dir: dir, seq: seq, mode: mode, hang: make(chan struct{})}
	grpcLis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake weaver: grpc listen:", err)
		return 2
	}
	srv := grpc.NewServer()
	collectortracev1.RegisterTraceServiceServer(srv, &traceService{recorder: record})
	collectorlogsv1.RegisterLogsServiceServer(srv, &logsService{recorder: record})
	collectormetricsv1.RegisterMetricsServiceServer(srv, &metricsService{recorder: record})
	go func() { _ = srv.Serve(grpcLis) }()

	adminLis, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		fmt.Fprintln(os.Stderr, "fake weaver: admin listen:", err)
		return 2
	}
	if mode != "noports" {
		fmt.Fprintf(os.Stderr, "ℹ OTLP gRPC listener started on %s\n", grpcLis.Addr())
		fmt.Fprintf(os.Stderr, "  - or POST to http://%s/stop\n", adminLis.Addr())
		fmt.Fprintln(os.Stderr, "With --output http: GET /report returns the report.")
	}
	done := make(chan struct{}, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"status":"ready"}`))
	})
	mux.HandleFunc("/stop", func(w http.ResponseWriter, _ *http.Request) {
		if mode == "hang" {
			<-done // only the test's deadline or Close ends this
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"state":"stopped","report":true}`))
	})
	mux.HandleFunc("/report", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if mode == "bigreport" {
			_, _ = w.Write([]byte(`{"samples":[` + strings.Repeat(`{"span":{"name":"x"}},`, 4000) + `{"span":{"name":"y"}}],"statistics":{}}`))
			return
		}
		// A report directory serves report-<n>.json to the n-th live-check
		// process, so the input and the output can be checked differently.
		report := os.Getenv(ReportEnv)
		if st, err := os.Stat(report); err == nil && st.IsDir() {
			report = filepath.Join(report, fmt.Sprintf("report-%d.json", seq))
		}
		data, err := os.ReadFile(report)
		if err != nil {
			http.Error(w, err.Error(), http.StatusInternalServerError)
			return
		}
		_, _ = w.Write(data)
	})
	mux.HandleFunc("/shutdown", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"state":"shutting_down"}`))
		srv.Stop()
		_ = adminLis.Close()
		close(record.hang)
		done <- struct{}{}
	})
	// Weaver prints its registry diagnostics on exit; the real output is about
	// 45 KB, so print enough to prove the pipe is drained.
	defer fmt.Fprintln(os.Stderr, strings.Repeat("⚠ diagnostic line that must never block the pipe\n", 1500))
	err = http.Serve(adminLis, mux)
	if err != nil && !strings.Contains(err.Error(), "closed") {
		return 2
	}
	<-done
	return 0
}

func version() string {
	if v := os.Getenv(VersionEnv); v != "" {
		return v
	}
	return "0.28.0"
}

// nextSequence numbers the live-check processes started for one test.
func nextSequence(dir string) int {
	path := filepath.Join(dir, "seq")
	n := 0
	if data, err := os.ReadFile(path); err == nil {
		n, _ = strconv.Atoi(strings.TrimSpace(string(data)))
	}
	n++
	_ = os.WriteFile(path, []byte(strconv.Itoa(n)), 0o644)
	return n
}

// checkArgs asserts the fake is run the way the checker runs Weaver.
func checkArgs(args []string) error {
	joined := strings.Join(args, " ")
	if !strings.HasPrefix(joined, "registry live-check ") {
		return fmt.Errorf("unexpected arguments %q", joined)
	}
	for _, want := range []string{"--input-source otlp", "--otlp-grpc-address 127.0.0.1", "--otlp-grpc-port 0", "--admin-port 0", "--fail-on none", "--format json", "--output http"} {
		if !strings.Contains(joined, want) {
			return fmt.Errorf("arguments %q lack %q", joined, want)
		}
	}
	return nil
}

// recorder writes every export it receives, so a test can assert which
// payload the checker sent.
type recorder struct {
	dir  string
	seq  int // the n-th live-check process of the test
	n    atomic.Int64
	mode string
	hang chan struct{}
}

// export blocks a crashing or hanging export the way a broken Weaver would.
func (r *recorder) export(service string, msg proto.Message) {
	if r.mode == "crashexport" && r.n.Load() == 0 {
		fmt.Fprintf(os.Stderr, "fake weaver: %s export crashed on purpose\n", service)
		os.Exit(3)
	}
	r.save(service, msg)
	if r.mode == "hangexport" {
		<-r.hang
	}
}

func (r *recorder) save(service string, msg proto.Message) {
	n := r.n.Add(1)
	if r.dir == "" {
		return
	}
	data, err := (protojson.MarshalOptions{}).Marshal(msg)
	if err != nil {
		return
	}
	_ = os.WriteFile(filepath.Join(r.dir, "exports", fmt.Sprintf("%s-p%d-%02d.json", service, r.seq, n)), data, 0o644)
}

type traceService struct {
	collectortracev1.UnimplementedTraceServiceServer
	recorder *recorder
}

func (s *traceService) Export(_ context.Context, req *collectortracev1.ExportTraceServiceRequest) (*collectortracev1.ExportTraceServiceResponse, error) {
	s.recorder.export("traces", req)
	return &collectortracev1.ExportTraceServiceResponse{}, nil
}

type logsService struct {
	collectorlogsv1.UnimplementedLogsServiceServer
	recorder *recorder
}

func (s *logsService) Export(_ context.Context, req *collectorlogsv1.ExportLogsServiceRequest) (*collectorlogsv1.ExportLogsServiceResponse, error) {
	s.recorder.export("logs", req)
	return &collectorlogsv1.ExportLogsServiceResponse{}, nil
}

type metricsService struct {
	collectormetricsv1.UnimplementedMetricsServiceServer
	recorder *recorder
}

func (s *metricsService) Export(_ context.Context, req *collectormetricsv1.ExportMetricsServiceRequest) (*collectormetricsv1.ExportMetricsServiceResponse, error) {
	s.recorder.export("metrics", req)
	return &collectormetricsv1.ExportMetricsServiceResponse{}, nil
}
