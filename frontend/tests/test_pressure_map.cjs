const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');

function page(fetchImpl = async () => ({ ok: true, json: async () => ({}) })) {
  const nodes = {};
  for (const [, id] of fs.readFileSync(path.join(root, 'index.html'), 'utf8').matchAll(/id="([^"]+)"/g)) {
    const classes = new Set();
    nodes[id] = { style: {}, attributes: {}, listeners: {}, hidden: false,
      classList: { toggle(name, enabled) { enabled ? classes.add(name) : classes.delete(name); }, contains(name) { return classes.has(name); } },
      setAttribute(name, value) { this.attributes[name] = value; },
      addEventListener(name, callback) { this.listeners[name] = callback; }, focus() {} };
  }
  const storage = new Map();
  const context = vm.createContext({ document: { getElementById: id => nodes[id], querySelectorAll: () => [], querySelector: () => null, documentElement: {} },
    console, Date, AbortSignal, setTimeout() {}, setInterval() {}, Event: class {},
    fetch: fetchImpl,
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) } });
  const source = fs.readFileSync(path.join(root, 'duo.js'), 'utf8').replace('void tick();',
    'globalThis.testMap = { model: FSRPressureMap, renderPressure, render, showView, pollSemg };');
  vm.runInContext(source, context);
  return { ...context.testMap, nodes };
}

function device(values = Array.from({ length: 18 }, (_, index) => (index + 1) / 20), extra = {}) {
  const latest = { pc_epoch_ms: Date.now(), fsr_only: true, protocol_version: 6 };
  for (let index = 0; index < 18; index += 1) latest[`F${index}_V`] = values[index];
  return { active: true, source: 'usb', input_rate_hz: 100, latest,
    recording: false, path: '', recorded: 0, missing: 0, error: '', ...extra };
}

test('the map uses all eighteen pads in left/right grid order', () => {
  const { model } = page();
  const values = Array.from({ length: 18 }, (_, index) => (index + 1) / 20);
  const result = model.reading(device(values), Date.now());
  assert.deepEqual(Array.from(result.values), values);
  assert.deepEqual(Array.from(result.peaks), [17]);
  assert.equal(model.label(0), 'L1');
  assert.equal(model.label(8), 'L9');
  assert.equal(model.label(9), 'R1');
  assert.equal(model.label(17), 'R9');
});

test('zero voltage remains valid; missing and out-of-range voltages remain unavailable', () => {
  const { model } = page();
  const values = [0, null, -1, 3.4, .5, .6, .7, .8, .9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8];
  const result = model.reading(device(values), Date.now());
  assert.equal(result.valid, 15);
  assert.equal(result.values[0], 0);
  assert.equal(result.values[1], null);
  assert.equal(result.values[2], null);
  assert.equal(result.values[3], null);
  assert.ok(model.color(0, 3.3));
  assert.equal(model.color(null, 3.3), null);
});

test('stale and disconnected sensors cannot leave a live-looking heat map', () => {
  const { model, renderPressure, nodes } = page();
  const d = device();
  assert.equal(model.reading(d, d.latest.pc_epoch_ms + 1501).state, 'stale');
  renderPressure({ device: d }, d.latest.pc_epoch_ms + 1600);
  for (let channel = 0; channel < 18; channel += 1) {
    assert.equal(nodes[`voltage${channel}`].textContent, '—');
    assert.equal(nodes[`pressure${channel}`].style.backgroundColor, '');
  }
  assert.match(nodes.pressureStateLeft.textContent, /Data stale/);
  assert.match(nodes.pressureStateRight.textContent, /Data stale/);
  renderPressure({ device: { ...d, active: false } });
  assert.match(nodes.pressureStateLeft.textContent, /Disconnected/);
});

test('all eighteen pads share one fixed colour scale and report a per-side peak', () => {
  const { renderPressure, nodes } = page();
  const values = [.1, .5, .2, .3, .4, .5, .7, .8, .9, .2, .3, .4, .5, .6, .7, .8, .9, 1.2];
  renderPressure({ device: device(values) });
  assert.equal(nodes.voltage1.textContent, '0.500');
  assert.equal(nodes.voltage17.textContent, '1.200');
  assert.equal(nodes.pressure1.style.backgroundColor, nodes.pressure5.style.backgroundColor);
  assert.match(nodes.pressurePeakRight.textContent, /^R9 · 1.200 V$/);
  assert.match(nodes.pressurePeakLeft.textContent, /^L9 · 0.900 V$/);
  assert.match(nodes.pressureDetailRight.textContent, /9\/9/);
  assert.doesNotMatch(nodes.pressureNotice.textContent, /Legacy firmware/);
});

