const API = '';

async function api(path, opts) {
  const res = await fetch(API + path, opts);
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || (Array.isArray(data.errors) && data.errors[0]) || res.statusText);
  return data;
}

// Party with o11y mode toggle
function togglePartyMode() {
  document.body.classList.toggle('party-mode');
  const isParty = document.body.classList.contains('party-mode');
  localStorage.setItem('partyMode', isParty);
}

// Restore party mode from localStorage on load
document.addEventListener('DOMContentLoaded', () => {
  if (localStorage.getItem('partyMode') === 'true') {
    document.body.classList.add('party-mode');
  }
});

// Favicon hover wiggle
document.addEventListener('DOMContentLoaded', () => {
  const favicon = document.querySelector('link[rel="icon"]');
  if (!favicon) return;
  let wiggleTimer;
  favicon.addEventListener('mouseenter', () => {
    favicon.href = '/assets/favicon.svg#';
    document.documentElement.classList.add('favicon-wiggle');
    clearTimeout(wiggleTimer);
    wiggleTimer = setTimeout(() => {
      document.documentElement.classList.remove('favicon-wiggle');
    }, 600);
  });
});

let scenarios = [];

// --- Modal toggles ---
function openModal(overlayId) {
  document.getElementById(overlayId).classList.add('open');
}
function closeModal(overlayId) {
  document.getElementById(overlayId).classList.remove('open');
}
function openImportModal() {
  document.getElementById('import-file').value = '';
  document.getElementById('import-status').textContent = '';
  openModal('import-modal-overlay');
}
function closeImportModal(e) {
  if (e && e.target !== e.currentTarget) return; // only close when overlay itself is clicked
  closeModal('import-modal-overlay');
}
function openScenarioModal() {
  document.getElementById('scenario-file-input').value = '';
  document.getElementById('scenario-upload-status').textContent = '';
  openModal('scenario-modal-overlay');
  document.getElementById('scenario-file-input').focus();
}
function closeScenarioModal(e) {
  if (e && e.target !== e.currentTarget) return;
  closeModal('scenario-modal-overlay');
  const opener = document.getElementById('open-scenario-modal-btn');
  if (opener && opener.getClientRects().length) opener.focus();
}
// The Scenario Upload overlay lives inside the generation dialog, which is modal:
// its own cancel handler closes it first so one Escape closes one layer.
document.addEventListener('keydown', function(e) {
  if (e.key !== 'Escape') return;
  const dialog = document.querySelector('dialog[open]');
  ['import-modal-overlay', 'scenario-modal-overlay'].forEach((id) => {
    const overlay = document.getElementById(id);
    if (overlay && !(dialog && dialog.contains(overlay))) closeModal(id);
  });
});

function handleScenarioChange(el) {
  const topo = document.getElementById('topology');
  const workload = el.value === 'workload';
  topo.disabled = !!el.value;
  // workload is flat evidence grammar — span tree knobs do not apply
  ['span-count', 'scenario-span-count', 'max-depth'].forEach((id) => {
    const field = document.getElementById(id);
    if (!field) return;
    field.disabled = workload;
    field.title = workload ? 'Ignored for scenario=workload (flat evidence grammar)' : '';
  });
}

async function loadScenarios(preserve = false) {
  try {
    const data = await api('/api/scenarios');
    scenarios = data.scenarios;
    const sel = document.getElementById('scenario');
    const selected = sel.value;
    while (sel.options.length > 1) sel.remove(1);
    scenarios.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s;
      opt.textContent = s === 'workload' ? 'workload (flat evidence)' : s;
      sel.appendChild(opt);
    });
    sel.value = preserve ? selected : (scenarios.includes('microservice') ? 'microservice' : '');
    handleScenarioChange(sel);
  } catch(e) { console.error('load scenarios:', e); }
}

function statusClass(status) {
  return 'status-' + status;
}

function formatTime(t) {
  if (!t) return '-';
  return new Date(t).toLocaleTimeString();
}

function formatDuration(ns) {
  if (!ns) return '-';
  if (ns < 1000) return ns + 'ns';
  if (ns < 1e6) return (ns / 1e3).toFixed(1) + '&#956;s';
  if (ns < 1e9) return (ns / 1e6).toFixed(1) + 'ms';
  return (ns / 1e9).toFixed(2) + 's';
}

// --- Infinite indicator for unlimited values ---

function updateInfiniteIndicator(id) {
  const input = document.getElementById(id);
  const overlay = document.getElementById(id + '-inf');
  if (!input || !overlay) return;
  // Inactive (other mode active) → show "-" instead of ∞
  if ('inactive' in input.dataset) {
    overlay.textContent = '\u2014';
    overlay.classList.add('visible');
    input.classList.add('is-unlimited');
    return;
  }
  const val = input.value.trim();
  const isInfinite = val === '' || val === '0' || val.startsWith('0');
  overlay.textContent = '\u221E';
  overlay.classList.toggle('visible', isInfinite);
  input.classList.toggle('is-unlimited', isInfinite);
}

function focusInfiniteInput(id, activate) {
  const input = document.getElementById(id);
  if (!input) return;
  if (activate !== undefined && (parseInt(input.value) || 0) === 0) {
    input.value = String(activate);
  }
  input.focus();
  hideInfiniteOverlay(id);
  if (activate !== undefined) {
    syncTraceCountDuration(id);
  }
}

function hideInfiniteOverlay(id) {
  const overlay = document.getElementById(id + '-inf');
  if (overlay) overlay.classList.remove('visible');
  const input = document.getElementById(id);
  if (input) input.classList.remove('is-unlimited');
}

// --- Soft mutual exclusion: changedId wins ---

function syncTraceCountDuration(changedId) {
  const tc = document.getElementById('trace-count');
  const dur = document.getElementById('duration');
  if (!tc || !dur) return;

  function activate(id) { delete document.getElementById(id).dataset.inactive; }
  function deactivate(id) { document.getElementById(id).dataset.inactive = ''; }

  const tcVal = parseInt(tc.value) || 0;
  const durVal = parseInt(dur.value) || 0;

  // changedId tells us which field was just modified — that field's mode wins
  if (changedId === 'trace-count' && tcVal > 0) {
    dur.value = '';
    deactivate('duration');
    activate('trace-count');
  } else if (changedId === 'duration' && durVal > 0) {
    tc.value = '0';
    deactivate('trace-count');
    activate('duration');
  } else if (tcVal > 0 && durVal > 0) {
    // Both > 0 without a clear changedId — keep both (generator handles it)
  } else if (tcVal > 0) {
    dur.value = '';
    deactivate('duration');
    activate('trace-count');
  } else if (durVal > 0) {
    tc.value = '0';
    deactivate('trace-count');
    activate('duration');
  } else {
    delete tc.dataset.inactive;
    delete dur.dataset.inactive;
  }

  updateInfiniteIndicator('trace-count');
  updateInfiniteIndicator('duration');
}

// --- Signal type UI ---

function getSignals() {
  const checks = document.querySelectorAll('#signal-type input[type="checkbox"]');
  const signals = {
    traces: false,
    logs: false,
    metrics: false
  };
  checks.forEach(c => {
    if (c.checked && signals.hasOwnProperty(c.value)) {
      signals[c.value] = true;
    }
  });
  // Default to traces if nothing selected
  if (!signals.traces && !signals.logs && !signals.metrics) {
    signals.traces = true;
  }
  return signals;
}

function updateAllPillState(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const checks = container.querySelectorAll('input[type="checkbox"]');
  const allChecked = checks.length > 0 && Array.from(checks).every(c => c.checked);
  const allBtn = container.querySelector('.pill-all');
  if (allBtn) allBtn.classList.toggle('active', allChecked);
}

function selectAllSignals() {
  const checks = document.querySelectorAll('#signal-type input[type="checkbox"]');
  const allChecked = Array.from(checks).every(c => c.checked);
  checks.forEach(c => c.checked = !allChecked);
  onSignalCheckboxChange('traces');
  updateAllPillState('signal-type');
}

// Do NOT preventDefault: it triggers the checkbox activation-revert, undoing
// the manual checked changes below. Let the native toggle commit, then adjust.
function onSignalPillClick(event, value) {
  const multiSelect = event.ctrlKey || event.metaKey;
  const checks = document.querySelectorAll('#signal-type input[type="checkbox"]');
  const clicked = document.querySelector('#signal-type input[value="' + value + '"]');
  if (multiSelect) {
    if (!Array.from(checks).some(c => c.checked)) clicked.checked = true;
  } else {
    checks.forEach(c => { c.checked = (c.value === value); });
  }
  onSignalCheckboxChange(value);
  updateAllPillState('signal-type');
}

function onSignalCheckboxChange(changed) {
  const checks = document.querySelectorAll('#signal-type input[type="checkbox"]');
  // Ensure at least one checkbox is checked
  let anyChecked = false;
  checks.forEach(c => { if (c.checked) anyChecked = true; });
  if (!anyChecked) {
    // Re-check traces — always need at least one signal
    document.querySelector('#signal-type input[value="traces"]').checked = true;
  }
  const hasTraces = document.querySelector('#signal-type input[value="traces"]').checked;
  const hasLogs = document.querySelector('#signal-type input[value="logs"]').checked;
  const hasMetrics = document.querySelector('#signal-type input[value="metrics"]').checked;
  // The dialog carries the selection; [data-signal] cells and the Advanced
  // per-signal blocks follow it.
  const dialog = document.getElementById('config-section');
  dialog.classList.toggle('has-traces', hasTraces);
  dialog.classList.toggle('has-logs', hasLogs);
  dialog.classList.toggle('has-metrics', hasMetrics);
  document.getElementById('trace-config-area').style.display = hasTraces ? '' : 'none';
  document.getElementById('log-config-area').style.display = hasLogs ? '' : 'none';
  document.getElementById('metric-config-area').style.display = hasMetrics ? '' : 'none';
  updateSeverityBars();
  updateMetricTypeBars();
  updateAllPillState('signal-type');
  updateRunSummary();
}

function updateSeverityBars() {
  const ids = ['info', 'warn', 'error', 'fatal'];
  ids.forEach(s => {
    const v = parseInt(document.getElementById('sev-' + s).value) || 0;
    updateChunkedBar(document.getElementById('sev-bar-' + s), v);
  });
  const total = ids.reduce((sum, s) => sum + (parseInt(document.getElementById('sev-' + s).value) || 0), 0);
  const el = document.getElementById('severity-total');
  el.innerHTML = 'Total: <span class="' + (total === 100 ? 'ok' : 'over') + '">' + total + '</span> / 100';
}

function redistributeSeverity(changed, newVal) {
  const ids = ['info', 'warn', 'error', 'fatal'];
  const clamped = Math.max(0, Math.min(100, newVal));
  const remaining = 100 - clamped;
  const others = ids.filter(s => s !== changed);
  const otherSum = others.reduce((sum, s) => sum + (parseInt(document.getElementById('sev-' + s).value) || 0), 0);
  let newOthers = {};
  if (otherSum === 0) {
    const each = Math.floor(remaining / 3);
    let leftover = remaining - each * 3;
    others.forEach((s, i) => { newOthers[s] = each + (i < leftover ? 1 : 0); });
  } else {
    let assigned = 0;
    others.forEach((s, i) => {
      const cur = parseInt(document.getElementById('sev-' + s).value) || 0;
      let v = i === others.length - 1
        ? remaining - assigned
        : Math.round(remaining * cur / otherSum);
      newOthers[s] = v;
      assigned += v;
    });
  }
  document.getElementById('sev-' + changed).value = clamped;
  others.forEach(s => { document.getElementById('sev-' + s).value = Math.max(0, Math.min(100, newOthers[s])); });
  updateSeverityBars();
}

function onSeverityInput(changed) {
  const el = document.getElementById('sev-' + changed);
  let v = parseInt(el.value);
  if (isNaN(v) || v < 0) v = 0;
  if (v > 100) v = 100;
  redistributeSeverity(changed, v);
}

// --- Drag-to-set bar values ---
var dragState = null;

function startBarDrag(ev, prefix, id) {
  ev.preventDefault();
  document.activeElement && document.activeElement.blur();
  var track = ev.currentTarget;
  var callback = prefix === 'sev'
    ? function(pct) { redistributeSeverity(id, pct); }
    : function(pct) { redistributeMetricTypes(id, pct); };
  track.classList.add('dragging');
  dragState = { track: track, callback: callback };
  updateBarDrag(ev);
}

function updateBarDrag(ev) {
  if (!dragState) return;
  var rect = dragState.track.getBoundingClientRect();
  var x = ev.clientX;
  // Touch events store coordinates in touches array
  if (x === undefined && ev.touches && ev.touches.length) {
    x = ev.touches[0].clientX;
  }
  if (x === undefined) return;
  var pct = Math.round(((x - rect.left) / rect.width) * 100);
  dragState.callback(Math.max(0, Math.min(100, pct)));
}

function stopBarDrag() {
  if (dragState) {
    dragState.track.classList.remove('dragging');
    dragState = null;
  }
}

function collectLogAttrs() {
  const rows = document.querySelectorAll('#attr-body tr');
  const attrs = [];
  rows.forEach(tr => {
    const key = tr.querySelector('.attr-key').value.trim();
    const val = tr.querySelector('.attr-val').value.trim();
    if (key) attrs.push({ key: key, value: val });
  });
  return attrs;
}

function buildAttrRow(key, val) {
  const tr = document.createElement('tr');
  const tdKey = document.createElement('td');
  const keyInput = document.createElement('input');
  keyInput.type = 'text';
  keyInput.className = 'attr-key';
  keyInput.placeholder = 'key';
  keyInput.value = key || '';
  tdKey.appendChild(keyInput);
  const tdVal = document.createElement('td');
  const valInput = document.createElement('input');
  valInput.type = 'text';
  valInput.className = 'attr-val';
  valInput.placeholder = 'value';
  valInput.value = val || '';
  tdVal.appendChild(valInput);
  const tdBtn = document.createElement('td');
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'btn-danger';
  btn.setAttribute('aria-label', 'Remove attribute');
  btn.textContent = '\u00D7';
  btn.addEventListener('click', () => tr.remove());
  tdBtn.appendChild(btn);
  tr.append(tdKey, tdVal, tdBtn);
  return tr;
}

