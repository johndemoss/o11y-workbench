package weaver

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

// Checker runs Weaver live checks, one at a time. NewChecker returns one that is
// either ready or unavailable with a reason; both are safe to call.
type Checker struct {
	cfg     Config
	version string
	reason  string
	client  *http.Client

	mu        sync.Mutex
	closed    bool
	wg        sync.WaitGroup
	ctx       context.Context
	cancel    context.CancelFunc
	slot      chan struct{}
	closeOnce sync.Once
}

// NewChecker resolves cfg into a ready or unavailable checker; it never fails.
// An unavailable checker reports Reason from every Check.
func NewChecker(cfg Config) *Checker {
	cfg = cfg.withDefaults()
	ctx, cancel := context.WithCancel(context.Background())
	c := &Checker{
		cfg:    cfg,
		ctx:    ctx,
		cancel: cancel,
		slot:   make(chan struct{}, 1),
		client: &http.Client{Transport: loopbackTransport()},
	}
	c.version, c.reason = cfg.validate(c.readVersion)
	if c.reason != "" {
		log.Printf("weaver: check unavailable: %s", c.reason)
	} else {
		log.Printf("weaver: check ready with weaver %s and registry %s", c.version, c.Registry())
	}
	return c
}

// Provisioned reports whether checks can run on this server.
func (c *Checker) Provisioned() bool { return c.reason == "" }

// Reason explains why checks are unavailable, or is empty.
func (c *Checker) Reason() string { return c.reason }

// Version is the Weaver version verified at start-up, or empty.
func (c *Checker) Version() string { return c.version }

// Registry names the provisioned registry, e.g. "semconv 1.30.0".
func (c *Checker) Registry() string {
	if c.cfg.RegistryVersion == "" {
		return ""
	}
	return "semconv " + c.cfg.RegistryVersion
}

// Close cancels a check in flight, waits for its Weaver process to be reaped and
// makes later checks fail with context.Canceled. Idempotent.
func (c *Checker) Close() error {
	c.closeOnce.Do(func() {
		c.mu.Lock()
		c.closed = true
		c.mu.Unlock()
		c.cancel()
		c.wg.Wait()
	})
	return nil
}

// Check runs Weaver on the executed input and on the final output of one
// signal and returns what the pipeline did to the findings. Weaver's own
// failures come back as a result status; only the caller's cancellation (or
// Close) is an error.
func (c *Checker) Check(ctx context.Context, signal string, input, output []byte) (*CheckResult, error) {
	if signal == "" {
		signal = "traces"
	}
	if !c.Provisioned() {
		return Unavailable(signal, c.reason, c.version, c.Registry()), nil
	}
	select {
	case c.slot <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-c.slot }()
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, context.Canceled
	}
	c.wg.Add(1)
	c.mu.Unlock()
	defer c.wg.Done()

	caller := ctx
	ctx, cancel := context.WithTimeout(ctx, c.cfg.TotalTimeout)
	defer cancel()
	stop := context.AfterFunc(c.ctx, cancel)
	defer stop()

	start := time.Now()
	res, err := c.check(ctx, signal, input, output)
	if caller.Err() != nil || c.ctx.Err() != nil {
		// The request is gone or the checker is closing; nobody is waiting.
		return nil, context.Canceled
	}
	if res != nil {
		res.DurationMs = time.Since(start).Milliseconds()
	}
	return res, err
}

