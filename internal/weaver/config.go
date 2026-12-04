// Package weaver checks transformed telemetry against a local OpenTelemetry
// semantic-convention registry with the Weaver binary. Every check runs one
// short-lived `weaver registry live-check` process per side on loopback, pushes
// OTLP over gRPC through the workbench exporters and reads the report from the
// admin port. Nothing is downloaded and nothing leaves the machine.
package weaver

import (
	"fmt"
	"os"
	"strings"
	"time"
)

// Environment and pin names. The two O11Y_ variables point at local files;
// the two OTEL_ pins live in versions/otel.env like the OTTL train pins.
const (
	EnvBin            = "O11Y_WEAVER_BIN"
	EnvRegistry       = "O11Y_WEAVER_REGISTRY"
	EnvPinnedVersion  = "OTEL_WEAVER_VERSION"
	EnvPinnedRegistry = "OTEL_SEMCONV_VERSION"
)

// Config is the flat, value-passed configuration of the check.
type Config struct {
	Bin             string        `json:"bin"`                        // absolute path to the weaver binary; empty disables the check
	RegistryPath    string        `json:"registry_path"`              // absolute path to a local registry (its model directory)
	RegistryVersion string        `json:"registry_version,omitempty"` // provisioned label named in results, e.g. "1.30.0"
	PinnedVersion   string        `json:"pinned_version,omitempty"`   // when set, `weaver --version` must report it
	PinnedRegistry  string        `json:"pinned_registry,omitempty"`  // when set, RegistryVersion must equal it
	SampleCap       int           `json:"sample_cap"`                 // entities checked per side
	MaxReportBytes  int64         `json:"max_report_bytes"`           // largest report read from the admin port
	StartupTimeout  time.Duration `json:"startup_timeout"`            // from process start to a ready /health
	ExportTimeout   time.Duration `json:"export_timeout"`             // per side, the OTLP export
	ReportTimeout   time.Duration `json:"report_timeout"`             // POST /stop (which waits for the report) and GET /report
	TotalTimeout    time.Duration `json:"total_timeout"`              // the whole check, both sides
	StopGrace       time.Duration `json:"stop_grace"`                 // after POST /shutdown before SIGTERM, then SIGKILL
	HealthInterval  time.Duration `json:"health_interval"`            // between /health polls during startup
}

// DefaultConfig returns the measured limits: Weaver 0.28.0 reports ready in
// about 0.2 s, checks 200 spans in about 0.1 s and produced a 3.5 MB report for
// 2,000 spans, so 1,000 entities per side keeps each report near 2 MB.
func DefaultConfig() Config {
	return Config{
		SampleCap:      1000,
		MaxReportBytes: 32 << 20,
		StartupTimeout: 10 * time.Second,
		ExportTimeout:  20 * time.Second,
		ReportTimeout:  20 * time.Second,
		TotalTimeout:   45 * time.Second,
		StopGrace:      2 * time.Second,
		HealthInterval: 100 * time.Millisecond,
	}
}

// ConfigFromEnv reads O11Y_WEAVER_BIN and O11Y_WEAVER_REGISTRY
// ("<version>=</abs/path>", so results can name the registry version) plus the
// optional OTEL_WEAVER_VERSION and OTEL_SEMCONV_VERSION pins. Problems are not
// reported here; NewChecker turns them into an unavailable checker with a reason.
func ConfigFromEnv() Config {
	cfg := DefaultConfig()
	cfg.Bin = strings.TrimSpace(os.Getenv(EnvBin))
	cfg.RegistryVersion, cfg.RegistryPath = parseRegistrySetting(os.Getenv(EnvRegistry))
	cfg.PinnedVersion = strings.TrimSpace(os.Getenv(EnvPinnedVersion))
	cfg.PinnedRegistry = strings.TrimSpace(os.Getenv(EnvPinnedRegistry))
	return cfg
}

// parseRegistrySetting accepts "<version>=<path>" and, for a plain path, leaves
// the version empty; NewChecker asks for the labelled form.
func parseRegistrySetting(raw string) (version, path string) {
	raw = strings.TrimSpace(raw)
	if label, rest, ok := strings.Cut(raw, "="); ok && !strings.Contains(label, "/") {
		return strings.TrimSpace(label), strings.TrimSpace(rest)
	}
	return "", raw
}

// NotProvisionedMessage is the one line the Results card shows when the check
// has not been set up on this server.
const NotProvisionedMessage = "Weaver check is not provisioned on this server. Start the server with " +
	"./scripts/serve.sh, which installs the pinned Weaver and registry into ~/.cache/o11y-workbench on first start, " +
	"or set " + EnvBin + " to another Weaver binary and " + EnvRegistry + " to \"<version>=</path/to/registry/model>\"."

// validate checks the configured paths and the Weaver version, returning the
// reason the check is unavailable or "" when it is ready. Nothing is created.
func (cfg Config) validate(runVersion func() (string, error)) (version, reason string) {
	if cfg.Bin == "" || cfg.RegistryPath == "" {
		return "", NotProvisionedMessage
	}
	if !strings.HasPrefix(cfg.RegistryPath, "/") || strings.Contains(cfg.RegistryPath, "://") {
		return "", fmt.Errorf("%s must be an absolute local directory path, got %q", EnvRegistry, cfg.RegistryPath).Error()
	}
	if cfg.RegistryVersion == "" {
		return "", fmt.Errorf("%s must be \"<version>=<path>\" so results can name the registry version, got %q", EnvRegistry, cfg.RegistryPath).Error()
	}
	if !strings.HasPrefix(cfg.Bin, "/") {
		return "", fmt.Errorf("%s must be an absolute path, got %q", EnvBin, cfg.Bin).Error()
	}
	if st, err := os.Stat(cfg.Bin); err != nil || !st.Mode().IsRegular() || st.Mode().Perm()&0o111 == 0 {
		return "", fmt.Errorf("%s is not an executable file: %s", EnvBin, cfg.Bin).Error()
	}
	if st, err := os.Stat(cfg.RegistryPath); err != nil || !st.IsDir() {
		return "", fmt.Errorf("%s is not a directory: %s", EnvRegistry, cfg.RegistryPath).Error()
	}
	version, err := runVersion()
	if err != nil {
		return "", fmt.Errorf("cannot run Weaver: %v", err).Error()
	}
	if cfg.PinnedVersion != "" && version != cfg.PinnedVersion {
		return version, fmt.Sprintf("Weaver %s is installed; %s pins %s", version, EnvPinnedVersion, cfg.PinnedVersion)
	}
	if cfg.PinnedRegistry != "" && cfg.RegistryVersion != cfg.PinnedRegistry {
		return version, fmt.Sprintf("%s labels the registry %q; %s pins %q", EnvRegistry, cfg.RegistryVersion, EnvPinnedRegistry, cfg.PinnedRegistry)
	}
	return version, ""
}