function addLogAttr(key, val) {
  document.getElementById('attr-body').appendChild(buildAttrRow(key, val));
}

function getMetricAttrs() {
  const tbody = document.getElementById('metric-attr-body');
  const attrs = [];
  tbody.querySelectorAll('tr').forEach(tr => {
    const key = tr.querySelector('.attr-key').value.trim();
    const val = tr.querySelector('.attr-val').value.trim();
    if (key) attrs.push({ key: key, value: val });
  });
  return attrs;
}

function addMetricAttr(key, val) {
  document.getElementById('metric-attr-body').appendChild(buildAttrRow(key, val));
}

function updateMetricTypeBars() {
  const ids = ['gauge', 'sum', 'histogram'];
  const total = ids.reduce((sum, s) => sum + (parseFloat(document.getElementById('metric-' + s).value) || 0), 0);
  ids.forEach(s => {
    const v = parseFloat(document.getElementById('metric-' + s).value) || 0;
    updateChunkedBar(document.getElementById('metric-bar-' + s), v);
  });
  const el = document.getElementById('metric-type-total');
  el.innerHTML = 'Total: <span class="' + (Math.abs(total - 100) < 0.5 ? 'ok' : 'over') + '">' + (total / 100).toFixed(1) + '</span>';
}

function redistributeMetricTypes(changed, newVal) {
  const ids = ['gauge', 'sum', 'histogram'];
  const clamped = Math.max(0, Math.min(100, newVal));
  const remaining = 100 - clamped;
  const others = ids.filter(s => s !== changed);
  const otherSum = others.reduce((sum, s) => sum + (parseFloat(document.getElementById('metric-' + s).value) || 0), 0);
  let newOthers = {};
  if (otherSum === 0) {
    const each = Math.floor(remaining / 2);
    let leftover = remaining - each * 2;
    others.forEach((s, i) => { newOthers[s] = each + (i < leftover ? 1 : 0); });
  } else {
    let assigned = 0;
    others.forEach((s, i) => {
      const cur = parseFloat(document.getElementById('metric-' + s).value) || 0;
      let v = i === others.length - 1
        ? remaining - assigned
        : Math.round(remaining * cur / otherSum);
      newOthers[s] = v;
      assigned += v;
    });
  }
  document.getElementById('metric-' + changed).value = clamped;
  others.forEach(s => { document.getElementById('metric-' + s).value = Math.max(0, Math.min(100, newOthers[s])); });
  updateMetricTypeBars();
}



function onMetricTypeInput(type) {
  const el = document.getElementById('metric-' + type);
  let v = parseInt(el.value);
  if (isNaN(v) || v < 0) v = 0;
  if (v > 100) v = 100;
  redistributeMetricTypes(type, v);
}

function initChunkedBars() {
  // Create 20 chunk divs inside each .sev-bar-fill element
  document.querySelectorAll('.sev-bar-fill').forEach(function(fill) {
    fill.innerHTML = '';
    for (var i = 0; i < 20; i++) {
      var chunk = document.createElement('div');
      chunk.className = 'sev-chunk';
      fill.appendChild(chunk);
    }
  });
}

function updateChunkedBar(fillEl, value) {
  var v = Math.max(0, Math.min(100, value));
  var fullChunks = Math.floor(v / 5);
  var remainder = v % 5;
  var chunks = fillEl.children;
  var fillColor = (fillEl.style.getPropertyValue('--chunk-color') || '').trim();
  if (!fillColor) fillColor = 'var(--wb-action-fill)';
  for (var i = 0; i < chunks.length; i++) {
    chunks[i].className = 'sev-chunk';
    if (i < fullChunks) {
      chunks[i].style.background = fillColor;
    } else if (i === fullChunks && remainder > 0) {
      var fillPct = (remainder / 5) * 100;
      chunks[i].style.background = 'linear-gradient(to right, ' + fillColor + ' 0% ' + fillPct + '%, transparent ' + fillPct + '% 100%)';
    } else {
      chunks[i].style.background = '';
    }
  }
}

function resetSignalFilter() {
  const checks = document.querySelectorAll('#run-filter-signals input[type="checkbox"]');
  const allChecked = Array.from(checks).every(c => c.checked);
  if (allChecked) {
    checks.forEach(c => c.checked = c.value === 'traces');
  } else {
    checks.forEach(c => c.checked = true);
  }
  renderRunList();
  updateAllPillState('run-filter-signals');
}

// Do NOT preventDefault: it triggers the checkbox activation-revert, undoing
// the manual checked changes below. Let the native toggle commit, then adjust.
function onFilterSignalPillClick(event, value) {
  const multiSelect = event.ctrlKey || event.metaKey;
  if (!multiSelect) {
    const checks = document.querySelectorAll('#run-filter-signals input[type="checkbox"]');
    checks.forEach(c => { c.checked = (c.value === value); });
  }
  onFilterSignalChange();
}

function onFilterSignalChange() {
  const checks = document.querySelectorAll('#run-filter-signals input[type="checkbox"]');
  const anyChecked = Array.from(checks).some(c => c.checked);
  if (!anyChecked) {
    document.querySelector('#run-filter-signals input[value="traces"]').checked = true;
  }
  renderRunList();
  updateAllPillState('run-filter-signals');
}

let runs = {};
let pollTimer = null;
let pollStartedAt = 0;
let idleReconcileTimer = null;

const ACTIVE_RUN_STATUSES = new Set(['pending', 'running', 'paused', 'streaming', 'stopping']);
let listRequest = 0;
let listLoading = false;
let detailRequest = 0;
let selectedRunID = null;
let detailLoading = false;

function hasActiveRuns(runsMap) {
  return Object.values(runsMap).some(r => ACTIVE_RUN_STATUSES.has(r.status));
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

function mergeListRun(prev, incoming) {
  // List omits OTLP payloads; keep any previously fetched detail blobs.
  if (prev) {
    if (incoming.has_trace_data && incoming.trace_data == null && prev.trace_data != null) incoming.trace_data = prev.trace_data;
    if (incoming.has_log_data && incoming.log_data == null && prev.log_data != null) incoming.log_data = prev.log_data;
    if (incoming.has_metric_data && incoming.metric_data == null && prev.metric_data != null) incoming.metric_data = prev.metric_data;
  }
  return incoming;
}

function runNeedsPayloadFetch(r) {
  return (!!r.has_trace_data && !r.trace_data) ||
    (!!r.has_log_data && !r.log_data) ||
    (!!r.has_metric_data && !r.metric_data);
}

async function fetchRunDetail(id, generation) {
  const full = await api('/api/runs/' + encodeURIComponent(id));
  if (selectedRunID !== id || generation !== detailRequest) return null;
  const prev = runs[id];
  runs[id] = prev ? { ...prev, ...full } : full;
  return runs[id];
}

function numericInput(id, fallback, parse = Number) {
  const value = document.getElementById(id).value.trim();
  if (!value) return fallback;
  const parsed = parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

// --- Generation drawer ---

function generatorDialog() {
  return document.getElementById('config-section');
}

function readOutput() {
  const checked = document.querySelector('#config-section input[name="output"]:checked');
  return checked ? checked.value : 'file';
}

// Footer summary of the run about to start, derived from the form state.
function updateRunSummary() {
  const dialog = generatorDialog();
  const hasTraces = dialog.classList.contains('has-traces');
  const hasLogs = dialog.classList.contains('has-logs');
  const hasMetrics = dialog.classList.contains('has-metrics');
  const count = (id) => parseInt(document.getElementById(id).value, 10) || 0;

  const parts = [];
  if (hasTraces) {
    const traceCount = document.getElementById('trace-count');
    const duration = document.getElementById('duration');
    const rate = count('rate');
    let size = 'Unlimited traces';
    if (!('inactive' in traceCount.dataset) && count('trace-count') > 0) size = count('trace-count') + ' traces';
    else if (!('inactive' in duration.dataset) && count('duration') > 0) size = count('duration') + 's of traces';
    parts.push(size + (rate > 0 ? ' at ' + rate + '/sec' : ', no rate limit'));
  }
  if (hasLogs) parts.push(hasTraces ? count('logs-per-span') + ' logs per span' : count('log-count') + ' logs');
  if (hasMetrics) parts.push(count('metric-count') + ' metrics');
  document.getElementById('run-summary').textContent = parts.join(' \u00B7 ');

  let detail;
  if (readOutput() === 'otlp') {
    const endpoints = document.getElementById('endpoints').value.split(',').map(s => s.trim()).filter(Boolean);
    detail = 'Send to Collector \u00B7 ' + (endpoints.length ? endpoints.join(', ') : 'default endpoints') +
      (document.getElementById('insecure').checked ? ' \u00B7 insecure gRPC' : ' \u00B7 TLS');
  } else {
    detail = 'Local capture \u00B7 no network destination';
  }
  document.getElementById('run-summary-detail').textContent = detail;
  document.getElementById('output-explain').textContent = readOutput() === 'otlp'
    ? 'Send the signals to the Collector endpoints; the run is still kept in the workbench for inspection.'
    : 'Keep the payload in the workbench for inspection, download, and replay.';

  const hints = [];
  if (hasTraces) hints.push('Span budget, topology, service name');
  if (hasLogs) hints.push('Log severity, body, attributes');
  if (hasMetrics) hints.push('Metric types, range, attributes');
  document.getElementById('advanced-summary').textContent = hints.join(' \u00B7 ');

  // The scenario is only sent with traces; the server rejects workload profiles that carry logs or metrics.
  const workload = document.getElementById('scenario').value === 'workload';
  document.getElementById('workload-note').hidden = !(workload && hasTraces && (hasLogs || hasMetrics));
}

function openGenerator() {
  const dialog = generatorDialog();
  if (!dialog || dialog.open) return;
  // While a start is in flight the button and status still report that request.
  if (!startPending) {
    const statusEl = document.getElementById('run-status');
    statusEl.textContent = '';
    statusEl.classList.remove('error');
    document.getElementById('run-btn').disabled = false;
  }
  updateRunSummary();
  dialog.showModal();
  generatorSession++;
  const firstChip = dialog.querySelector('#signal-type input[type="checkbox"]');
  if (firstChip) firstChip.focus();
}

// The job started from the drawer takes focus once it closes (looked up by id,
// since polling re-renders the list); dismissing returns focus to the opener.
let generatorFocusRunID = null;
let startPending = false;
let generatorSession = 0;

function closeGenerator() {
  const dialog = generatorDialog();
  if (!dialog || !dialog.open) return;
  // A start that completes under the Upload overlay closes both; the overlay must not outlive the drawer.
  closeModal('scenario-modal-overlay');
  dialog.close();
}

// Focusable controls in tab order, scoped to an open modal overlay when one is up.
function drawerFocusables() {
  const dialog = generatorDialog();
  const openOverlay = dialog.querySelector('.modal-overlay.open');
  const scope = openOverlay || dialog;
  return Array.from(scope.querySelectorAll('button, input, select, textarea, summary, a[href], [tabindex]:not([tabindex="-1"])'))
    .filter(el => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length > 0 &&
      !el.closest('details:not([open]) > :not(summary)') &&
      !el.closest('.modal-overlay:not(.open)'));
}

// Keep Tab inside the modal dialog instead of letting focus leave for the browser UI.
function trapDrawerTab(e) {
  if (e.key !== 'Tab') return;
  const dialog = generatorDialog();
  const openOverlay = dialog.querySelector('.modal-overlay.open');
  const focusables = drawerFocusables();
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  const active = document.activeElement;
  // While an overlay is up, its controls are the only stops.
  if (openOverlay && !openOverlay.contains(active)) {
    e.preventDefault();
    (e.shiftKey ? last : first).focus();
  } else if (e.shiftKey && (active === first || active === dialog)) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && active === last) {
    e.preventDefault();
    first.focus();
  }
}

function wireGeneratorDrawer() {
  const dialog = generatorDialog();
  const opener = document.getElementById('open-generator-btn');
  if (!dialog || !opener) return;
  opener.addEventListener('click', openGenerator);
  document.getElementById('close-generator-btn').addEventListener('click', closeGenerator);
  document.getElementById('cancel-generator-btn').addEventListener('click', closeGenerator);
  // Only a press that began on ::backdrop dismisses: the click target of a drag
  // that started inside the drawer is also the dialog, but it is not a dismissal.
  let backdropPress = false;
  dialog.addEventListener('pointerdown', (e) => { backdropPress = e.target === dialog; });
  dialog.addEventListener('click', (e) => {
    const rect = dialog.getBoundingClientRect();
    const releasedOutside = e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom;
    const dismiss = e.target === dialog && backdropPress && releasedOutside;
    backdropPress = false;
    if (dismiss) closeGenerator();
  });
  // Escape closes the Scenario Upload overlay first; the next one closes the drawer.
  dialog.addEventListener('cancel', (e) => {
    if (document.getElementById('scenario-modal-overlay').classList.contains('open')) {
      e.preventDefault();
      closeScenarioModal();
    }
  });
  dialog.addEventListener('close', () => {
    const card = generatorFocusRunID && document.querySelector('.run-card[data-run-id="' + CSS.escape(generatorFocusRunID) + '"]');
    (card || opener).focus();
    generatorFocusRunID = null;
  });
  dialog.addEventListener('keydown', trapDrawerTab);
  dialog.addEventListener('input', updateRunSummary);
  dialog.addEventListener('change', updateRunSummary);
}

async function startRun() {
  const runBtn = document.getElementById('run-btn');
  runBtn.disabled = true;
  startPending = true;
  const session = generatorSession;
  const statusEl = document.getElementById('run-status');
  statusEl.textContent = 'Starting...';
  statusEl.classList.remove('error');

  const signals = getSignals();

  var body = {
    seed: numericInput('seed', 42, Number),
    output: readOutput(),
    format: document.getElementById('format').value,
    insecure: document.getElementById('insecure').checked,
    endpoints: document.getElementById('endpoints').value.split(',').map(s => s.trim()).filter(s => s),
    signals: signals
  };

  if (signals.traces) {
    body.trace_count = parseInt(document.getElementById('trace-count').value) || 0;
    body.rate = parseInt(document.getElementById('rate').value) || 0;
    body.duration = parseInt(document.getElementById('duration').value) || 0;
    body.topology = document.getElementById('topology').value;
    body.scenario = document.getElementById('scenario').value;
    body.span_count = parseInt(document.getElementById('span-count').value) || 10;
    body.scenario_span_count = parseInt(document.getElementById('scenario-span-count').value) || 0;
    body.max_depth = parseInt(document.getElementById('max-depth').value) || 5;
    body.service_name = document.getElementById('service-name').value || 'mock-service';
  }

  if (signals.metrics) {
    body.metric_config = {
      enabled: true,
      metric_count: parseInt(document.getElementById('metric-count').value) || 20,
      gauge_ratio: (parseFloat(document.getElementById('metric-gauge').value) || 0) / 100,
      sum_ratio: (parseFloat(document.getElementById('metric-sum').value) || 0) / 100,
      value_min: parseFloat(document.getElementById('metric-value-min').value) || 0,
      value_max: numericInput('metric-value-max', 100),
      attributes: getMetricAttrs()
    };
  }

  if (signals.logs) {
    body.log_config = {
      enabled: true,
      logs_per_span: parseInt(document.getElementById('logs-per-span').value) || 3,
      log_count: parseInt(document.getElementById('log-count').value) || 10,
      severity_dist: {
        info: parseInt(document.getElementById('sev-info').value) || 0,
        warn: parseInt(document.getElementById('sev-warn').value) || 0,
        error: parseInt(document.getElementById('sev-error').value) || 0,
        fatal: parseInt(document.getElementById('sev-fatal').value) || 0
      },
      body_template: document.getElementById('body-template').value || '',
      attributes: collectLogAttrs()
    };
  }

  try {
    const run = await api('/api/runs', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify(body)
    });
    runs[run.id] = run;
    renderRunList();
    if (!pollTimer) startPolling();
    statusEl.textContent = 'Starting... (ID: ' + run.id + ')';
    // Only the open drawer that started this request closes onto its new job;
    // one dismissed meanwhile is left to the next dismiss, which focuses the opener.
    if (session === generatorSession && generatorDialog().open) {
      generatorFocusRunID = run.id;
      closeGenerator();
    }
  } catch(e) {
    // Rejected input stays in the drawer for correction.
    statusEl.textContent = 'Error: ' + e.message;
    statusEl.classList.add('error');
  }
  startPending = false;
  runBtn.disabled = false;
}