func (c *Checker) check(ctx context.Context, signal string, input, output []byte) (*CheckResult, error) {
	res := &CheckResult{
		Status:        StatusError,
		Signal:        signal,
		Registry:      c.Registry(),
		WeaverVersion: c.version,
		Levels:        LevelCounts{Before: map[string]int{}, After: map[string]int{}},
		Introduced:    []FindingGroup{},
		Resolved:      []FindingGroup{},
		Unchanged:     []FindingGroup{},
	}
	in, err := decodeSignal(signal, input)
	if err != nil {
		res.Message = "The executed input could not be decoded: " + err.Error()
		return res, nil
	}
	out, err := decodeSignal(signal, output)
	if err != nil {
		res.Message = "The final output could not be decoded: " + err.Error()
		return res, nil
	}
	res.Checked.InputTotal, res.Checked.OutputTotal = in.count(), out.count()
	if res.Checked.OutputTotal == 0 {
		res.Status = StatusNoOutput
		res.Message = "The pipeline produced no output to check."
		return res, nil
	}
	in.truncate(c.cfg.SampleCap)
	out.truncate(c.cfg.SampleCap)
	res.Checked.InputChecked, res.Checked.OutputChecked = in.count(), out.count()
	if reason := sampleReason(res.Checked, entityNoun(signal)); reason != "" {
		res.Partial, res.PartialReason = true, reason
	}

	before, err := c.runLiveCheck(ctx, in)
	if err != nil {
		return c.failed(res, "executed input", err)
	}
	after, err := c.runLiveCheck(ctx, out)
	if err != nil {
		return c.failed(res, "final output", err)
	}
	res.Levels = LevelCounts{Before: orEmpty(before.Statistics.AdviceLevelCounts), After: orEmpty(after.Statistics.AdviceLevelCounts)}
	res.Introduced, res.Resolved, res.Unchanged = diffFindings(newFindingSet(before), newFindingSet(after))
	if after.Statistics.TotalAdvisories == 0 {
		res.Status = StatusNoFindings
		res.Message = "Weaver reports no findings in the final output."
	} else {
		res.Status = StatusFindings
	}
	return res, nil
}

// failed turns a Weaver failure into a result status. A deadline is a timeout;
// the caller's cancellation stays an error so nothing is reported for a request
// that is gone.
func (c *Checker) failed(res *CheckResult, side string, err error) (*CheckResult, error) {
	switch {
	case errors.Is(err, context.Canceled):
		return nil, context.Canceled
	case errors.Is(err, context.DeadlineExceeded):
		res.Status = StatusTimeout
		res.Message = fmt.Sprintf("Weaver did not finish checking the %s: %v.", side, err)
	default:
		res.Status = StatusError
		res.Message = fmt.Sprintf("Weaver failed while checking the %s: %v", side, err)
	}
	return res, nil
}

func entityNoun(signal string) string {
	switch signal {
	case "logs":
		return "log records"
	case "metrics":
		return "metrics"
	default:
		return "spans"
	}
}

// sampleReason describes a check that did not cover everything it was given.
func sampleReason(counts Counts, noun string) string {
	var parts []string
	if counts.InputChecked < counts.InputTotal {
		parts = append(parts, fmt.Sprintf("first %d of %d %s in the input checked", counts.InputChecked, counts.InputTotal, noun))
	}
	if counts.OutputChecked < counts.OutputTotal {
		parts = append(parts, fmt.Sprintf("first %d of %d %s in the final output checked", counts.OutputChecked, counts.OutputTotal, noun))
	}
	return strings.Join(parts, "; ")
}

func orEmpty(m map[string]int) map[string]int {
	if m == nil {
		return map[string]int{}
	}
	return m
}

func (c *Checker) readVersion() (string, error) {
	ctx, cancel := context.WithTimeout(c.ctx, 5*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, c.cfg.Bin, "--version").Output()
	if err != nil {
		return "", fmt.Errorf("%s --version: %w", c.cfg.Bin, err)
	}
	return parseVersion(out)
}

// parseVersion reads the "weaver 0.28.0" printed by `weaver --version`.
func parseVersion(out []byte) (string, error) {
	fields := strings.Fields(string(out))
	if len(fields) != 2 || fields[0] != "weaver" {
		return "", fmt.Errorf("unexpected --version output %q", strings.TrimSpace(string(out)))
	}
	return fields[1], nil
}

