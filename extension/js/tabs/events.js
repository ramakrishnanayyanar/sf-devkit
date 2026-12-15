// Event Monitor: watch platform events and Change Data Capture events arrive in real time.
import { $, esc, spinner, errorBox, empty, toast, toCSV, download, stamp, copyText } from '../util.js';
import { StreamClient, channelFor, validChannel } from '../streaming.js';

export function mount(root, ctx) {
  const { conn } = ctx;
  const events = [];
  const MAX = 500;
  let client = null;
  root.innerHTML = `
    <div class="pane-head"><h2>📡 Event Monitor</h2><p class="sub">Watch platform events (…__e) and Change Data Capture events (…ChangeEvent) arrive in real time, to check that a flow, trigger or integration publishes what you expect. You can also publish a test platform event below.</p></div>
    <div class="form-grid">
      <label>Channels <select data-el="ch" multiple size="6" class="input"><option disabled>Loading…</option></select></label>
      <label>Or type a channel <input class="input" data-el="custom" placeholder="/event/Order_Placed__e or /data/AccountChangeEvent"></label>
      <label>Start from <select data-el="replay" class="input"><option value="-1">New events only</option><option value="-2">All stored events (last 72 hours)</option></select></label>
    </div>
    <div class="toolbar"><button class="btn primary" data-a="start">▶ Start listening</button><button class="btn" data-a="stop" disabled>■ Stop</button>
      <span data-el="status" class="muted"></span><span class="grow"></span>
      <button class="btn" data-a="clear">Clear</button><button class="btn" data-a="csv">⬇ CSV</button></div>
    <details class="card"><summary><b>📤 Publish a test platform event</b></summary>
      <div class="form-grid"><label>Event <select class="input" data-el="pev"></select></label></div>
      <textarea class="code" rows="5" data-el="pjson" spellcheck="false"></textarea>
      <div class="toolbar"><button class="btn" data-a="publish">📤 Publish</button><span class="muted" data-el="pst"></span></div></details>
    <div data-el="out">${empty('Pick one or more channels and click Start listening. Change Data Capture must be turned on for an object (Setup → Change Data Capture) before its channel sends events.')}</div>`;
  const el = (n) => $(`[data-el="${n}"]`, root);

  conn.describeGlobal().then((g) => {
    const evs = (g.sobjects || []).filter((o) => /__e$/.test(o.name) && o.createable).map((o) => o.name).sort();
    el('pev').innerHTML = evs.length ? evs.map((n) => `<option>${esc(n)}</option>`).join('') : '<option value="">No platform events in this org</option>';
    if (evs.length) fillTemplate();
    const chans = (g.sobjects || []).map((o) => channelFor(o.name)).filter(Boolean).sort();
    el('ch').innerHTML = chans.length ? chans.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join('') : '<option disabled>No platform events or change events found</option>';
  }).catch((e) => { el('ch').innerHTML = `<option disabled>${esc(e.message)}</option>`; });

  // A JSON body with every field the event can take, so the user only fills in values.
  async function fillTemplate() {
    const n = el('pev').value; if (!n) return;
    try {
      const d = await conn.describe(n);
      el('pjson').value = JSON.stringify(Object.fromEntries(d.fields.filter((f) => f.createable).map((f) => [f.name, f.type === 'boolean' ? false : /int|double|currency|percent/.test(f.type) ? 0 : ''])), null, 2);
    } catch (e) { el('pst').textContent = e.message; }
  }
  el('pev').addEventListener('change', fillTemplate);
  async function publish() {
    const n = el('pev').value; if (!n) return;
    let body;
    try { body = JSON.parse(el('pjson').value || '{}'); } catch (e) { el('pst').textContent = `Not valid JSON: ${e.message}`; return; }
    if (conn.isProduction && !confirm(`Production org: publish one ${n} event? Subscribers (flows, triggers, integrations) will act on it.`)) return;
    try {
      const r = await conn.rest(`/sobjects/${n}`, { method: 'POST', body: Object.fromEntries(Object.entries(body).filter(([, v]) => v !== '')) });
      el('pst').textContent = r && r.success === false ? (r.errors || []).map((x) => x.message).join('; ') : '✅ Published';
    } catch (e) { el('pst').textContent = e.message; }
  }

  function draw() {
    if (!events.length) { el('out').innerHTML = empty(client && client.running ? 'Listening… events appear here as they arrive.' : 'No events yet.'); return; }
    el('out').innerHTML = `<div class="table-wrap"><table class="grid"><thead><tr><th>Time</th><th>Channel</th><th>Replay Id</th><th>Payload</th></tr></thead><tbody>${events.slice().reverse().map((e, i) => `<tr>
      <td class="nowrap">${esc(new Date(e.at).toLocaleTimeString())}</td><td class="nowrap"><code>${esc(e.channel)}</code></td><td>${esc(e.replayId ?? '')}</td>
      <td><details><summary>${esc(JSON.stringify(e.payload).slice(0, 120))}</summary><pre class="msg">${esc(JSON.stringify(e.payload, null, 2))}</pre><button class="btn sm ghost" data-copy="${events.length - 1 - i}">📋 Copy</button></details></td></tr>`).join('')}</tbody></table></div>`;
  }

  async function start() {
    const picked = [...el('ch').selectedOptions].map((o) => o.value);
    const custom = el('custom').value.trim();
    if (custom && !validChannel(custom)) { toast('A channel looks like /event/Name__e or /data/AccountChangeEvent', 'bad'); return; }
    const channels = [...new Set([...picked, ...(custom ? [custom] : [])])];
    if (!channels.length) { toast('Pick at least one channel', 'info'); return; }
    if (client) await client.stop();
    client = new StreamClient(conn, {
      onEvent: (e) => { events.push(e); if (events.length > MAX) events.splice(0, events.length - MAX); draw(); },
      onStatus: (t) => { el('status').textContent = t; if (/^Stopped/.test(t)) { $('[data-a="start"]', root).disabled = false; $('[data-a="stop"]', root).disabled = true; } },
    });
    $('[data-a="start"]', root).disabled = true; $('[data-a="stop"]', root).disabled = false;
    try { await client.start(channels, Number(el('replay').value)); draw(); } catch (e) {
      el('out').innerHTML = errorBox(e); client.running = false;
      $('[data-a="start"]', root).disabled = false; $('[data-a="stop"]', root).disabled = true; el('status').textContent = '';
    }
  }

  root.addEventListener('click', (e) => {
    const cp = e.target.closest('[data-copy]');
    if (cp) { copyText(JSON.stringify(events[+cp.dataset.copy]?.payload, null, 2)); return; }
    const a = e.target.closest('[data-a]');
    if (!a) return;
    if (a.dataset.a === 'start') start();
    if (a.dataset.a === 'publish') publish();
    if (a.dataset.a === 'stop' && client) client.stop();
    if (a.dataset.a === 'clear') { events.length = 0; draw(); }
    if (a.dataset.a === 'csv') download(`events_${stamp()}.csv`, toCSV(['time', 'channel', 'replayId', 'payload'], events.map((x) => ({ time: new Date(x.at).toISOString(), channel: x.channel, replayId: x.replayId, payload: JSON.stringify(x.payload) }))));
  });
  // Stop listening when this screen is cleared (org switch) or another org is selected.
  const out = el('out');
  const watch = setInterval(() => {
    if (!root.contains(out) || ctx.conn !== conn) { clearInterval(watch); if (client && client.running) client.stop(); }
  }, 2000);
  return { unmount() { clearInterval(watch); if (client) client.stop(); } };
}