async function importTraces() {
  const fileInput = document.getElementById('import-file');
  const file = fileInput.files[0];
  if (!file) return;
  const btn = document.getElementById('import-btn');
  const status = document.getElementById('import-status');
  btn.disabled = true;
  status.textContent = 'Importing...';
  try {
    const text = await file.text();
    const run = await api('/api/runs/import', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: text
    });
    runs[run.id] = run;
    renderRunList();
    status.replaceChildren();
    const okSpan = document.createElement('span');
    okSpan.style.color = 'var(--wb-current-text)';
    okSpan.textContent = 'Imported ' + (run.span_count || 0) + ' spans';
    status.appendChild(okSpan);
    setTimeout(() => closeImportModal(), 800);
  } catch(e) {
    status.replaceChildren();
    const errSpan = document.createElement('span');
    errSpan.style.color = 'var(--wb-error-text)';
    errSpan.textContent = 'Error: ' + e.message;
    status.appendChild(errSpan);
  }
  btn.disabled = false;
}

async function uploadScenarios() {
  const fileInput = document.getElementById('scenario-file-input');
  const file = fileInput.files[0];
  if (!file) return;
  const btn = document.getElementById('scenario-upload-btn');
  const status = document.getElementById('scenario-upload-status');
  btn.disabled = true;
  status.textContent = 'Uploading...';
  try {
    const text = await file.text();
    const ct = file.name.endsWith('.yaml') || file.name.endsWith('.yml') ? 'application/x-yaml' : 'application/json';
    const data = await api('/api/scenarios', {
      method: 'POST',
      headers: {'Content-Type': ct},
      body: text
    });
    status.replaceChildren();
    const regSpan = document.createElement('span');
    regSpan.style.color = 'var(--wb-current-text)';
    regSpan.textContent = 'Registered: ' + (data.registered || []).join(', ');
    status.appendChild(regSpan);
    setTimeout(() => closeScenarioModal(), 800);
    await loadScenarios(true);
  } catch(e) {
    status.replaceChildren();
    const errSpan = document.createElement('span');
    errSpan.style.color = 'var(--wb-error-text)';
    errSpan.textContent = 'Error: ' + e.message;
    status.appendChild(errSpan);
  }
  btn.disabled = false;
}






async function pauseRun(id) {
  try {
    await api('/api/runs/' + id + '/pause', { method: 'POST' });
    renderRunList();
  } catch(e) {
    console.error('pause run:', e);
  }
}

async function resumeRun(id) {
  try {
    await api('/api/runs/' + id + '/resume', { method: 'POST' });
    renderRunList();
  } catch(e) {
    console.error('resume run:', e);
  }
}

async function stopRun(id) {
  try {
    await api('/api/runs/' + id + '/stop', { method: 'POST' });
    renderRunList();
  } catch(e) {
    console.error('stop run:', e);
  }
}

async function stopTapRun(id) {
  try {
    await api('/api/remotetap/stop/' + encodeURIComponent(id), { method: 'POST' });
    await restoreRemotetapStatus();
    refreshRuns();
  } catch (e) {
    if (selectedRunID === id) {
      document.getElementById('detail-content').textContent = 'Failed to stop live capture: ' + e.message;
      lastDetailKey = '';
    }
  }
}

async function stopAllRuns() {
  const active = Object.values(runs).filter(r => r.status === 'running' || r.status === 'pending' || r.status === 'paused');
  if (active.length === 0) return;
  const btn = document.getElementById('stop-all-btn');
  if (btn) btn.disabled = true;
  try {
    await Promise.all(active.map(r => api('/api/runs/' + r.id + '/stop', { method: 'POST' })));
  } catch(e) {
    console.error('stop all runs:', e);
  }
  if (btn) btn.disabled = false;
  renderRunList();
}

async function pauseAllRuns() {
  const active = Object.values(runs).filter(r => r.status === 'running');
  if (active.length === 0) return;
  const btn = document.getElementById('pause-all-btn');
  if (btn) btn.disabled = true;
  try {
    await Promise.all(active.map(r => api('/api/runs/' + r.id + '/pause', { method: 'POST' })));
  } catch(e) {
    console.error('pause all runs:', e);
  }
  if (btn) btn.disabled = false;
  renderRunList();
}

async function resumeAllRuns() {
  const active = Object.values(runs).filter(r => r.status === 'paused');
  if (active.length === 0) return;
  const btn = document.getElementById('resume-all-btn');
  if (btn) btn.disabled = true;
  try {
    await Promise.all(active.map(r => api('/api/runs/' + r.id + '/resume', { method: 'POST' })));
  } catch(e) {
    console.error('resume all runs:', e);
  }
  if (btn) btn.disabled = false;
  renderRunList();
}

function showOtterToast(run) {
  const existing = document.querySelector('.otter-toast');
  if (existing) existing.remove();

  const toast = document.createElement('div');
  toast.className = 'otter-toast';
  const icon = document.createElement('img');
  icon.src = '/assets/favicon.svg';
  icon.alt = '';
  icon.className = 'toast-icon';
  icon.width = 28;
  icon.height = 28;
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.appendChild(document.createTextNode('Olly the otter finished '));
  const strong = document.createElement('strong');
  strong.textContent = run.label || 'run #' + run.id.slice(0, 8);
  text.appendChild(strong);
  toast.append(icon, text);
  document.body.appendChild(toast);

  setTimeout(() => {
    toast.classList.add('out');
    setTimeout(() => toast.remove(), 300);
  }, 3000);
}

const announcedCompleted = new Set();
async function refreshRuns() {
  if (listLoading) return;
  listLoading = true;
  const generation = ++listRequest;
  const requestStartedAt = Date.now();
  try {
    const data = await api('/api/runs');
    if (generation !== listRequest) return;
    const next = {};
    for (const r of (data.runs || [])) {
      const prev = runs[r.id];
      next[r.id] = mergeListRun(prev, r);
      if (r.status === 'completed' && prev && prev.status !== 'completed' && !announcedCompleted.has(r.id)) {
        announcedCompleted.add(r.id);
        showOtterToast(r);
      }
    }
    // A job created while this list request was in flight is not in the
    // response yet; keep it instead of dropping it (and its polling).
    for (const [id, prev] of Object.entries(runs)) {
      if (next[id]) continue;
      const startedAt = Date.parse(prev.started_at || '');
      if (!Number.isNaN(startedAt) && startedAt >= requestStartedAt - 1000) next[id] = prev;
    }
    runs = next;
    renderRunList();
    if (selectedRunID && !detailLoading) {
      const id = selectedRunID;
      const r = runs[id];
      if (!r) {
        ++detailRequest;
        document.getElementById('detail-content').textContent = 'This job is no longer available.';
      } else if (runNeedsPayloadFetch(r)) {
        const request = ++detailRequest;
        try {
          const full = await fetchRunDetail(id, request);
          if (full) renderDetail(full);
        } catch (e) {
          if (selectedRunID === id && request === detailRequest) {
            document.getElementById('detail-content').textContent = 'Failed to refresh run detail: ' + e.message;
            lastDetailKey = '';
          }
        }
      } else {
        renderDetail(r);
      }
    }
  } catch(e) {
    console.error('Polling error:', e);
  } finally {
    listLoading = false;
    if (hasActiveRuns(runs)) {
      if (!pollTimer) startPolling();
    } else if (Date.now() - pollStartedAt < 1500) {
      // Keep the first polling window open so progress is observable for fast
      // runs; idle backoff starts after that short grace period.
    } else {
      stopPolling();
      scheduleIdleReconcile();
    }
  }
}

function startPolling() {
  if (idleReconcileTimer) {
    clearTimeout(idleReconcileTimer);
    idleReconcileTimer = null;
  }
  if (pollTimer) return;
  pollStartedAt = Date.now();
  refreshRuns();
  pollTimer = setInterval(refreshRuns, 1000);
}

// Idle runs still discover externally created jobs and pruning without polling
// the list every second; reconciliation resumes fast polling when work appears.
function scheduleIdleReconcile() {
  if (idleReconcileTimer) return;
  idleReconcileTimer = setTimeout(() => {
    idleReconcileTimer = null;
    void refreshRuns();
  }, 15000);
}

let lastDetailKey = '';

function getRunSignals(r) {
  if (r.source === 'import' || r.output === 'import') {
    return { traces: true, logs: false, metrics: false };
  }
  if (r.source === 'remotetap') {
    return { traces: true, logs: true, metrics: true };
  }
  // Signal selection is always the config's signals object.
  if (r.config?.signals) {
    return r.config.signals;
  }
  // Default to traces
  return { traces: true, logs: false, metrics: false };
}

const SIGNAL_NAMES = { traces: 'Traces', logs: 'Logs', metrics: 'Metrics' };

// One chip per selected signal, named in words and coloured by its token; a job
// with no signal selected reads as traces, like getRunSignals.
function getSignalBadge(signals) {
  const selected = Object.keys(SIGNAL_NAMES).filter(s => signals && signals[s]);
  if (selected.length === 0) selected.push('traces');
  return selected.map(s => '<span class="signal-badge ' + s + '">' + SIGNAL_NAMES[s] + '</span>').join('');
}

var _emptyStateHTML = null;
var _runListDelegated = false;

// Markup the script built itself, never job data: every top-level node of it joins the parent.
function appendTrustedHtml(parent, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html.trim();
  parent.append(tpl.content);
}