func (cfg Config) withDefaults() Config {
	d := DefaultConfig()
	if cfg.SampleCap <= 0 {
		cfg.SampleCap = d.SampleCap
	}
	if cfg.MaxReportBytes <= 0 {
		cfg.MaxReportBytes = d.MaxReportBytes
	}
	if cfg.StartupTimeout <= 0 {
		cfg.StartupTimeout = d.StartupTimeout
	}
	if cfg.ExportTimeout <= 0 {
		cfg.ExportTimeout = d.ExportTimeout
	}
	if cfg.ReportTimeout <= 0 {
		cfg.ReportTimeout = d.ReportTimeout
	}
	if cfg.TotalTimeout <= 0 {
		cfg.TotalTimeout = d.TotalTimeout
	}
	if cfg.StopGrace <= 0 {
		cfg.StopGrace = d.StopGrace
	}
	if cfg.HealthInterval <= 0 {
		cfg.HealthInterval = d.HealthInterval
	}
	return cfg
}

// loopbackTransport never consults a proxy for the admin port.
func loopbackTransport() http.RoundTripper {
	t := http.DefaultTransport.(*http.Transport).Clone()
	t.Proxy = nil
	return t
}

// Weaver 0.28.0 announces both listeners on stderr before serving. With
// --quiet it prints nothing, so the lines are the only way to learn the ports
// it picked.
var (
	grpcListenerLine = regexp.MustCompile(`OTLP gRPC listener started on 127\.0\.0\.1:(\d{1,5})`)
	adminStopLine    = regexp.MustCompile(`POST to http://127\.0\.0\.1:(\d{1,5})/stop`)
)

type livePorts struct{ grpc, admin int }

// runLiveCheck starts one Weaver process, pushes the payload over OTLP/gRPC,
// reads the report and shuts the process down. The process is gone when this
// returns, whatever happened, and every failure carries Weaver's last output.
func (c *Checker) runLiveCheck(ctx context.Context, p signalPayload) (rep *report, retErr error) {
	runCtx, cancelRun := context.WithCancel(ctx)
	cmd := exec.CommandContext(runCtx, c.cfg.Bin, "registry", "live-check",
		"-r", c.cfg.RegistryPath,
		"--input-source", "otlp",
		"--otlp-grpc-address", "127.0.0.1",
		"--otlp-grpc-port", "0",
		"--admin-port", "0",
		"--fail-on", "none",
		"--format", "json",
		"--output", "http",
	)
	// SIGTERM first, like the OTTL workers; Wait kills after StopGrace.
	cmd.Cancel = func() error { return cmd.Process.Signal(syscall.SIGTERM) }
	cmd.WaitDelay = c.cfg.StopGrace
	out := &weaverOutput{grpcLine: grpcListenerLine, adminLine: adminStopLine, ports: make(chan livePorts, 1)}
	cmd.Stderr = out
	cmd.Stdout = io.Discard
	if err := cmd.Start(); err != nil {
		cancelRun()
		return nil, fmt.Errorf("start weaver: %w", err)
	}
	exited := make(chan struct{})
	var waitErr error
	go func() {
		waitErr = cmd.Wait()
		close(exited)
	}()
	defer func() {
		cancelRun()
		<-exited
		if retErr != nil && !errors.Is(retErr, context.Canceled) {
			// Whatever went wrong, Weaver's last words explain it best.
			retErr = fmt.Errorf("%w%s", retErr, out.tailSuffix())
		}
	}()
	summary := func() string { return exitSummary(waitErr) }

	// Start-up: both ports, or an early exit, within StartupTimeout.
	startupCtx, cancelStartup := context.WithTimeout(ctx, c.cfg.StartupTimeout)
	defer cancelStartup()
	var ports livePorts
	select {
	case ports = <-out.ports:
	case <-exited:
		return nil, fmt.Errorf("it exited before serving (%v)", summary())
	case <-startupCtx.Done():
		if ctx.Err() != nil {
			return nil, c.totalErr(ctx, "starting")
		}
		return nil, &stepTimeout{fmt.Sprintf("it did not report its listeners within %s", c.cfg.StartupTimeout)}
	}
	if err := c.waitHealthy(ctx, startupCtx, ports.admin, exited, summary); err != nil {
		return nil, err
	}

	exportCtx, cancelExport := context.WithTimeout(ctx, c.cfg.ExportTimeout)
	defer cancelExport()
	if err := p.export(exportCtx, fmt.Sprintf("127.0.0.1:%d", ports.grpc)); err != nil {
		if exportCtx.Err() != nil {
			if ctx.Err() != nil {
				return nil, c.totalErr(ctx, "receiving the export")
			}
			return nil, &stepTimeout{fmt.Sprintf("the export to Weaver did not finish within %s", c.cfg.ExportTimeout)}
		}
		return nil, err
	}

	// POST /stop returns once the report is ready; Weaver gives it no timeout
	// of its own, so the client deadline is the only bound.
	reportCtx, cancelReport := context.WithTimeout(ctx, c.cfg.ReportTimeout)
	defer cancelReport()
	if _, err := c.post(reportCtx, ports.admin, "stop"); err != nil {
		if reportCtx.Err() != nil {
			if ctx.Err() != nil {
				return nil, c.totalErr(ctx, "producing its report")
			}
			return nil, &stepTimeout{fmt.Sprintf("it did not produce its report within %s", c.cfg.ReportTimeout)}
		}
		return nil, fmt.Errorf("stop weaver: %w", err)
	}
	data, err := c.getReport(reportCtx, ports.admin)
	if err != nil {
		if ctx.Err() != nil {
			return nil, c.totalErr(ctx, "serving its report")
		}
		return nil, err
	}
	// Weaver exits on its own terms after /shutdown; the deferred reap covers a
	// process that does not.
	shutdownCtx, cancelShutdown := context.WithTimeout(ctx, 5*time.Second)
	defer cancelShutdown()
	_, _ = c.post(shutdownCtx, ports.admin, "shutdown")
	return parseReport(data)
}

