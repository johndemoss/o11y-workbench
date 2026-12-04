package weaver

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestParseRegistrySetting(t *testing.T) {
	tests := []struct{ in, version, path string }{
		{in: "1.30.0=/opt/semconv/model", version: "1.30.0", path: "/opt/semconv/model"},
		{in: " 1.30.0 = /opt/semconv/model ", version: "1.30.0", path: "/opt/semconv/model"},
		{in: "/opt/semconv/model", path: "/opt/semconv/model"},
		{in: "", path: ""},
		{in: "http://x/=y", path: "http://x/=y"},
	}
	for _, tc := range tests {
		version, path := parseRegistrySetting(tc.in)
		if version != tc.version || path != tc.path {
			t.Errorf("parseRegistrySetting(%q) = %q, %q; want %q, %q", tc.in, version, path, tc.version, tc.path)
		}
	}
}

func TestConfigFromEnv(t *testing.T) {
	tests := []struct {
		name               string
		env                map[string]string
		bin, path, version string
		pinned, pinnedReg  string
	}{
		{name: "unset"},
		{name: "bin only", env: map[string]string{EnvBin: " /bin/weaver "}, bin: "/bin/weaver"},
		{name: "labelled registry", env: map[string]string{EnvRegistry: "1.30.0=/r/model"}, path: "/r/model", version: "1.30.0"},
		{name: "pins", env: map[string]string{EnvPinnedVersion: "0.28.0", EnvPinnedRegistry: "1.30.0"}, pinned: "0.28.0", pinnedReg: "1.30.0"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			for k, v := range tc.env {
				t.Setenv(k, v)
			}
			cfg := ConfigFromEnv()
			if cfg.Bin != tc.bin || cfg.RegistryPath != tc.path || cfg.RegistryVersion != tc.version || cfg.PinnedVersion != tc.pinned || cfg.PinnedRegistry != tc.pinnedReg {
				t.Errorf("ConfigFromEnv() = bin %q path %q version %q pins %q/%q; want %q %q %q %q/%q", cfg.Bin, cfg.RegistryPath, cfg.RegistryVersion, cfg.PinnedVersion, cfg.PinnedRegistry, tc.bin, tc.path, tc.version, tc.pinned, tc.pinnedReg)
			}
			if cfg.SampleCap != 1000 || cfg.TotalTimeout.String() != "45s" {
				t.Errorf("defaults not applied: %+v", cfg)
			}
		})
	}
}

func TestValidate(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	registry := filepath.Join(dir, "model")
	if err := os.Mkdir(registry, 0o755); err != nil {
		t.Fatal(err)
	}
	notExecutable := filepath.Join(dir, "plain")
	if err := os.WriteFile(notExecutable, []byte("#!/bin/sh\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	failing := filepath.Join(dir, "failing")
	if err := os.WriteFile(failing, []byte("#!/bin/sh\nexit 1\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	ready := Config{Bin: exe, RegistryPath: registry, RegistryVersion: "1.30.0"}
	tests := []struct {
		name    string
		cfg     Config
		version string
		err     string
	}{
		{name: "nothing", cfg: Config{}, err: NotProvisionedMessage},
		{name: "bin only", cfg: Config{Bin: exe}, err: NotProvisionedMessage},
		{name: "registry only", cfg: Config{RegistryPath: registry, RegistryVersion: "1.30.0"}, err: NotProvisionedMessage},
		{name: "registry url", cfg: Config{Bin: exe, RegistryPath: "https://example.com/model", RegistryVersion: "1.30.0"}, err: EnvRegistry + " must be an absolute local directory path"},
		{name: "registry relative", cfg: Config{Bin: exe, RegistryPath: "model", RegistryVersion: "1.30.0"}, err: EnvRegistry + " must be an absolute local directory path"},
		{name: "registry unlabelled", cfg: Config{Bin: exe, RegistryPath: registry}, err: EnvRegistry + " must be \"<version>=<path>\""},
		{name: "registry missing", cfg: Config{Bin: exe, RegistryPath: filepath.Join(dir, "nope"), RegistryVersion: "1.30.0"}, err: EnvRegistry + " is not a directory"},
		{name: "bin relative", cfg: Config{Bin: "weaver", RegistryPath: registry, RegistryVersion: "1.30.0"}, err: EnvBin + " must be an absolute path"},
		{name: "bin not executable", cfg: Config{Bin: notExecutable, RegistryPath: registry, RegistryVersion: "1.30.0"}, err: EnvBin + " is not an executable file"},
		{name: "weaver fails", cfg: Config{Bin: failing, RegistryPath: registry, RegistryVersion: "1.30.0"}, err: "cannot run Weaver: " + failing + " --version: exit status 1"},
		{name: "version pin", cfg: Config{Bin: exe, RegistryPath: registry, RegistryVersion: "1.30.0", PinnedVersion: "0.27.0"}, version: "0.28.0", err: "Weaver 0.28.0 is installed; OTEL_WEAVER_VERSION pins 0.27.0"},
		{name: "registry pin", cfg: Config{Bin: exe, RegistryPath: registry, RegistryVersion: "1.29.0", PinnedRegistry: "1.30.0"}, version: "0.28.0", err: "labels the registry \"1.29.0\"; OTEL_SEMCONV_VERSION pins \"1.30.0\""},
		{name: "ready", cfg: ready, version: "0.28.0"},
		{name: "ready with matching pins", cfg: Config{Bin: exe, RegistryPath: registry, RegistryVersion: "1.30.0", PinnedVersion: "0.28.0", PinnedRegistry: "1.30.0"}, version: "0.28.0"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			version, reason := tc.cfg.validate(func() (string, error) {
				if tc.cfg.Bin == exe {
					return "0.28.0", nil
				}
				return "", fmt.Errorf("%s --version: exit status 1", failing)
			})
			if version != tc.version || (tc.err == "") != (reason == "") || !strings.Contains(reason, tc.err) {
				t.Errorf("validate() = %q, %q; want version %q, reason containing %q", version, reason, tc.version, tc.err)
			}
		})
	}
}

// The card has to tell a person how to get the check: the launcher installs
// Weaver on first start, and the two keys remain the override.
func TestNotProvisionedMessageNamesBothWaysToProvision(t *testing.T) {
	for _, want := range []string{"./scripts/serve.sh", "~/.cache/o11y-workbench", EnvBin, EnvRegistry} {
		if !strings.Contains(NotProvisionedMessage, want) {
			t.Errorf("NotProvisionedMessage does not mention %q: %q", want, NotProvisionedMessage)
		}
	}
}

func TestNewCheckerWithDefaults(t *testing.T) {
	c := NewChecker(Config{})
	if c.Provisioned() || c.Reason() != NotProvisionedMessage {
		t.Errorf("empty config: provisioned %v, reason %q", c.Provisioned(), c.Reason())
	}
	if c.cfg.SampleCap != DefaultConfig().SampleCap || c.cfg.StopGrace != DefaultConfig().StopGrace {
		t.Errorf("zero fields were not defaulted: %+v", c.cfg)
	}
}