function buildRunCard(r) {
  const card = document.createElement('div');
  card.className = 'run-card' +
    (r.status === 'running' ? ' running' : '') +
    (r.status === 'completed' ? ' completed' : '');
  card.dataset.runId = r.id;
  card.tabIndex = 0;
  card.setAttribute('role', 'button');
  // Named for what the card shows, so the name stays true whether or not its detail is open;
  // aria-expanded says which. The job whose evidence is open in Run Detail keeps it across re-renders.
  card.setAttribute('aria-label', 'Run detail for ' + r.id);
  card.setAttribute('aria-controls', 'detail-section');
  if (r.id === selectedRunID) card.setAttribute('aria-expanded', 'true');

  // The headline leads with the state dot and the job's name; the signal chips follow it.
  const statusDot = document.createElement('div');
  statusDot.className = 'status ' + statusClass(r.status);

  const scenario = r.scenario || r.config?.scenario || '';
  const idDiv = document.createElement('div');
  idDiv.className = 'id';
  const runID = document.createElement('span');
  runID.className = 'run-id';
  runID.textContent = r.id;
  idDiv.appendChild(runID);
  if (scenario) idDiv.appendChild(document.createTextNode(' \u00B7 ' + scenario));

  const signals = getRunSignals(r);
  const chips = document.createElement('span');
  chips.className = 'signals';
  appendTrustedHtml(chips, getSignalBadge(signals));

  const headline = document.createElement('div');
  headline.className = 'headline';
  headline.append(statusDot, idDiv, chips);

  const isImported = r.source === 'import' || r.output === 'import';
  const metaParts = [formatTime(r.started_at), r.status];
  if (isImported) {
    metaParts.push('imported');
  } else if (r.source === 'remotetap') {
    metaParts.push('live collector');
  } else {
    if (r.config?.span_count) metaParts.push(r.config.span_count + ' span budget');
    var tc = r.config?.trace_count;
    if (tc !== undefined) metaParts.push((tc === 0 ? '\u221e' : tc) + ' traces');
  }
  // Each part stays whole when the hint wraps, so a count never leaves its unit.
  const metaDiv = document.createElement('div');
  metaDiv.className = 'meta';
  metaParts.forEach((part, i) => {
    if (i) metaDiv.appendChild(document.createTextNode(' \u00B7 '));
    const span = document.createElement('span');
    span.textContent = part;
    metaDiv.appendChild(span);
  });

  const info = document.createElement('div');
  info.className = 'info';
  info.append(headline, metaDiv);
  card.appendChild(info);

  const stats = document.createElement('div');
  stats.className = 'stats';
  const spanStat = document.createElement('span');
  spanStat.textContent = (r.span_count || 0) + ' spans';
  stats.appendChild(spanStat);
  const terminal = r.status === 'completed' || r.status === 'failed' || r.status === 'stopped';
  const logCount = terminal ? (r.log_record_count ?? 0) : (r.log_count_completed ?? 0);
  const metricCount = terminal ? (r.metric_record_count ?? 0) : (r.metric_count_completed ?? 0);
  if (signals.logs) {
    const s = document.createElement('span');
    s.textContent = logCount + (terminal ? ' log records' : ' logs (progress)');
    stats.appendChild(s);
  }
  if (signals.metrics) {
    const s = document.createElement('span');
    s.textContent = metricCount + (terminal ? ' metric records' : ' metrics (progress)');
    stats.appendChild(s);
  }
  // A job still running, or one imported without timings, has no duration to show.
  if (r.duration_ns) {
    const durSpan = document.createElement('span');
    durSpan.innerHTML = formatDuration(r.duration_ns);
    stats.appendChild(durSpan);
  }
  card.appendChild(stats);

  const actions = document.createElement('div');
  actions.className = 'actions';
  const addAction = (action, label, cls) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = cls;
    btn.dataset.runAction = action;
    btn.textContent = label;
    actions.appendChild(btn);
  };
  if (r.status === 'running') addAction('pause', 'Pause', 'btn btn-secondary');
  else if (r.status === 'paused') addAction('resume', 'Resume', 'btn btn-secondary');
  if (r.status === 'running' || r.status === 'pending' || r.status === 'paused') addAction('stop', 'Stop', 'btn btn-danger');
  if (actions.childElementCount) card.appendChild(actions);
  return card;
}

function renderRunList() {
  const list = document.getElementById('run-list');
  const search = (document.getElementById('filter-search').value || '').toLowerCase();
  let entries = Object.values(runs).sort((a, b) => new Date(b.started_at) - new Date(a.started_at));

  const checkedSignals = [];
  document.querySelectorAll('#run-filter-signals input[type="checkbox"]:checked').forEach(c => checkedSignals.push(c.value));
  if (checkedSignals.length > 0 && checkedSignals.length < 3) {
    entries = entries.filter(r => {
      const signals = getRunSignals(r);
      return (checkedSignals.includes('traces') && (signals.traces || r.has_trace_data || r.trace_data)) ||
        (checkedSignals.includes('logs') && (signals.logs || r.has_log_data || r.log_data)) ||
        (checkedSignals.includes('metrics') && (signals.metrics || r.has_metric_data || r.metric_data));
    });
  }
  if (search) {
    entries = entries.filter(r => r.id.toLowerCase().includes(search) || (r.scenario || '').toLowerCase().includes(search));
  }

  if (_emptyStateHTML === null) {
    _emptyStateHTML = list.innerHTML;
  }
  const allRuns = Object.values(runs);
  document.getElementById('pause-all-btn').style.display = allRuns.some(r => r.status === 'running') ? '' : 'none';
  document.getElementById('resume-all-btn').style.display = allRuns.some(r => r.status === 'paused') ? '' : 'none';
  document.getElementById('stop-all-btn').style.display = allRuns.some(r => ['running', 'paused', 'pending'].includes(r.status)) ? '' : 'none';

  if (entries.length === 0) {
    if (Object.keys(runs).length === 0) {
      list.innerHTML = _emptyStateHTML;
      return;
    }
    list.innerHTML = '<div class="empty"><p>No jobs match the current filter.</p></div>';
    return;
  }
  const focused = document.activeElement;
  const focusedCard = focused && focused.closest('.run-card');
  const focusedID = focusedCard && focusedCard.dataset.runId;
  const focusedAction = focused && focused.dataset.runAction;
  list.replaceChildren();
  entries.forEach((r) => list.appendChild(buildRunCard(r)));
  if (focusedID) {
    const card = Array.from(list.children).find(node => node.dataset.runId === focusedID);
    if (card) {
      const target = focusedAction ? Array.from(card.querySelectorAll('[data-run-action]')).find(node => node.dataset.runAction === focusedAction) : card;
      (target || card).focus({ preventScroll: true });
    }
  }
  if (!_runListDelegated) {
    _runListDelegated = true;
    list.addEventListener('click', (e) => {
      const card = e.target.closest('.run-card');
      if (!card) return;
      const id = card.dataset.runId;
      const actionBtn = e.target.closest('[data-run-action]');
      if (actionBtn) {
        e.stopPropagation();
        const action = actionBtn.dataset.runAction;
        if (action === 'pause') pauseRun(id);
        else if (action === 'resume') resumeRun(id);
        else if (action === 'stop') stopRun(id);
        return;
      }
      if (!e.target.closest('button')) showDetail(id);
    });
    list.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('run-card')) {
        e.preventDefault();
        showDetail(e.target.dataset.runId);
      }
    });
  }
}

// The job open in Run Detail is marked expanded on its card at once; buildRunCard keeps it across re-renders.
function markOpenJob(id) {
  document.querySelectorAll('#run-list .run-card[aria-expanded]').forEach(card => card.removeAttribute('aria-expanded'));
  const card = id && document.querySelector('#run-list .run-card[data-run-id="' + CSS.escape(id) + '"]');
  if (card) card.setAttribute('aria-expanded', 'true');
}

function inView(el) {
  const box = el.getBoundingClientRect();
  return box.top >= 0 && box.bottom <= window.innerHeight;
}

// Run Detail is a sheet docked on the right. Opening it pads the page by its width (body.detail-open)
// so the Jobs list stays in view beside it, and moves focus to the title: a keyboard user has left
// the card, and reads which job is in view before the controls. Selecting another job while the sheet
// is open updates it in place and leaves focus on that card.
async function showDetail(id) {
  const section = document.getElementById('detail-section');
  const opening = section.classList.contains('hidden');
  const card = document.querySelector('.run-card[data-run-id="' + CSS.escape(id) + '"]');
  const cardWasInView = !!card && inView(card);
  selectedRunID = id;
  const request = ++detailRequest;
  detailLoading = true;
  section.classList.remove('hidden');
  document.body.classList.add('detail-open');
  markOpenJob(id);
  // The narrower page column reflows, which can push a card that was in view out of it; bring it
  // back, and no further. A card that was already off-screen is left where it is.
  if (cardWasInView && !inView(card)) card.scrollIntoView({ block: 'nearest' });
  // Measure the sheet now, so the first render uses the right column span (see spanDetailColspan).
  detailNarrow = section.clientWidth <= DETAIL_NARROW_PX;
  document.getElementById('detail-id').textContent = id;
  document.getElementById('detail-content').textContent = 'Loading...';
  lastDetailKey = '';
  if (opening) section.querySelector('.detail-head h2').focus({ preventScroll: true });
  try {
    const r = await fetchRunDetail(id, request);
    if (selectedRunID === id && request === detailRequest) detailLoading = false;
    if (r) renderDetail(r);
  } catch (e) {
    if (selectedRunID === id && request === detailRequest) detailLoading = false;
    if (selectedRunID === id && request === detailRequest) {
      document.getElementById('detail-content').textContent = 'Failed to load run detail: ' + e.message;
    }
  }
}

// Closing only hides the sheet: the job keeps running, and polling re-renders
// nothing while no job is selected. Focus returns to the job's card, looked up
// by id since polling re-renders the list.
function closeDetail() {
  const section = document.getElementById('detail-section');
  if (!section || section.classList.contains('hidden')) return;
  const id = selectedRunID;
  selectedRunID = null;
  detailLoading = false;
  section.classList.add('hidden');
  document.body.classList.remove('detail-open');
  markOpenJob(null);
  document.getElementById('detail-id').textContent = '';
  document.getElementById('detail-content').replaceChildren();
  const list = document.getElementById('run-list');
  const card = (id && list.querySelector('.run-card[data-run-id="' + CSS.escape(id) + '"]')) || list.querySelector('.run-card');
  (card || document.getElementById('filter-search')).focus();
}

let detailTab = 'traces';

// --- Traces tab: trace list and trace waterfall ---

// Trace tab view state, kept per job like detailTab so polling re-renders keep
// the person's place. Opening another job starts again on the list.
let traceView = { runId: null };
function traceViewFor(runId) {
  if (traceView.runId !== runId) {
    traceView = { runId: runId, errorsOnly: false, openTraceId: null, selectedSpanId: null, toggled: new Map(), rawOpen: false };
  }
  return traceView;
}

// Controls in the trace views carry a focus key; after the evidence element is
// rebuilt, focus returns to the control with the same key.
function detailFocusKey() {
  const content = document.getElementById('detail-content');
  const active = document.activeElement;
  return content && active && content.contains(active) ? active.dataset.focusKey : null;
}

// Mirrors the sheet's container query in styles.css: below 42rem wide the waterfall hides its
// Duration column, so a selected span's detail must span the remaining columns.
const DETAIL_NARROW_PX = 42 * parseFloat(getComputedStyle(document.documentElement).fontSize);
let detailNarrow = false;
function spanDetailColspan() {
  return detailNarrow ? 2 : 3;
}

// The sheet answers to its own width (the viewport pushing it or a resize), so watch the sheet.
function watchDetailWidth() {
  const section = document.getElementById('detail-section');
  new ResizeObserver(() => {
    // A hidden sheet reports zero width; showDetail measures it again when it opens.
    if (section.classList.contains('hidden')) return;
    const narrow = section.clientWidth <= DETAIL_NARROW_PX;
    if (narrow === detailNarrow) return;
    detailNarrow = narrow;
    if (selectedRunID && runs[selectedRunID] && detailTab === 'traces') renderDetail(runs[selectedRunID]);
  }).observe(section);
}

function focusDetailKey(key, preventScroll = true) {
  const el = document.getElementById('detail-content');
  const target = key && el.querySelector('[data-focus-key="' + CSS.escape(key) + '"]');
  // In-place re-renders keep the scroll position; switching between the list
  // and a trace view scrolls the newly focused control into view.
  if (target) target.focus({ preventScroll });
}

// OTLP JSON carries uint64 nanoseconds as decimal strings; BigInt keeps
// differences exact where Number would already have lost nanoseconds.
function toNano(value) {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^-?\d+$/.test(value)) return BigInt(value);
  const n = Number(value);
  return Number.isFinite(n) ? BigInt(Math.trunc(n)) : 0n;
}

function formatNano(ns) {
  if (ns === 0n) return '0';
  const sign = ns < 0n ? '\u2212' : '';
  const abs = ns < 0n ? -ns : ns;
  if (abs < 1000n) return sign + abs.toString() + 'ns';
  const n = Number(abs);
  if (abs < 1000000n) return sign + (n / 1e3).toFixed(1) + '\u00B5s';
  if (abs < 1000000000n) return sign + (n / 1e6).toFixed(1) + 'ms';
  return sign + (n / 1e9).toFixed(2) + 's';
}

function otlpData(data) {
  if (data == null) return null;
  if (typeof data !== 'string') return data;
  try { return JSON.parse(data); } catch (e) { return null; }
}

function isSpanError(span) {
  return spanStatusName(span && span.status) === 'Error';
}

// protojson writes the enum name; other encoders may write its number.
function spanStatusName(status) {
  const code = (status && status.code) || 0;
  if (code === 'STATUS_CODE_ERROR' || code === 2) return 'Error';
  if (code === 'STATUS_CODE_OK' || code === 1) return 'OK';
  return 'Unset';
}

// The parent id of a root span is empty, or all zeros from some encoders.
function spanParentId(span) {
  const id = span.parentSpanId;
  return id && id !== '0000000000000000' ? id : '';
}

function spanService(resource) {
  const attr = ((resource && resource.attributes) || []).find(a => a.key === 'service.name');
  return (attr && attr.value && attr.value.stringValue) || '';
}