// totalErr explains a step cut off by the whole check's deadline rather than
// its own; a cancelled caller keeps its error.
func (c *Checker) totalErr(ctx context.Context, step string) error {
	if errors.Is(ctx.Err(), context.DeadlineExceeded) {
		return &stepTimeout{fmt.Sprintf("the check did not finish within %s: weaver was still %s", c.cfg.TotalTimeout, step)}
	}
	return ctx.Err()
}

// waitHealthy polls GET /health until Weaver reports ready, the process exits
// or the start-up deadline passes. parent tells a cancelled caller from a
// start-up that ran out of time.
func (c *Checker) waitHealthy(parent, startupCtx context.Context, admin int, exited <-chan struct{}, summary func() string) error {
	url := fmt.Sprintf("http://127.0.0.1:%d/health", admin)
	poll := time.NewTicker(c.cfg.HealthInterval)
	defer poll.Stop()
	for {
		if c.isHealthy(startupCtx, url) {
			return nil
		}
		select {
		case <-startupCtx.Done():
			if parent.Err() != nil {
				return c.totalErr(parent, "starting")
			}
			return &stepTimeout{fmt.Sprintf("it did not report ready within %s", c.cfg.StartupTimeout)}
		case <-exited:
			return fmt.Errorf("it exited before reporting ready (%v)", summary())
		case <-poll.C:
		}
	}
}