test('a legacy frame version is called out on the pressure page', () => {
  const { renderPressure, nodes } = page();
  const legacy = device();
  legacy.latest.protocol_version = 3;
  renderPressure({ device: legacy });
  assert.match(nodes.pressureNotice.textContent, /Legacy firmware/);
});

test('lowering the colour limit clips only the colour, never the actual voltage', () => {
  const { render, nodes, model } = page();
  const values = [2.5, .2, .3, .4, .5, .6, .7, .8, .9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.7, 1.8];
  render({ device: device(values), elapsed_ms: 0, path: 'data', recording: false });
  nodes.pressureRange.value = '0.5';
  nodes.pressureRange.listeners.change();
  assert.equal(nodes.voltage0.textContent, '2.500');
  assert.equal(nodes.pressure0.style.backgroundColor, model.color(.5, .5).background);
  assert.ok(nodes.pressure0.classList.contains('over-range'));
  assert.match(nodes.pressureNotice.textContent, /Above color maximum/);
});

test('service failure clears the map and demo mode is explicitly labelled', () => {
  const { renderPressure, nodes } = page();
  renderPressure({ device: device(undefined, { source: 'demo' }) });
  assert.match(nodes.pressureStateLeft.textContent, /Simulated data/);
  renderPressure(null);
  assert.equal(nodes.voltage0.textContent, '—');
  assert.equal(nodes.voltage17.textContent, '—');
  assert.match(nodes.pressureNotice.textContent, /Local service unavailable/);
});

test('view switching preserves access to the monitor and recording controls', () => {
  const { showView, nodes } = page();
  assert.equal(nodes.pressureView.hidden, false);
  assert.equal(nodes.monitorView.hidden, true);
  showView('monitor');
  assert.equal(nodes.pressureView.hidden, true);
  assert.equal(nodes.monitorView.hidden, false);
  assert.equal(nodes.monitorTab.attributes['aria-selected'], 'true');
  assert.equal(nodes.pressureTab.tabIndex, -1);
  assert.ok(nodes.record.listeners.click);
});

test('recorded data view is reachable and keeps the session controls usable', () => {
  const { showView, nodes } = page();
  showView('analysis');
  assert.equal(nodes.pressureView.hidden, true);
  assert.equal(nodes.monitorView.hidden, true);
  assert.equal(nodes.analysisView.hidden, false);
  assert.equal(nodes.analysisTab.attributes['aria-selected'], 'true');
  assert.equal(nodes.analysisTab.tabIndex, 0);
  assert.equal(nodes.analysisView.hidden, false);
  assert.ok(nodes.analysisChoose.listeners.click);
  assert.ok(nodes.analysisFile.listeners.change);
  assert.ok(nodes.analysisDrop.listeners.drop);
});

test('a connected board with no frames explains the serial diagnosis', () => {
  const { render, nodes } = page();
  render({ device: { active: true, source: 'usb', port: 'COM6', latest: null,
    received_bytes: 0, error: '', recorded: 0, missing: 0 }, elapsed_ms: 0,
  path: '', recording: false });
  assert.match(nodes.message.textContent, /no serial bytes/i);
  render({ device: { active: true, source: 'usb', port: 'COM6', latest: null,
    received_bytes: 91200, first_bytes_text: 'FSR18 V6 100Hz ready', error: '', recorded: 0,
    missing: 0 }, elapsed_ms: 0, path: '', recording: false });
  assert.match(nodes.message.textContent, /91200 bytes but no valid V6 frame/i);
});

test('the pressure page plots the sEMG channel from the live row ring', async () => {
  const now = Date.now();
  const payload = { generation: 1, active: true, cursor_dropped: false,
    latest: { index: 11, pc_elapsed_ms: 1000, pc_epoch_ms: now, F18_V: 1.234 },
    rows: [
      { index: 10, pc_elapsed_ms: 990, F18_V: 1.2 },
      { index: 11, pc_elapsed_ms: 1000, F18_V: 1.234 },
    ] };
  const requested = [];
  const { render, pollSemg, nodes } = page(async (url) => {
    requested.push(String(url));
    if (String(url).includes('public/loc/')) return { ok: true, json: async () => ({}) };
    if (String(url).includes('/api/recordings')) return { ok: true, json: async () => ({ recordings: [] }) };
    return { ok: true, json: async () => payload };
  });
  render({ device: { active: true, source: 'usb', generation: 1, input_rate_hz: 100,
    latest: { index: 10, pc_elapsed_ms: 990, pc_epoch_ms: now, F18_V: 1.2 } },
  elapsed_ms: 0, path: '', recording: false });
  await pollSemg();
  assert.equal(nodes.semgVoltage.textContent, '1.234 V');
  assert.match(nodes.semgState.textContent, /Live data/);
  assert.ok(requested.some(url => url.includes('device/status?after=10')));
});