// Groups the whole payload by trace ID: a trace's spans arrive spread over many
// resourceSpans (one per export batch) and out of time order.
function groupTraces(traceData) {
  const traces = new Map();
  ((traceData && traceData.resourceSpans) || []).forEach(function(rs) {
    const service = spanService(rs.resource);
    (rs.scopeSpans || []).forEach(function(ss) {
      (ss.spans || []).forEach(function(span) {
        let trace = traces.get(span.traceId);
        if (!trace) traces.set(span.traceId, trace = { id: span.traceId, bySpanId: new Map(), roots: [], spans: [] });
        if (trace.bySpanId.has(span.spanId)) return;
        const node = { span: span, service: service, start: toNano(span.startTimeUnixNano), end: toNano(span.endTimeUnixNano),
          children: [], depth: 0, parentMissing: false };
        trace.bySpanId.set(span.spanId, node);
        trace.spans.push(node);
      });
    });
  });
  const byStart = (a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0);
  traces.forEach(function(trace) {
    trace.spans.forEach(function(node) {
      const parentId = spanParentId(node.span);
      const parent = parentId ? trace.bySpanId.get(parentId) : null;
      if (parent && parent !== node) parent.children.push(node);
      else { trace.roots.push(node); node.parentMissing = !!parentId; }
    });
    // Depth comes from a walk from the roots. A span whose parent is missing
    // from the capture is a root; a span in a parent loop is shown as a root too.
    const stack = trace.roots.map(node => [node, 0]);
    const seen = new Set();
    while (stack.length) {
      const [node, depth] = stack.pop();
      if (seen.has(node)) continue;
      seen.add(node);
      node.depth = depth;
      node.children.sort(byStart);
      for (let i = node.children.length - 1; i >= 0; i--) stack.push([node.children[i], depth + 1]);
    }
    trace.spans.forEach(function(node) {
      if (!seen.has(node)) { node.depth = 0; node.parentMissing = true; trace.roots.push(node); }
    });
    trace.roots.sort(byStart);
    trace.root = trace.roots[0];
    // Services read root first, then by how many spans they own.
    const owned = new Map();
    trace.spans.forEach(n => { if (n.service) owned.set(n.service, (owned.get(n.service) || 0) + 1); });
    trace.services = Array.from(owned.keys()).sort((a, b) => ((b === trace.root.service) - (a === trace.root.service)) || (owned.get(b) - owned.get(a)));
    trace.start = trace.spans.reduce((min, n) => (n.start < min ? n.start : min), trace.spans[0].start);
    trace.end = trace.spans.reduce((max, n) => (n.end > max ? n.end : max), trace.spans[0].end);
    trace.duration = trace.end > trace.start ? trace.end - trace.start : 0n;
    trace.errorCount = trace.spans.filter(n => isSpanError(n.span)).length;
  });
  return Array.from(traces.values());
}

// OTLP AnyValue: strings as-is, scalars as text, aggregates bracketed.
function otlpValueText(value) {
  if (value == null) return '';
  if (typeof value !== 'object') return String(value);
  if ('stringValue' in value) return String(value.stringValue);
  if ('intValue' in value) return String(value.intValue);
  if ('doubleValue' in value) return String(value.doubleValue);
  if ('boolValue' in value) return value.boolValue ? 'true' : 'false';
  if (value.arrayValue) return '[' + (value.arrayValue.values || []).map(otlpValueText).join(', ') + ']';
  if (value.kvlistValue) return '{' + (value.kvlistValue.values || []).map(kv => kv.key + ': ' + otlpValueText(kv.value)).join(', ') + '}';
  if ('bytesValue' in value) return '<' + String(value.bytesValue || '').length + ' bytes>';
  return JSON.stringify(value);
}

function attrListHtml(attributes) {
  return '<div class="attr-list">' + attributes.map(function(attr) {
    return '<span class="attr-item"><strong>' + escapeHtml(attr.key) + ':</strong> ' + escapeHtml(otlpValueText(attr.value)) + '</span>';
  }).join('') + '</div>';
}

// Service column text: the first service, then how many more (the title lists all).
function serviceLabel(services) {
  const all = escapeAttr(services.join(', '));
  return '<span title="' + all + '">' + escapeHtml(services[0] || '\u2014') + (services.length > 1 ? ' + ' + (services.length - 1) + ' more' : '') + '</span>';
}

function renderTraces(r) {
  const view = traceViewFor(r.id);
  const data = otlpData(r.trace_data);
  if (!data) return '<div class="error">Failed to parse trace data</div>';
  const traces = groupTraces(data);
  if (!traces.length) return '<p class="capture-unavailable">No spans were retained in this capture.</p>';
  const open = traces.find(t => t.id === view.openTraceId);
  return open ? renderTraceView(open, view) : renderTraceList(r, traces, view);
}

// One row per trace: traces with errors first, then the newest. The list is
// capped so a run with thousands of traces stays readable.
function renderTraceList(r, traces, view) {
  const limit = 200;
  const all = traces.slice().sort((a, b) => ((b.errorCount > 0) - (a.errorCount > 0)) || (b.start > a.start ? 1 : b.start < a.start ? -1 : 0));
  const shown = view.errorsOnly ? all.filter(t => t.errorCount > 0) : all;
  const spanTotal = shown.reduce((sum, t) => sum + t.spans.length, 0);
  const errored = shown.filter(t => t.errorCount > 0).length;
  // Lead with the outcome; the count sits in the same pill the trace view uses.
  const count = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');
  const summary = errored
    ? (view.errorsOnly ? 'Showing ' : '') + '<span class="severity-tag error">' + errored + ' of ' + all.length + '</span> traces with errors \u00B7 ' + count(spanTotal, 'span')
    : count(all.length, 'trace') + ' \u00B7 ' + count(spanTotal, 'span') + ' \u00B7 no errors';
  let html = '<div class="trace-toolbar"><p class="capture-context">' + summary + '</p>' +
    '<label class="trace-filter"><input type="checkbox" data-trace-action="errors-only" data-focus-key="errors-only"' + (view.errorsOnly ? ' checked' : '') + '> Errors only</label></div>';
  if (r.capture_truncated) {
    html += '<p class="capture-context trace-note">Capture truncated: ' + escapeHtml(formatCaptureDropped(r.capture_dropped)) + ' were not retained, so these counts cover the retained spans only.</p>';
  }
  if (shown.length > limit) {
    html += '<p class="capture-context trace-note">Showing the first ' + limit + ' of ' + shown.length + ' traces; traces with errors sort first.</p>';
  }
  const rows = shown.slice(0, limit).map(function(t) {
    const errors = t.errorCount ? '<span class="severity-tag error">' + t.errorCount + '</span>' : '<span class="detail-muted">0</span>';
    return '<tr class="trace-row" data-trace-id="' + escapeAttr(t.id) + '">' +
      '<td class="trace-label"><button type="button" class="trace-open" data-trace-action="open" data-focus-key="trace:' + escapeAttr(t.id) + '">' +
        '<span class="trace-name">' + escapeHtml(t.root.span.name || '(unnamed span)') + '</span><span class="trace-id" title="' + escapeAttr(t.id) + '"><span class="trace-id-long">' + escapeHtml(t.id.slice(0, 16)) + '\u2026</span><span class="trace-id-short">' + escapeHtml(t.id.slice(0, 12)) + '\u2026</span></span></button></td>' +
      '<td class="trace-service">' + serviceLabel(t.services) + '</td>' +
      '<td class="measurement">' + t.spans.length + '</td>' +
      '<td class="measurement">' + errors + '</td>' +
      '<td class="measurement">' + formatNano(t.duration) + '</td>' +
      '<td class="measurement">' + new Date(Number(t.start / 1000000n)).toLocaleTimeString() + '</td></tr>';
  });
  html += buildTable('Traces', [
    { label: 'Trace' }, { label: 'Service' }, { label: 'Spans' }, { label: 'Errors' }, { label: 'Duration' }, { label: 'Started' }
  ], rows.join(''), 'trace-list');
  const pretty = typeof r.trace_data === 'string' ? r.trace_data : JSON.stringify(r.trace_data, null, 2);
  html += '<details class="trace-raw"' + (view.rawOpen ? ' open' : '') + '><summary data-focus-key="raw">Raw OTLP JSON<span class="detail-muted"> \u00B7 ' +
    all.reduce((sum, t) => sum + t.spans.length, 0) + ' spans</span></summary>' +
    '<pre aria-label="Trace data" tabindex="0">' + escapeHtml(pretty) + '</pre></details>';
  return html;
}

// Bars take the color of their nesting depth from a short palette that cycles, so
// a parent never shares its children's color. The stylesheet defines one
// --wb-depth-N token per entry.
const DEPTH_COLORS = 6;

// Nested waterfall: spans under their parents in time order, bars scaled from
// the trace start. A large trace opens with deeper levels collapsed so thousands
// of spans are never rendered blindly; each span with children has a toggle, and
// one whose subtree is deeper than one level also gets a control for the whole
// subtree.
function renderTraceView(trace, view) {
  const large = trace.spans.length > 200;
  const isOpen = node => {
    const toggled = view.toggled.get(node.span.spanId);
    return toggled === undefined ? !large || node.depth < 2 : toggled;
  };
  // One walk over every span, open or not: the visible rows in order (a span
  // shows when every ancestor is open), how many spans sit under each node, and
  // whether each subtree is open all the way down.
  const rows = [];
  const order = [];
  const visited = new Set();
  const stack = trace.roots.slice().reverse().map(node => [node, true]);
  while (stack.length) {
    const [node, shown] = stack.pop();
    if (visited.has(node)) continue;
    visited.add(node);
    order.push(node);
    if (shown) rows.push(node);
    const childrenShown = shown && isOpen(node);
    for (let i = node.children.length - 1; i >= 0; i--) stack.push([node.children[i], childrenShown]);
  }
  const position = new Map(order.map((node, i) => [node, i]));
  const under = new Map();
  const wholeOpen = new Map();
  const nested = new Map();
  for (let i = order.length - 1; i >= 0; i--) {
    const node = order[i];
    let count = 0;
    let open = isOpen(node);
    let deep = false;
    node.children.forEach(child => {
      // A span in a parent loop lists a root as its child; that edge was not
      // followed on the way down, so it is left out here too.
      if (position.get(child) <= i) return;
      count += 1 + under.get(child);
      open = open && wholeOpen.get(child);
      deep = deep || under.get(child) > 0;
    });
    under.set(node, count);
    wholeOpen.set(node, count > 0 ? open : true);
    nested.set(node, deep);
  }
  const maxDepth = trace.spans.reduce((max, n) => (n.depth > max ? n.depth : max), 0);
  const scale = trace.duration > 0n ? trace.duration : 1n;
  const pct = x => (Number((x > 0n ? x : 0n) * 10000n / scale) / 100).toFixed(2);
  const multiService = trace.services.length > 1;

  const ticks = [0, 25, 50, 75].map(p => '<span class="span-tick" style="left:' + p + '%">' + formatNano(trace.duration * BigInt(p) / 100n) + '</span>').join('') +
    '<span class="span-tick" style="left:100%">' + formatNano(trace.duration) + '</span>';
  let body = '<tr class="span-axis" aria-hidden="true"><td></td><td></td><td class="span-track-cell"><div class="span-track axis">' + ticks + '</div></td></tr>';
  body += rows.map(function(node) {
    const id = node.span.spanId;
    const name = node.span.name || '(unnamed span)';
    const error = isSpanError(node.span);
    const duration = node.end - node.start;
    const offset = node.start > trace.start ? node.start - trace.start : 0n;
    const open = isOpen(node);
    const selected = view.selectedSpanId === id;
    let html = '<tr class="span-row' + (selected ? ' selected' : '') + '" data-span-id="' + escapeAttr(id) + '" data-depth="' + node.depth + '">';
    html += '<td class="span-label"><div class="span-label-inner" style="--depth:' + node.depth + '">';
    html += node.children.length
      ? '<button type="button" class="span-toggle" data-trace-action="toggle" data-focus-key="span:' + escapeAttr(id) + ':toggle" aria-expanded="' + open + '" aria-label="' +
        escapeAttr((open ? 'Collapse ' : 'Expand ') + node.children.length + (node.children.length === 1 ? ' child of ' : ' children of ') + name) + '">' + (open ? '\u2212' : '+') + '</button>'
      : '<span class="span-toggle" aria-hidden="true"></span>';
    html += '<button type="button" class="span-open" data-trace-action="select" data-focus-key="span:' + escapeAttr(id) + ':open"' +
      (error ? ' aria-label="' + escapeAttr(name + ' (error)') + '"' : '') + (selected ? ' aria-expanded="true" aria-controls="span-detail"' : '') + '>' + escapeHtml(name) + '</button>';
    if (error) html += '<span class="severity-tag error">Error</span>';
    // Where children have children of their own, closing them one by one is slow;
    // a second control opens or closes the whole subtree. Elsewhere it would
    // only repeat the toggle beside it.
    if (nested.get(node)) {
      const whole = wholeOpen.get(node);
      const count = under.get(node);
      const label = (whole ? 'Collapse' : 'Expand') + ' subtree of ' + name + ' (' + count + (count === 1 ? ' span)' : ' spans)');
      html += '<button type="button" class="span-subtree" data-trace-action="subtree" data-focus-key="span:' + escapeAttr(id) + ':subtree" aria-expanded="' + whole +
        '" aria-label="' + escapeAttr(label) + '" title="' + escapeAttr(label) + '">' + (whole ? '\u2212' : '+') + ' subtree</button>';
    }
    if (multiService) html += '<span class="span-service">' + escapeHtml(node.service || '\u2014') + '</span>';
    html += '</div></td>';
    html += '<td class="measurement">' + formatNano(duration) + '</td>';
    html += '<td class="span-track-cell"><div class="span-track"><span class="span-bar depth-' + (node.depth % DEPTH_COLORS) + (error ? ' error' : '') + '" style="left:' + pct(offset) + '%;width:' + pct(duration) +
      '%" title="' + escapeAttr('+' + formatNano(offset) + ' \u00B7 ' + formatNano(duration)) + '"></span></div></td></tr>';
    if (selected) html += renderSpanDetail(trace, node, multiService);
    return html;
  }).join('');

  let html = '<div class="trace-view-head"><button type="button" class="btn btn-secondary" data-trace-action="back" data-focus-key="back">\u2190 All traces</button>' +
    '<h3 class="trace-title">' + escapeHtml(trace.root.span.name || '(unnamed span)') + '</h3>' +
    '<p class="capture-context">Trace <span class="measurement">' + escapeHtml(trace.id) + '</span> \u00B7 ' +
    (trace.services.length > 1 ? escapeHtml(trace.services.join(', ')) + ' (' + trace.services.length + ' services)' : serviceLabel(trace.services)) +
    ' \u00B7 ' + trace.spans.length + (trace.spans.length === 1 ? ' span' : ' spans') + (trace.roots.length > 1 ? ' \u00B7 ' + trace.roots.length + ' root spans' : '') +
    ' \u00B7 ' + (trace.errorCount ? '<span class="severity-tag error">' + trace.errorCount + ' error' + (trace.errorCount === 1 ? '' : 's') + '</span>' : 'no errors') +
    ' \u00B7 <span class="measurement">' + formatNano(trace.duration) + '</span></p></div>';
  // The legend names the depths in this trace; past the palette the colors cycle.
  let legend = '';
  if (maxDepth > 0 || trace.errorCount) {
    legend = '<div class="trace-legend" role="group" aria-label="Bar colors"><span>Depth</span>';
    for (let depth = 0; depth <= Math.min(maxDepth, DEPTH_COLORS - 1); depth++) {
      legend += '<span class="trace-legend-item"><span class="span-swatch depth-' + depth + '" aria-hidden="true"></span>' + depth + '</span>';
    }
    if (maxDepth >= DEPTH_COLORS) legend += '<span class="trace-legend-note">colors repeat for deeper levels</span>';
    if (trace.errorCount) legend += '<span class="trace-legend-item"><span class="span-swatch error" aria-hidden="true"></span>Error</span>';
    legend += '</div>';
  }
  html += '<div class="trace-toolbar">' + legend + '<div class="trace-actions">' +
    '<button type="button" class="btn btn-secondary" data-trace-action="expand-all" data-focus-key="expand-all">Expand all</button>' +
    '<button type="button" class="btn btn-secondary" data-trace-action="collapse-all" data-focus-key="collapse-all">Collapse all</button></div></div>';
  if (rows.length < trace.spans.length) {
    html += '<p class="capture-context trace-note">' + (trace.spans.length - rows.length) + ' of ' + trace.spans.length + ' spans are collapsed. Expand a span to see its children, or use Expand all.</p>';
  }
  html += buildTable('Spans in trace', [{ label: 'Span' }, { label: 'Duration', width: '6rem' }, { label: 'Timeline' }], body, 'trace-waterfall');
  return html;
}

