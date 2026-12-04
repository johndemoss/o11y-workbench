package server

import (
	"fmt"
	"net/http"

	"github.com/johndemoss/o11y-workbench/internal/weaver"
)

// handlePipelineWeaverCheck re-executes the submitted pipeline against the run's
// retained payload, then checks the executed input and the final output with
// Weaver. The browser never sends a payload, and everything Weaver does comes
// back as a result status, so a Weaver problem never reads as an execution error.
func (s *Server) handlePipelineWeaverCheck(w http.ResponseWriter, r *http.Request) {
	if !s.pipelineEnabled {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "pipeline endpoint not enabled"})
		return
	}
	pipelineYAML, runID, signal, err := parsePipelineRequestBody(r)
	if err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": err.Error()})
		return
	}
	if runID == "" {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "run_id is required (as ?run_id=X or in JSON body)"})
		return
	}
	run := s.store.Get(runID)
	if run == nil {
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "run not found: " + runID})
		return
	}
	// Before the pipeline resolves the signal from a collector config, the
	// response can only name the requested one.
	displaySignal := signal
	if displaySignal == "" {
		displaySignal = "traces"
	}
	unavailable := func(reason string) {
		var version, registry string
		if s.weaver != nil {
			version, registry = s.weaver.Version(), s.weaver.Registry()
		}
		writeJSON(w, http.StatusOK, weaver.Unavailable(displaySignal, reason, version, registry))
	}
	// Eligibility comes first: provisioning the check would not make this run
	// checkable, so the person should hear about the run.
	if reason := weaverEligibility(run); reason != "" {
		unavailable(reason)
		return
	}
	if s.weaver == nil {
		unavailable(weaver.NotProvisionedMessage)
		return
	}
	if !s.weaver.Provisioned() {
		unavailable(s.weaver.Reason())
		return
	}

	execution, ok := s.executePipelineForRequest(w, r, pipelineYAML, runID, signal)
	if !ok {
		return
	}
	res, err := s.weaver.Check(r.Context(), execution.signal, execution.input, execution.result.FinalData)
	if err != nil {
		// The request was cancelled or the server is closing; nobody is waiting.
		return
	}
	if execution.run.CaptureTruncated {
		res.Partial = true
		note := fmt.Sprintf("retained capture truncated: %d items not retained", execution.run.CaptureDropped)
		if res.PartialReason == "" {
			res.PartialReason = note
		} else {
			res.PartialReason += "; " + note
		}
	}
	writeJSON(w, http.StatusOK, res)
}

// weaverEligibility says why a run cannot be checked, or "" when it can: a
// completed synthetic run written to the workbench's own file output, never an
// import, a Remote TAP capture or a run sent to an OTLP destination.
func weaverEligibility(run *Run) string {
	switch {
	case run.Source == "remotetap":
		return "Remote TAP captures are not checked; Weaver checks synthetic runs."
	case run.Source != "":
		return fmt.Sprintf("Runs from %s are not checked; Weaver checks synthetic runs.", run.Source)
	case run.Output == "import" || run.Scenario == "imported":
		return "Imported telemetry is not checked; Weaver checks synthetic runs."
	case run.Output == "otlp":
		return "Runs sent to an OTLP destination are not checked in this version."
	case run.Output != "file":
		return "Only runs written to the workbench's file output are checked."
	case run.Status != RunStatusCompleted:
		return fmt.Sprintf("Only completed runs are checked; this run is %s.", run.Status)
	}
	return ""
}
