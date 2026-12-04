package weaver

import (
	"bytes"
	"context"
	"fmt"
	"time"

	collectorlogsv1 "go.opentelemetry.io/proto/otlp/collector/logs/v1"
	collectormetricsv1 "go.opentelemetry.io/proto/otlp/collector/metrics/v1"
	collectortracev1 "go.opentelemetry.io/proto/otlp/collector/trace/v1"
	logsv1 "go.opentelemetry.io/proto/otlp/logs/v1"
	metricspb "go.opentelemetry.io/proto/otlp/metrics/v1"
	tracev1 "go.opentelemetry.io/proto/otlp/trace/v1"
	"google.golang.org/protobuf/encoding/protojson"

	"github.com/johndemoss/o11y-workbench/internal/export"
)

// signalPayload is one side's decoded OTLP/JSON payload for a signal.
type signalPayload interface {
	count() int
	truncate(keep int)
	export(ctx context.Context, endpoint string) error
}

// decodeSignal turns retained or final OTLP/JSON (hex identity fields) into the
// protobuf request the workbench exporters send, the same way a run payload is
// replayed to a Collector.
func decodeSignal(signal string, data []byte) (signalPayload, error) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		trimmed = []byte("{}")
	}
	fixed, err := export.FixTraceSpanIDsForUnmarshal(trimmed)
	if err != nil {
		return nil, fmt.Errorf("convert identity fields: %w", err)
	}
	opts := protojson.UnmarshalOptions{DiscardUnknown: true}
	switch signal {
	case "", "traces":
		var req collectortracev1.ExportTraceServiceRequest
		if err := opts.Unmarshal(fixed, &req); err != nil {
			return nil, fmt.Errorf("decode trace data: %w", err)
		}
		return &tracePayload{spans: req.ResourceSpans}, nil
	case "logs":
		var req collectorlogsv1.ExportLogsServiceRequest
		if err := opts.Unmarshal(fixed, &req); err != nil {
			return nil, fmt.Errorf("decode log data: %w", err)
		}
		return &logPayload{logs: req.ResourceLogs}, nil
	case "metrics":
		var req collectormetricsv1.ExportMetricsServiceRequest
		if err := opts.Unmarshal(fixed, &req); err != nil {
			return nil, fmt.Errorf("decode metric data: %w", err)
		}
		return &metricPayload{metrics: req.ResourceMetrics}, nil
	default:
		return nil, fmt.Errorf("unsupported signal: %s", signal)
	}
}

type tracePayload struct{ spans []*tracev1.ResourceSpans }

func (p *tracePayload) count() int {
	n := 0
	for _, rs := range p.spans {
		for _, ss := range rs.ScopeSpans {
			n += len(ss.Spans)
		}
	}
	return n
}

func (p *tracePayload) truncate(keep int) {
	kept := p.spans[:0]
	for _, rs := range p.spans {
		scopes := rs.ScopeSpans[:0]
		for _, ss := range rs.ScopeSpans {
			n := min(len(ss.Spans), keep)
			ss.Spans = ss.Spans[:n]
			keep -= n
			if n > 0 {
				scopes = append(scopes, ss)
			}
		}
		rs.ScopeSpans = scopes
		if len(scopes) > 0 {
			kept = append(kept, rs)
		}
	}
	p.spans = kept
}

func (p *tracePayload) export(ctx context.Context, endpoint string) error {
	exp, err := export.NewOTLPExporter(endpoint, true, nil)
	if err != nil {
		return fmt.Errorf("create trace exporter: %w", err)
	}
	defer shutdownExporter(exp.Shutdown)
	receipt, err := exp.ExportWithReceipt(ctx, p.spans)
	if err != nil {
		return fmt.Errorf("export %d spans: %w", receipt.AttemptedItems, err)
	}
	if receipt.RejectedItems > 0 {
		return fmt.Errorf("weaver rejected %d of %d spans: %s", receipt.RejectedItems, receipt.AttemptedItems, receipt.ErrorMessage)
	}
	return nil
}

type logPayload struct{ logs []*logsv1.ResourceLogs }

func (p *logPayload) count() int {
	n := 0
	for _, rl := range p.logs {
		for _, sl := range rl.ScopeLogs {
			n += len(sl.LogRecords)
		}
	}
	return n
}

func (p *logPayload) truncate(keep int) {
	kept := p.logs[:0]
	for _, rl := range p.logs {
		scopes := rl.ScopeLogs[:0]
		for _, sl := range rl.ScopeLogs {
			n := min(len(sl.LogRecords), keep)
			sl.LogRecords = sl.LogRecords[:n]
			keep -= n
			if n > 0 {
				scopes = append(scopes, sl)
			}
		}
		rl.ScopeLogs = scopes
		if len(scopes) > 0 {
			kept = append(kept, rl)
		}
	}
	p.logs = kept
}

func (p *logPayload) export(ctx context.Context, endpoint string) error {
	exp, err := export.NewOTLPLogExporter(endpoint, true, nil)
	if err != nil {
		return fmt.Errorf("create log exporter: %w", err)
	}
	defer shutdownExporter(exp.Shutdown)
	receipt, err := exp.ExportWithReceipt(ctx, p.logs)
	if err != nil {
		return fmt.Errorf("export %d log records: %w", receipt.AttemptedItems, err)
	}
	if receipt.RejectedItems > 0 {
		return fmt.Errorf("weaver rejected %d of %d log records: %s", receipt.RejectedItems, receipt.AttemptedItems, receipt.ErrorMessage)
	}
	return nil
}

type metricPayload struct{ metrics []*metricspb.ResourceMetrics }

func (p *metricPayload) count() int {
	n := 0
	for _, rm := range p.metrics {
		for _, sm := range rm.ScopeMetrics {
			n += len(sm.Metrics)
		}
	}
	return n
}

func (p *metricPayload) truncate(keep int) {
	kept := p.metrics[:0]
	for _, rm := range p.metrics {
		scopes := rm.ScopeMetrics[:0]
		for _, sm := range rm.ScopeMetrics {
			n := min(len(sm.Metrics), keep)
			sm.Metrics = sm.Metrics[:n]
			keep -= n
			if n > 0 {
				scopes = append(scopes, sm)
			}
		}
		rm.ScopeMetrics = scopes
		if len(scopes) > 0 {
			kept = append(kept, rm)
		}
	}
	p.metrics = kept
}

func (p *metricPayload) export(ctx context.Context, endpoint string) error {
	exp, err := export.NewOTLPMetricExporter(endpoint, true, nil)
	if err != nil {
		return fmt.Errorf("create metric exporter: %w", err)
	}
	defer shutdownExporter(exp.Shutdown)
	receipt, err := exp.ExportWithReceipt(ctx, p.metrics)
	if err != nil {
		return fmt.Errorf("export %d data points: %w", receipt.AttemptedItems, err)
	}
	if receipt.RejectedItems > 0 {
		return fmt.Errorf("weaver rejected %d of %d data points: %s", receipt.RejectedItems, receipt.AttemptedItems, receipt.ErrorMessage)
	}
	return nil
}

func shutdownExporter(shutdown func(context.Context) error) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = shutdown(ctx)
}