function renderSpanDetail(trace, node, multiService) {
  const span = node.span;
  const status = span.status || {};
  const statusName = spanStatusName(status);
  const facts = [
    'Kind <span class="measurement">' + escapeHtml((span.kind || '').replace('SPAN_KIND_', '') || '\u2014') + '</span>',
    'Status ' + (statusName === 'Error' ? '<span class="severity-tag error">Error</span>' : '<span class="measurement">' + statusName + '</span>') +
      (status.message ? ' <span class="measurement">' + escapeHtml(status.message) + '</span>' : ''),
    'Started <span class="measurement">+' + formatNano(node.start - trace.start) + '</span>',
    'Duration <span class="measurement">' + formatNano(node.end - node.start) + '</span>'
  ];
  if (multiService) facts.push('Service <span class="measurement">' + escapeHtml(node.service || '\u2014') + '</span>');
  const events = (span.events || []).map(ev => '<li><span class="measurement">+' + formatNano(toNano(ev.timeUnixNano) - trace.start) + '</span> ' +
    escapeHtml(ev.name || '(unnamed event)') + ((ev.attributes && ev.attributes.length) ? attrListHtml(ev.attributes) : '') + '</li>').join('');
  return '<tr class="span-detail" id="span-detail"><td colspan="' + spanDetailColspan() + '"><p class="span-facts">' + facts.map(fact => '<span class="span-fact">' + fact + '</span>').join('') + '</p>' +
    '<p class="capture-context">Span <span class="measurement">' + escapeHtml(span.spanId) + '</span>' +
    (spanParentId(span) ? ' \u00B7 parent <span class="measurement">' + escapeHtml(spanParentId(span)) + '</span>' +
      (node.parentMissing ? ' <span class="detail-muted">(not in this capture)</span>' : '') : '') + '</p>' +
    '<h4>Attributes</h4>' + ((span.attributes && span.attributes.length) ? attrListHtml(span.attributes) : '<p class="capture-context">None</p>') +
    '<h4>Events</h4>' + (events ? '<ul class="span-events">' + events + '</ul>' : '<p class="capture-context">None</p>') +
    '<pre tabindex="0">' + escapeHtml(JSON.stringify(span, null, 2)) + '</pre></td></tr>';
}

function openTrace(traceId) {
  if (!selectedRunID || !runs[selectedRunID]) return;
  const view = traceViewFor(selectedRunID);
  view.openTraceId = traceId;
  view.selectedSpanId = null;
  renderDetail(runs[selectedRunID]);
  focusDetailKey('back', false);
}

function backToTraceList() {
  if (!selectedRunID || !runs[selectedRunID]) return;
  const view = traceViewFor(selectedRunID);
  const traceId = view.openTraceId;
  view.openTraceId = null;
  view.selectedSpanId = null;
  renderDetail(runs[selectedRunID]);
  focusDetailKey('trace:' + traceId, false);
}

function handleTraceAction(action, el) {
  if (!selectedRunID || !runs[selectedRunID]) return;
  const view = traceViewFor(selectedRunID);
  const spanId = el.closest('[data-span-id]');
  if (action === 'open') openTrace(el.closest('[data-trace-id]').dataset.traceId);
  else if (action === 'back') backToTraceList();
  else if (action === 'toggle') {
    view.toggled.set(spanId.dataset.spanId, el.getAttribute('aria-expanded') !== 'true');
    renderDetail(runs[selectedRunID]);
  } else if (action === 'subtree' || action === 'expand-all' || action === 'collapse-all') {
    // Collapsed spans are not in the document, so the tree is regrouped from
    // the capture to reach every span a whole-subtree action covers.
    const data = otlpData(runs[selectedRunID].trace_data);
    const trace = data && groupTraces(data).find(t => t.id === view.openTraceId);
    if (!trace) return;
    const open = action === 'expand-all' ? true : action === 'collapse-all' ? false : el.getAttribute('aria-expanded') !== 'true';
    const pending = action === 'subtree' ? [trace.bySpanId.get(spanId.dataset.spanId)] : trace.roots.slice();
    const seen = new Set();
    while (pending.length) {
      const node = pending.pop();
      if (!node || !node.children.length || seen.has(node)) continue;
      seen.add(node);
      view.toggled.set(node.span.spanId, open);
      node.children.forEach(child => pending.push(child));
    }
    renderDetail(runs[selectedRunID]);
  } else if (action === 'select') {
    const id = spanId.dataset.spanId;
    view.selectedSpanId = view.selectedSpanId === id ? null : id;
    renderDetail(runs[selectedRunID]);
  }
}

function formatCaptureDropped(dropped) {
  // The API reports one total across signals (int64).
  if (typeof dropped === 'number') return dropped + ' items';
  if (dropped == null || typeof dropped !== 'object' || Array.isArray(dropped)) return '';
  var parts = [];
  if (dropped.traces) parts.push(dropped.traces + ' spans');
  if (dropped.logs) parts.push(dropped.logs + ' log records');
  if (dropped.metrics) parts.push(dropped.metrics + ' data points');
  return parts.join(', ');
}

function captureTruncationMessage(r) {
  var dropped = formatCaptureDropped(r.capture_dropped) || '0 items';
  var limit = r.capture_limit_bytes || 0;
  return 'Capture truncated: ' + dropped + ' not retained (per-signal limit ' + limit + ' bytes). Summaries show retained capture only.';
}

function appendCaptureWarning(el, r) {
  if (!r.capture_truncated) return;
  const warning = document.createElement('div');
  warning.className = 'error';
  warning.textContent = captureTruncationMessage(r);
  el.appendChild(warning);
}

function renderDetail(r) {
  // Build a key from the run's mutable fields and the Traces tab's view state.
  // If unchanged since last render, skip DOM replacement to preserve scroll
  // position in <pre> and the open raw-JSON disclosure.
  const view = traceViewFor(r.id);
  const key = JSON.stringify(r) + '|' + detailTab + '|' + spanDetailColspan() + '|' + JSON.stringify([view.errorsOnly, view.openTraceId, view.selectedSpanId, view.rawOpen, Array.from(view.toggled)]);
  const focusKey = detailFocusKey();
  if (key === lastDetailKey) return;
  lastDetailKey = key;

  const el = document.getElementById('detail-content');
  const signals = getRunSignals(r);
  const hasLogs = r.has_log_data || r.log_data || (r.log_count && r.log_count > 0);

  if (['pending', 'streaming', 'stopping'].includes(r.status)) {
    const label = {pending: 'Pending', streaming: 'Streaming', stopping: 'Stopping'}[r.status];
    el.textContent = label + ' — ' + (r.span_count || 0) + ' spans, ' +
      (r.log_count_completed || r.log_count || 0) + ' logs, ' +
      (r.metric_count_completed || r.metric_count || 0) + ' metrics';
    if (r.capture_truncated) {
      el.textContent += ' — ' + captureTruncationMessage(r);
    }
    if (r.status === 'pending' || (r.status === 'streaming' && r.source === 'remotetap')) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn btn-secondary';
      button.dataset.detailAction = r.status === 'streaming' ? 'stop-tap' : 'stop';
      button.dataset.runId = r.id;
      button.textContent = 'Stop';
      el.appendChild(button);
    }
    return;
  }
  // Running state
  if (r.status === 'running') {
    const done = r.trace_count_completed || 0;
    const total = r.trace_count;
    const tracesLabel = total === 0 ? `${done} / &infin;` : `${done} / ${total}`;
    var progressHtml = signals.traces ? '<div class="stat"><div class="value">' + tracesLabel + '</div><div class="label">Traces</div></div>' : '';
    if (hasLogs || signals.logs) {
      var logDone = r.log_count_completed || 0;
      var logTotal = r.log_count || 0;
      progressHtml += '<div class="stat"><div class="value">' + logDone + ' / ' + (logTotal || '?') + '</div><div class="label">Logs</div></div>';
    }
    if (signals.metrics) {
      var metricDone = r.metric_count_completed || 0;
      progressHtml += '<div class="stat"><div class="value">' + metricDone + ' / ' + (r.metric_count || '?') + '</div><div class="label">Metrics</div></div>';
    }
    el.innerHTML = '<div class="stat-row"><div class="stat"><div class="value"><span class="status-running" style="display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:8px;vertical-align:middle"></span>Running</div><div class="label">Status</div></div>' + progressHtml + '</div><div style="margin-top:12px"><button type="button" class="btn btn-secondary" data-detail-action="pause" data-run-id="' + escapeAttr(r.id) + '">Pause</button><button type="button" class="btn btn-secondary" data-detail-action="stop" data-run-id="' + escapeAttr(r.id) + '" style="margin-left:8px">Stop</button></div>';
    appendCaptureWarning(el, r);
    return;
  }

  // Paused state
  if (r.status === 'paused') {
    const done = r.trace_count_completed || 0;
    const total = r.trace_count;
    const tracesLabel = total === 0 ? `${done} / &infin;` : `${done} / ${total}`;
    var pausedHtml = signals.traces ? '<div class="stat"><div class="value">' + tracesLabel + '</div><div class="label">Traces</div></div>' : '';
    if (hasLogs || signals.logs) {
      pausedHtml += '<div class="stat"><div class="value">' + (r.log_count_completed || 0) + ' / ' + (r.log_count || '?') + '</div><div class="label">Logs</div></div>';
    }
    if (signals.metrics) {
      pausedHtml += '<div class="stat"><div class="value">' + (r.metric_count_completed || 0) + ' / ' + (r.metric_count || '?') + '</div><div class="label">Metrics</div></div>';
    }
    el.innerHTML = '<div class="stat-row"><div class="stat"><div class="value"><span class="status-paused" style="display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:8px;vertical-align:middle"></span>Paused</div><div class="label">Status</div></div>' + pausedHtml + '</div><div style="margin-top:12px"><button type="button" class="btn btn-secondary" data-detail-action="resume" data-run-id="' + escapeAttr(r.id) + '">Resume</button><button type="button" class="btn btn-secondary" data-detail-action="stop" data-run-id="' + escapeAttr(r.id) + '" style="margin-left:8px">Stop</button></div>';
    appendCaptureWarning(el, r);
    return;
  }

  // Failed state
  if (r.status === 'failed') {
    el.innerHTML = '<div class="stat-row"><div class="stat"><div class="value failed">Failed</div><div class="label">Status</div></div><div class="stat"><div class="value">' + formatDuration(r.duration_ns) + '</div><div class="label">Duration</div></div></div><div class="error">' + escapeHtml(r.error || 'Unknown error') + '</div>';
    appendCaptureWarning(el, r);
    return;
  }


  // ===== Completed status =====
  // Counts come pre-computed from the Go backend; do not re-derive client-side.
  var spanCountTotal = r.span_count || 0;
  var logRecordCount = r.log_record_count || 0;
  var logSeverities = r.log_severity_counts || {};
  const metricSeries = r.metric_series_count || 0;

  const isImported = r.source === 'import' || r.output === 'import';
  const tapped = r.source === 'remotetap';
  const source = isImported ? 'Imported capture' : tapped ? 'Remote TAP capture' : 'Generated capture';
  const stopped = r.status === 'stopped';
  const retained = [];
  function count(value, singular, plural = singular + 's') {
    return '<strong>' + value + '</strong> ' + (value === 1 ? singular : plural);
  }
  if (tapped || isImported) retained.push(count(r.trace_count || 0, 'trace'));
  retained.push(count(spanCountTotal, 'span'));
  if (logRecordCount || signals.logs) retained.push(count(logRecordCount, 'log record'));
  if (metricSeries || signals.metrics) retained.push(count(metricSeries, 'metric series', 'metric series'));
  let summaryHtml = '<h3 class="capture-outcome' + (stopped ? ' stopped' : '') + '">' + (stopped ? 'Stopped' : 'Completed') + '</h3>' +
    '<p class="capture-retained">Retained ' + retained.join(' · ') + '</p>' +
    '<p class="capture-context">' + source + (r.duration_ns ? ' · Duration ' + formatDuration(r.duration_ns) : '') + ' · Seed ' + (isImported ? '—' : (r.config?.seed ?? '—')) + '</p>';
  const stats = r.generator_stats;
  if (stats) {
    summaryHtml += '<p class="capture-context">Acknowledged: ' + (stats.acked_requests ?? 0) + '/' + (stats.attempted_requests ?? 0) + ' requests · ' +
      (stats.acked_items ?? 0) + '/' + (stats.attempted_items ?? 0) + ' items · Failed requests: ' + (stats.failed_requests ?? 0) + '</p>';
  }

  // Build tab bar
  var hasTraceData = !!(r.has_trace_data || r.trace_data);
  var hasLogData = logRecordCount > 0 || !!(r.has_log_data || r.log_data);
  var hasMetricData = metricSeries > 0 || !!(r.has_metric_data || r.metric_data);
  const availableTabs = [hasTraceData && 'traces', hasLogData && 'logs', hasMetricData && 'metrics'].filter(Boolean);
  if (!availableTabs.includes(detailTab)) detailTab = availableTabs[0] || 'traces';
  if (r.capture_truncated) {
    summaryHtml += '<div class="error">' + escapeHtml(captureTruncationMessage(r)) + '</div>';
  }
  const focusedSignal = el.contains(document.activeElement) && document.activeElement.dataset.tab;
  let evidence = '';
  if (availableTabs.length) {
    const labels = { traces: 'Traces', logs: 'Logs', metrics: 'Metrics' };
    const buttons = availableTabs.map(tab => `<button type="button" class="detail-tab" data-tab="${tab}" aria-pressed="${tab === detailTab}">${labels[tab]}</button>`);
    const format = r.format === 'protobuf' ? 'protobuf' : 'json';
    const href = '/api/runs/' + encodeURIComponent(r.id) + '/download?signal=' + detailTab + '&format=' + format;
    evidence = '<div class="detail-toolbar"><div class="detail-tabs" role="group" aria-label="Inspect retained signal">' + buttons.join('') + '</div>' +
      `<a href="${escapeAttr(href)}" download>Download ${detailTab} (${format.toUpperCase()})</a></div>`;
  } else {
    evidence = '<p class="capture-unavailable">No retained signal data is available to inspect.</p>';
  }
  if (detailTab === 'logs' && hasLogData) {
    if (logRecordCount) {
      evidence += '<p class="capture-severity">' + ['info', 'warn', 'error', 'fatal'].map(s => s.toUpperCase() + ' ' + (logSeverities[s] || 0)).join(' · ') + '</p>';
    }
    if (r.log_data) evidence += renderLogTable(r.log_data);
  } else if (detailTab === 'traces' && r.trace_data) {
    evidence += renderTraces(r);
  } else if (detailTab === 'metrics' && r.metric_data) {
    evidence += renderMetricTable(r.metric_data);
  }
  el.innerHTML = summaryHtml + evidence;
  if (availableTabs.includes(focusedSignal)) el.querySelector(`[data-tab="${focusedSignal}"]`).focus({preventScroll: true});
  else if (focusKey) focusDetailKey(focusKey);
}