// isHealthy is true once GET /health answers ready; any other answer means
// "poll again".
func (c *Checker) isHealthy(ctx context.Context, url string) bool {
	reqCtx, cancel := context.WithTimeout(ctx, time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, url, nil)
	if err != nil {
		return false
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
	return resp.StatusCode == http.StatusOK && strings.Contains(string(body), `"ready"`)
}

// post calls one admin endpoint and returns its body.
func (c *Checker) post(ctx context.Context, admin int, path string) ([]byte, error) {
	url := fmt.Sprintf("http://127.0.0.1:%d/%s", admin, path)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, nil)
	if err != nil {
		return nil, fmt.Errorf("build %s request: %w", path, err)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("POST /%s: %w", path, err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if err != nil {
		return nil, fmt.Errorf("POST /%s: read response: %w", path, err)
	}
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return nil, fmt.Errorf("POST /%s: weaver answered %s: %s", path, resp.Status, strings.TrimSpace(string(body)))
	}
	return body, nil
}

// getReport reads GET /report, bounded by MaxReportBytes.
func (c *Checker) getReport(ctx context.Context, admin int) ([]byte, error) {
	url := fmt.Sprintf("http://127.0.0.1:%d/report", admin)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return nil, fmt.Errorf("build report request: %w", err)
	}
	resp, err := c.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("GET /report: %w", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		return nil, fmt.Errorf("GET /report: weaver answered %s: %s", resp.Status, strings.TrimSpace(string(body)))
	}
	data, err := io.ReadAll(io.LimitReader(resp.Body, c.cfg.MaxReportBytes+1))
	if err != nil {
		return nil, fmt.Errorf("GET /report: read report: %w", err)
	}
	if int64(len(data)) > c.cfg.MaxReportBytes {
		return nil, fmt.Errorf("GET /report: the report exceeds %d bytes", c.cfg.MaxReportBytes)
	}
	return data, nil
}

// stepTimeout names the step that ran out of time and unwraps to the context's
// deadline error, so callers classify it without the raw "context deadline
// exceeded" text.
type stepTimeout struct{ msg string }

func (e *stepTimeout) Error() string { return e.msg }

func (e *stepTimeout) Unwrap() error { return context.DeadlineExceeded }

func exitSummary(err error) string {
	if err == nil {
		return "exit 0"
	}
	return err.Error()
}

// weaverOutput drains Weaver's stderr: it catches the two loopback listener
// lines announced at start-up and keeps the last few kilobytes of the rest,
// because the registry diagnostics Weaver prints on exit are about 45 KB and
// must never block the process on a full pipe.
type weaverOutput struct {
	grpcLine  *regexp.Regexp
	adminLine *regexp.Regexp
	ports     chan livePorts

	mu      sync.Mutex
	pending []byte
	tail    []byte
	grpc    int
	admin   int
}

const (
	tailKeep    = 2 << 10 // kept from Weaver's stderr
	messageTail = 600     // characters of it that go into a message
)

func (o *weaverOutput) Write(p []byte) (int, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.tail = append(o.tail, p...)
	if len(o.tail) > tailKeep {
		o.tail = append(o.tail[:0], o.tail[len(o.tail)-tailKeep:]...)
	}
	o.pending = append(o.pending, p...)
	for {
		i := bytes.IndexByte(o.pending, '\n')
		if i < 0 {
			break
		}
		o.inspect(o.pending[:i])
		o.pending = o.pending[i+1:]
	}
	return len(p), nil
}

func (o *weaverOutput) inspect(line []byte) {
	if m := o.grpcLine.FindSubmatch(line); m != nil {
		o.grpc = portFrom(m[1])
	}
	if m := o.adminLine.FindSubmatch(line); m != nil {
		o.admin = portFrom(m[1])
	}
	if o.grpc > 0 && o.admin > 0 {
		select {
		case o.ports <- livePorts{grpc: o.grpc, admin: o.admin}:
		default:
		}
	}
}

func portFrom(digits []byte) int {
	n := 0
	for _, d := range digits {
		if d < '0' || d > '9' {
			return 0
		}
		n = n*10 + int(d-'0')
		if n > 65535 {
			return 0
		}
	}
	return n
}

// tailSuffix returns Weaver's last output for an error message, or nothing.
func (o *weaverOutput) tailSuffix() string {
	o.mu.Lock()
	defer o.mu.Unlock()
	text := strings.TrimSpace(string(o.tail))
	if text == "" {
		return ""
	}
	if len(text) > messageTail {
		cut := len(text) - messageTail
		for cut > 0 && !utf8.RuneStart(text[cut]) { // never open with half a rune
			cut--
		}
		text = "…" + text[cut:]
	}
	return "\nWeaver's last output:\n" + text
}
