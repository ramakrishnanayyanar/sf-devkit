// Minimal CometD (Bayeux) long-polling client for Salesforce Streaming: platform events (/event/X__e)
// and Change Data Capture (/data/AccountChangeEvent). Read-only: it only subscribes.
import { recordCall, endpointOf } from './sf.js';
import { resolveSalesforceUrl } from './security.js';

const CHANNEL_RE = /^\/(event|data)\/[A-Za-z0-9_]+$/;
export const validChannel = (c) => CHANNEL_RE.test(String(c || ''));

/** Channel for an object name from describeGlobal: X__e -> /event/X__e, AccountChangeEvent -> /data/AccountChangeEvent. */
export function channelFor(name) {
  if (/__e$/.test(name)) return `/event/${name}`;
  if (/ChangeEvent$/.test(name)) return `/data/${name}`;
  return '';
}

export class StreamClient {
  constructor(conn, { onEvent = () => {}, onStatus = () => {}, fetchImpl = null } = {}) {
    this.conn = conn; this.onEvent = onEvent; this.onStatus = onStatus;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.clientId = null; this.id = 0; this.running = false; this.subs = new Map(); // channel -> replayId
  }

  get url() { return resolveSalesforceUrl(`https://${this.conn.host}`, `/cometd/${this.conn.apiVersion}`); }

  async send(messages) {
    const t0 = performance.now();
    const res = await this.fetch(this.url, {
      method: 'POST',
      // credentials: CometD keeps the session on one server with a cookie, so cookies must travel.
      credentials: 'include',
      redirect: 'error',
      headers: { Authorization: `Bearer ${this.conn.sid}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(messages.map((m) => ({ ...m, id: String(++this.id) }))),
    });
    try { recordCall({ at: Date.now(), host: this.conn.host, method: 'POST', endpoint: endpointOf(new URL(this.url).pathname), status: res.status, ms: performance.now() - t0 }); } catch (e) { /* stats only */ }
    if (!res.ok) throw new Error(`Streaming API ${res.status} ${res.statusText}`);
    return res.json();
  }

  async handshake() {
    const [r] = await this.send([{ channel: '/meta/handshake', version: '1.0', supportedConnectionTypes: ['long-polling'], ext: { replay: true } }]);
    if (!r || !r.successful) throw new Error(`Handshake refused: ${r?.error || 'unknown reason'}`);
    this.clientId = r.clientId;
  }

  async subscribeAll() {
    for (const [channel, replay] of this.subs) {
      const [r] = await this.send([{ channel: '/meta/subscribe', clientId: this.clientId, subscription: channel, ext: { replay: { [channel]: replay } } }]);
      if (!r || !r.successful) throw new Error(`Could not subscribe to ${channel}: ${r?.error || 'unknown reason'}`);
    }
  }

  /** replay: -1 = only new events, -2 = all events still stored (up to 72 hours). */
  async start(channels, replay = -1) {
    channels = channels.filter(validChannel);
    if (!channels.length) throw new Error('Pick at least one event channel.');
    this.subs = new Map(channels.map((c) => [c, replay === -2 ? -2 : -1]));
    this.running = true;
    this.onStatus('Connecting…');
    await this.handshake();
    await this.subscribeAll();
    this.onStatus(`Listening on ${channels.length} channel(s)`);
    this.loop();
  }

  async loop() {
    let failures = 0;
    while (this.running) {
      try {
        const msgs = await this.send([{ channel: '/meta/connect', clientId: this.clientId, connectionType: 'long-polling' }]);
        failures = 0;
        for (const m of msgs || []) {
          if (m.channel === '/meta/connect') {
            if (!m.successful) {
              // Server lost our client (403::Unknown client) or asks for a new handshake.
              if ((m.advice && m.advice.reconnect === 'handshake') || /403/.test(m.error || '')) { this.onStatus('Reconnecting…'); await this.handshake(); await this.subscribeAll(); this.onStatus('Listening'); }
            }
          } else if (this.subs.has(m.channel) && m.data) {
            const replayId = m.data.event?.replayId;
            if (replayId != null) this.subs.set(m.channel, replayId); // resume from here after a reconnect
            this.onEvent({ channel: m.channel, at: Date.now(), replayId, payload: m.data.payload ?? m.data.sobject ?? m.data });
          }
        }
      } catch (e) {
        if (!this.running) return;
        failures++;
        this.onStatus(`Connection problem (${e.message}); retrying…`);
        if (failures > 5) { this.running = false; this.onStatus(`Stopped after repeated errors: ${e.message}`); return; }
        await new Promise((r) => setTimeout(r, 2000 * failures));
        try { await this.handshake(); await this.subscribeAll(); } catch (e2) { /* next round retries */ }
      }
    }
  }

  async stop() {
    this.running = false;
    if (this.clientId) { try { await this.send([{ channel: '/meta/disconnect', clientId: this.clientId }]); } catch (e) { /* already gone */ } }
    this.clientId = null;
    this.onStatus('Stopped');
  }
}