function switchDetailTab(tab) {
  detailTab = tab;
  // Re-render will fire via polling or we can manually trigger
  const detailId = document.getElementById('detail-id').textContent;
  const r = runs[detailId];
  if (r) renderDetail(r);
}

// Shared table shell for log/metric OTLP renderers. Call sites keep signal-specific
// cell formatting, OTLP unwrapping, and detail-row wiring.
function buildTable(label, headers, bodyHtml, tableClass = '') {
  var html = '<table class="log-table ' + tableClass + '"><thead><tr>';
  for (var i = 0; i < headers.length; i++) {
    var h = headers[i];
    html += '<th' + (h.width ? ' style="width:' + h.width + '"' : '') + '>' + h.label + '</th>';
  }
  html += '</tr></thead><tbody>' + (bodyHtml || '') + '</tbody></table>';
  return '<div class="detail-scroll" tabindex="0" role="region" aria-label="' + label + '">' + html + '</div>';
}

function logBodyLabel(body) {
  const value = body?.stringValue;
  if (typeof value === 'string' && value.trimStart().startsWith('{')) {
    try {
      const { message } = JSON.parse(value);
      if (typeof message === 'string' && message.trim()) return message;
    } catch { /* A body starting with a brace can still be plain text. */ }
  }
  return value || (body && JSON.stringify(body)) || 'Inspect record';
}

function renderLogTable(logData) {
  let logs;
  try {
    logs = typeof logData === 'string' ? JSON.parse(logData) : logData;
  } catch(e) { return '<div class="error">Failed to parse log data</div>'; }

  var bodyHtml = '';
  if (logs.resourceLogs) {
    var allRecords = [];
    logs.resourceLogs.forEach(function(rl) {
      if (rl.scopeLogs) rl.scopeLogs.forEach(function(sl) {
        if (sl.logRecords) sl.logRecords.forEach(function(lr) {
          allRecords.push(lr);
        });
      });
    });

    allRecords.slice(0, 200).forEach(function(lr, idx) {
      var sev = (lr.severityText || 'info').toLowerCase();
      var sevClass = sev === 'warn' ? 'warn' : sev === 'error' ? 'error' : sev === 'fatal' ? 'fatal' : 'info';
      var ts = lr.timeUnixNano ? new Date(lr.timeUnixNano / 1e6).toLocaleTimeString() : '-';

      var traceIdStr = '';
      if (lr.traceId) {
        traceIdStr = typeof lr.traceId === 'string' ? lr.traceId.substring(0, 16) : '';
      }

      bodyHtml += '<tr class="log-row" data-log-idx="' + idx + '">';
      bodyHtml += '<td><span class="severity-tag ' + sevClass + '">' + escapeHtml(lr.severityText || 'INFO') + '</span></td>';
      bodyHtml += '<td class="measurement">' + ts + '</td>';
      bodyHtml += '<td><button type="button" class="log-body" aria-controls="log-detail-' + idx + '" aria-expanded="false">' + escapeHtml(logBodyLabel(lr.body)) + '</button></td>';
      bodyHtml += '<td class="measurement">' + (traceIdStr ? escapeHtml(traceIdStr) + '…' : '—') + '</td>';
      bodyHtml += '</tr>';

      // Detail row (hidden)
      bodyHtml += '<tr class="log-detail" id="log-detail-' + idx + '"><td colspan="4">';
      bodyHtml += '<p class="log-detail-time">Timestamp: <span class="measurement">' + ts + '</span></p>';
      bodyHtml += '<pre>' + escapeHtml(JSON.stringify(lr, null, 2)) + '</pre>';
      if (lr.attributes && lr.attributes.length) {
        bodyHtml += attrListHtml(lr.attributes);
      }
      bodyHtml += '</td></tr>';
    });
  }

  return buildTable('Log records', [
    { label: 'Severity', width: '52px' },
    { label: 'Timestamp', width: '140px' },
    { label: 'Body' },
    { label: 'Trace ID', width: '80px' }
  ], bodyHtml, 'log-records');
}

function toggleLogDetail(row, idx) {
  var detail = document.getElementById('log-detail-' + idx);
  if (!detail) return;
  var isOpen = detail.classList.contains('open');
  // Close all
  document.querySelectorAll('.log-detail.open').forEach(function(el) { el.classList.remove('open'); });
  document.querySelectorAll('.log-table tr.expanded').forEach(function(el) {
    el.classList.remove('expanded');
    el.querySelector('.log-body').setAttribute('aria-expanded', 'false');
  });
  if (!isOpen) {
    detail.classList.add('open');
    row.classList.add('expanded');
    row.querySelector('.log-body').setAttribute('aria-expanded', 'true');
  }
}

// OTLP JSON normally carries uint64 counts as decimal strings.
function histogramCount(points) {
  let total = 0n;
  for (const point of points) {
    const count = point.count ?? 0;
    if (!(typeof count === 'string' && /^\d+$/.test(count)) && !(Number.isSafeInteger(count) && count >= 0)) return '?';
    total += BigInt(count);
  }
  return total.toString();
}

function renderMetricTable(metricData) {
  let metrics;
  try {
    metrics = typeof metricData === 'string' ? JSON.parse(metricData) : metricData;
  } catch(e) { return '<div class="error">Failed to parse metric data</div>'; }

  var bodyHtml = '';
  if (metrics.resourceMetrics) {
    var allMetrics = [];
    metrics.resourceMetrics.forEach(function(rm) {
      if (rm.scopeMetrics) rm.scopeMetrics.forEach(function(sm) {
        if (sm.metrics) sm.metrics.forEach(function(m) {
          allMetrics.push(m);
        });
      });
    });

    allMetrics.slice(0, 200).forEach(function(m) {
      var type = 'gauge';
      var dataPoints = [];
      if (m.gauge) { type = 'gauge'; dataPoints = m.gauge.dataPoints || []; }
      else if (m.sum) { type = 'sum'; dataPoints = m.sum.dataPoints || []; }
      else if (m.histogram) { type = 'histogram'; dataPoints = m.histogram.dataPoints || []; }

      const typeBadge = '<span class="metric-type">' + type.toUpperCase() + '</span>';
      const ts = dataPoints.length > 0 && dataPoints[0].timeUnixNano
        ? new Date(Number(dataPoints[0].timeUnixNano) / 1e6).toLocaleTimeString()
        : '-';
      bodyHtml += '<tr>';
      bodyHtml += '<td>' + typeBadge + '</td>';
      bodyHtml += '<td><strong>' + escapeHtml(m.name || '') + '</strong>';
      if (m.description) {
        bodyHtml += '<br><span class="detail-muted">' + escapeHtml(m.description) + '</span>';
      }
      bodyHtml += '<span class="metric-context">' + typeBadge + '<span class="measurement">' + ts + '</span></span></td>';
      bodyHtml += '<td class="measurement">';

      if (type === 'histogram') {
        var hSum = 0;
        dataPoints.forEach(function(dp) {
          hSum += dp.sum || 0;
        });
        bodyHtml += 'count: ' + histogramCount(dataPoints) + ', sum: ' + hSum;
        if (dataPoints.length > 0 && dataPoints[0].bucketCounts) {
          bodyHtml += '<br>buckets: [' + dataPoints[0].bucketCounts.join(', ') + ']';
        }
      } else {
        dataPoints.slice(0, 3).forEach(function(dp, idx) {
          if (idx > 0) bodyHtml += '<br>';
          var val = dp.asInt !== undefined ? dp.asInt : (dp.asDouble !== undefined ? dp.asDouble : '?');
          bodyHtml += val;
        });
        if (dataPoints.length > 3) {
          bodyHtml += '<br><span class="detail-muted">…and ' + (dataPoints.length - 3) + ' more</span>';
        }
      }

      bodyHtml += '</td>';
      bodyHtml += '<td class="measurement">' + ts + '</td>';
      bodyHtml += '</tr>';
    });
  }

  return buildTable('Metric series', [
    { label: 'Type', width: '80px' },
    { label: 'Name' },
    { label: 'Value(s)' },
    { label: 'Timestamp', width: '140px' }
  ], bodyHtml, 'metric-series');
}

function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

// HTML text escaping does not cover quotes, so attribute values need their own
// helper before they are interpolated into markup.
function escapeAttr(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

let _detailContentDelegated = false;

function wireDetailContentDelegation() {
  if (_detailContentDelegated) return;
  _detailContentDelegated = true;
  const el = document.getElementById('detail-content');
  if (!el) return;
  el.addEventListener('click', (e) => {
    const tab = e.target.closest('.detail-tab[data-tab]');
    if (tab) {
      switchDetailTab(tab.dataset.tab);
      return;
    }
    const actionBtn = e.target.closest('[data-detail-action]');
    if (actionBtn) {
      const action = actionBtn.dataset.detailAction;
      const id = actionBtn.dataset.runId;
      if (action === 'pause') pauseRun(id);
      else if (action === 'resume') resumeRun(id);
      else if (action === 'stop') stopRun(id);
      else if (action === 'stop-tap') stopTapRun(id);
      return;
    }
    const traceAction = e.target.closest('[data-trace-action]');
    if (traceAction) {
      handleTraceAction(traceAction.dataset.traceAction, traceAction);
      return;
    }
    // A click anywhere on a trace row opens it; anywhere on a span row selects it.
    const traceRow = e.target.closest('tr[data-trace-id]');
    if (traceRow) {
      openTrace(traceRow.dataset.traceId);
      return;
    }
    const spanRow = e.target.closest('tr[data-span-id]');
    if (spanRow) {
      handleTraceAction('select', spanRow.querySelector('.span-open'));
      return;
    }
    const logRow = e.target.closest('tr.log-row[data-log-idx]');
    if (logRow) toggleLogDetail(logRow, parseInt(logRow.dataset.logIdx, 10));
  });
  el.addEventListener('change', (e) => {
    const filter = e.target.closest('[data-trace-action="errors-only"]');
    if (filter && selectedRunID && runs[selectedRunID]) {
      traceViewFor(selectedRunID).errorsOnly = filter.checked;
      renderDetail(runs[selectedRunID]);
    }
  });
  // toggle does not bubble; remember the disclosure so the next re-render keeps it.
  el.addEventListener('toggle', (e) => {
    if (e.target.matches('details.trace-raw') && selectedRunID) traceViewFor(selectedRunID).rawOpen = e.target.open;
  }, true);
}

function wireInfiniteField(inputId, overlayId, activateOnFocus) {
  const input = document.getElementById(inputId);
  const overlay = document.getElementById(overlayId);
  if (!input) return;
  const sync = () => {
    updateInfiniteIndicator(inputId);
    if (inputId === 'trace-count' || inputId === 'duration') {
      syncTraceCountDuration(inputId);
    }
  };
  input.addEventListener('input', sync);
  input.addEventListener('blur', sync);
  if (overlay) {
    overlay.addEventListener('click', () => focusInfiniteInput(inputId, activateOnFocus));
  }
}

function wireBarDragTracks(gridId, prefix) {
  const grid = document.getElementById(gridId);
  if (!grid) return;
  grid.querySelectorAll('.sev-bar-track').forEach((track) => {
    const input = track.parentElement && track.parentElement.querySelector('input[type="number"]');
    if (!input || !input.id) return;
    const id = input.id.replace(prefix === 'sev' ? 'sev-' : 'metric-', '');
    track.addEventListener('mousedown', (e) => startBarDrag(e, prefix, id));
    track.addEventListener('touchstart', (e) => startBarDrag(e, prefix, id));
    input.addEventListener('input', () => {
      if (prefix === 'sev') onSeverityInput(id);
      else onMetricTypeInput(id);
    });
  });
}

function wireStaticDashboardUI() {
  const partyEq = document.querySelector('.signal-eq');
  if (partyEq) partyEq.addEventListener('click', togglePartyMode);

  const selectAllBtn = document.querySelector('#signal-type .pill-all');
  if (selectAllBtn) selectAllBtn.addEventListener('click', selectAllSignals);
  document.querySelectorAll('#signal-type input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('click', (e) => onSignalPillClick(e, cb.value));
  });
  wireGeneratorDrawer();

  wireInfiniteField('trace-count', 'trace-count-inf', 1);
  wireInfiniteField('rate', 'rate-inf');
  wireInfiniteField('duration', 'duration-inf', 1);

  const scenarioSel = document.getElementById('scenario');
  if (scenarioSel) scenarioSel.addEventListener('change', () => handleScenarioChange(scenarioSel));

  wireBarDragTracks('severity-grid', 'sev');
  wireBarDragTracks('metric-type-grid', 'metric');

  const addLogBtn = document.getElementById('add-log-attr-btn');
  if (addLogBtn) addLogBtn.addEventListener('click', () => addLogAttr());
  const addMetricBtn = document.getElementById('add-metric-attr-btn');
  if (addMetricBtn) addMetricBtn.addEventListener('click', () => addMetricAttr('', ''));

  const runBtn = document.getElementById('run-btn');
  if (runBtn) runBtn.addEventListener('click', startRun);
  const importOpenBtn = document.getElementById('open-import-modal-btn');
  if (importOpenBtn) importOpenBtn.addEventListener('click', openImportModal);
  const scenarioOpenBtn = document.getElementById('open-scenario-modal-btn');
  if (scenarioOpenBtn) scenarioOpenBtn.addEventListener('click', openScenarioModal);

  const pauseAllBtn = document.getElementById('pause-all-btn');
  if (pauseAllBtn) pauseAllBtn.addEventListener('click', pauseAllRuns);
  const resumeAllBtn = document.getElementById('resume-all-btn');
  if (resumeAllBtn) resumeAllBtn.addEventListener('click', resumeAllRuns);
  const stopAllBtn = document.getElementById('stop-all-btn');
  if (stopAllBtn) stopAllBtn.addEventListener('click', stopAllRuns);

  const resetFilterBtn = document.querySelector('#run-filter-signals .pill-all');
  if (resetFilterBtn) resetFilterBtn.addEventListener('click', resetSignalFilter);
  document.querySelectorAll('#run-filter-signals input[type="checkbox"]').forEach((cb) => {
    cb.addEventListener('click', (e) => onFilterSignalPillClick(e, cb.value));
  });
  const filterSearch = document.getElementById('filter-search');
  if (filterSearch) filterSearch.addEventListener('input', renderRunList);

  const importOverlay = document.getElementById('import-modal-overlay');
  if (importOverlay) {
    importOverlay.addEventListener('click', (e) => {
      if (e.target === importOverlay) closeModal('import-modal-overlay');
    });
    importOverlay.querySelectorAll('.modal-close, .import-modal-cancel').forEach((btn) => {
      btn.addEventListener('click', () => closeModal('import-modal-overlay'));
    });
  }
  const importBtn = document.getElementById('import-btn');
  if (importBtn) importBtn.addEventListener('click', importTraces);

  const scenarioOverlay = document.getElementById('scenario-modal-overlay');
  if (scenarioOverlay) {
    scenarioOverlay.addEventListener('click', (e) => {
      if (e.target === scenarioOverlay) closeScenarioModal();
    });
    scenarioOverlay.querySelectorAll('.modal-close, .scenario-modal-cancel').forEach((btn) => {
      btn.addEventListener('click', () => closeScenarioModal());
    });
  }
  const scenarioUploadBtn = document.getElementById('scenario-upload-btn');
  if (scenarioUploadBtn) scenarioUploadBtn.addEventListener('click', uploadScenarios);

  const rtConnect = document.getElementById('remotetap-connect-btn');
  if (rtConnect) rtConnect.addEventListener('click', connectRemotetap);
  const rtDisconnect = document.getElementById('remotetap-disconnect-btn');
  if (rtDisconnect) rtDisconnect.addEventListener('click', disconnectRemotetap);

  const closeDetailBtn = document.getElementById('close-detail-btn');
  if (closeDetailBtn) closeDetailBtn.addEventListener('click', closeDetail);
  const detailSection = document.getElementById('detail-section');
  if (detailSection) {
    detailSection.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      // An open trace steps back to its list first; the next Escape closes the sheet.
      if (selectedRunID && runs[selectedRunID] && detailTab === 'traces' && traceView.runId === selectedRunID && traceView.openTraceId) backToTraceList();
      else closeDetail();
    });
  }

  wireDetailContentDelegation();
  watchDetailWidth();
}

// --- Remotetap (Live Collector Data) ---

let rtPollTimer = null;
let rtUsagePollTimer = null;
let rtRunID = null;
let rtBusy = false;
let rtGeneration = 0;

async function connectRemotetap() {
  rtBusy = true;
  ++rtGeneration;
  const endpoint = document.getElementById('remotetap-endpoint').value;
  const connectBtn = document.getElementById('remotetap-connect-btn');
  const statusEl = document.getElementById('remotetap-status');

  const servicesInput = document.getElementById('rt-filters-services');
  const spanKindsSelect = document.getElementById('rt-filters-spankinds');
  const minLogSeveritySelect = document.getElementById('rt-filters-minlogseverity');
  const samplingTypeSelect = document.getElementById('rt-filters-samplingtype');

  const filters = {
    services: servicesInput ? servicesInput.value.split(',').map(s => s.trim()).filter(s => s) : [],
    spanKinds: spanKindsSelect ? Array.from(spanKindsSelect.selectedOptions).map(o => o.value) : [],
    resourceAttrs: {},
    minLogSeverity: minLogSeveritySelect ? minLogSeveritySelect.value : '',
    samplingType: samplingTypeSelect ? samplingTypeSelect.value : 'none',
    samplingRate: numericInput('rt-filters-samplingrate', 0),
    maxSpans: numericInput('rt-filters-maxspans', 10000),
    maxBytes: numericInput('rt-filters-maxbytes', 10485760),
  };

  connectBtn.disabled = true;
  statusEl.textContent = 'Connecting...';
  statusEl.className = 'status-connecting';
  try {
    const res = await fetch('/api/remotetap/connect', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({endpoint, filters})
    });
    if (res.ok) {
      const data = await res.json();
      rtRunID = data.run_id;
      showRemotetapConnected();
      pollRemotetapStatus();
      pollRemotetapUsage();
      refreshRuns();
    } else {
      const err = await res.json().catch(() => ({}));
      statusEl.textContent = 'Connection failed: ' + (err.error || res.statusText);
      statusEl.className = 'status-error';
    }
  } catch (err) {
    statusEl.textContent = 'Connection error: ' + err.message;
    statusEl.className = 'status-error';
  }
  connectBtn.disabled = false;
  rtBusy = false;
}

async function disconnectRemotetap() {
  rtBusy = true;
  ++rtGeneration;
  const disconnectBtn = document.getElementById('remotetap-disconnect-btn');
  disconnectBtn.disabled = true;
  try {
    await api('/api/remotetap/disconnect', { method: 'POST' });
    showRemotetapDisconnected();
    refreshRuns();
  } catch (err) {
    const statusEl = document.getElementById('remotetap-status');
    statusEl.textContent = 'Disconnect failed: ' + err.message;
    statusEl.className = 'status-error';
  }
  disconnectBtn.disabled = false;
  rtBusy = false;
}

async function restoreRemotetapStatus() {
  if (rtBusy) return;
  const generation = rtGeneration;
  try {
    const status = await api('/api/remotetap/status');
    if (generation !== rtGeneration) return;
    if (!status.connected) {
      if (rtRunID) refreshRuns();
      showRemotetapDisconnected();
      pollRemotetapStatus();
      return;
    }
    const changed = rtRunID !== status.run_id;
    rtRunID = status.run_id;
    showRemotetapConnected();
    document.getElementById('rt-span-count').textContent = status.span_count || 0;
    document.getElementById('rt-log-count').textContent = status.log_count || 0;
    document.getElementById('rt-metric-count').textContent = status.metric_count || 0;
    if (changed) {
      refreshRuns();
      pollRemotetapUsage();
    }
    pollRemotetapStatus();
  } catch (err) {
    if (generation !== rtGeneration) return;
    const statusEl = document.getElementById('remotetap-status');
    statusEl.textContent = 'Status unavailable: ' + err.message;
    statusEl.className = 'status-error';
    pollRemotetapStatus();
  }
}

function pollRemotetapStatus() {
  if (!rtPollTimer) rtPollTimer = setInterval(restoreRemotetapStatus, 2000);
}

async function pollRemotetapUsage() {
  if (rtUsagePollTimer) clearInterval(rtUsagePollTimer);
  if (!rtRunID) return;
  rtUsagePollTimer = setInterval(async () => {
    try {
      const res = await fetch('/api/remotetap/usage/' + rtRunID);
      if (!res.ok) return;
      const data = await res.json();

      const usageEl = document.getElementById('remotetap-usage');
      usageEl.style.display = '';

      const spanStr = (data.spanCount || 0).toLocaleString();
      const maxSpanStr = (data.maxSpans || 10000).toLocaleString();
      document.getElementById('rt-usage-spans').textContent = spanStr + ' / ' + maxSpanStr;

      const bytes = data.currentBytes || 0;
      let bytesStr;
      if (bytes >= 1048576) {
        bytesStr = (bytes / 1048576).toFixed(1) + ' MB';
      } else if (bytes >= 1024) {
        bytesStr = (bytes / 1024).toFixed(0) + ' KB';
      } else {
        bytesStr = bytes + ' B';
      }
      const maxBytes = data.maxBytes || 10485760;
      let maxBytesStr;
      if (maxBytes >= 1048576) {
        maxBytesStr = (maxBytes / 1048576).toFixed(0) + ' MB';
      } else {
        maxBytesStr = maxBytes + ' B';
      }
      document.getElementById('rt-usage-bytes').textContent = bytesStr + ' / ' + maxBytesStr;

      document.getElementById('rt-usage-evicted').textContent = data.evictedCount || 0;

      const spanPct = data.maxSpans > 0 ? Math.min((data.spanCount || 0) / data.maxSpans, 1) : 0;
      const bytePct = data.maxBytes > 0 ? Math.min((data.currentBytes || 0) / data.maxBytes, 1) : 0;

      const spansBar = document.getElementById('rt-usage-spans-bar');
      spansBar.style.width = (spanPct * 100) + '%';
      spansBar.className = 'usage-progress-fill' + (spanPct > 0.8 ? ' danger' : spanPct > 0.6 ? ' warning' : '');

      const bytesBar = document.getElementById('rt-usage-bytes-bar');
      bytesBar.style.width = (bytePct * 100) + '%';
      bytesBar.className = 'usage-progress-fill' + (bytePct > 0.8 ? ' danger' : bytePct > 0.6 ? ' warning' : '');

      // Show warning when >80%
      const warningEl = document.getElementById('rt-usage-warning');
      if (spanPct > 0.8 || bytePct > 0.8) {
        warningEl.style.display = '';
      } else {
        warningEl.style.display = 'none';
      }
    } catch (err) {
      /* ignore polling errors */
    }
  }, 2000);
}

function showRemotetapConnected() {
  document.getElementById('remotetap-connect-btn').style.display = 'none';
  document.getElementById('remotetap-disconnect-btn').style.display = '';
  document.getElementById('remotetap-stats').style.display = '';
  document.getElementById('remotetap-usage').style.display = '';
  const statusEl = document.getElementById('remotetap-status');
  statusEl.textContent = 'Connected · Streaming';
  statusEl.className = 'status-connected';
  // A live capture is still being written: name the job it streams into so it is
  // not mistaken for a finished one. Called once rtRunID is known.
  const hint = document.getElementById('remotetap-hint');
  hint.textContent = 'Streaming into ' + rtRunID + '. Disconnect to finalize the capture.';
  hint.hidden = false;
}

function showRemotetapDisconnected() {
  if (rtUsagePollTimer) {
    clearInterval(rtUsagePollTimer);
    rtUsagePollTimer = null;
  }
  rtRunID = null;
  document.getElementById('remotetap-connect-btn').style.display = '';
  document.getElementById('remotetap-connect-btn').disabled = false;
  document.getElementById('remotetap-disconnect-btn').style.display = 'none';
  document.getElementById('remotetap-disconnect-btn').disabled = false;
  document.getElementById('remotetap-stats').style.display = 'none';
  document.getElementById('remotetap-usage').style.display = 'none';
  document.getElementById('remotetap-hint').hidden = true;
  const statusEl = document.getElementById('remotetap-status');
  statusEl.textContent = 'Disconnected';
  statusEl.className = 'status-disconnected';
}

wireStaticDashboardUI();
loadScenarios();
initChunkedBars();
document.addEventListener('mousemove', updateBarDrag);
document.addEventListener('mouseup', stopBarDrag);
document.addEventListener('touchmove', updateBarDrag, { passive: false });
document.addEventListener('touchend', stopBarDrag);
onSignalCheckboxChange();
updateSeverityBars();
updateMetricTypeBars();







startPolling();
scheduleIdleReconcile();
restoreRemotetapStatus();

updateAllPillState('signal-type');
updateAllPillState('run-filter-signals');

// Initialize infinite indicators on page load
['trace-count', 'rate', 'duration'].forEach(updateInfiniteIndicator);
syncTraceCountDuration();
updateRunSummary();
