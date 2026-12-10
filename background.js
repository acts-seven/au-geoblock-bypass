// AU Geoblock Bypass v8 — self-maintaining ROTATING proxy chain.
//
// Zero user action:
// 1. Keeps the PAC proxy active: blocked domains (redgifs + IP-lookup APIs)
//    -> non-AU proxy chain; everything else DIRECT.
// 2. Every minute (chrome.alarms): health-checks every proxy in the live chain.
//    Each test temporarily points ONLY the test host (api.ipify.org) at that
//    proxy, fetches it, and requires the exit IP to be non-AU. Working proxies
//    float to the FRONT of the chain (sorted by latency); dead ones sink to the
//    back (where the PAC fall-through still uses them if a front proxy dies
//    mid-minute). The PAC is re-applied automatically whenever the order changes.
// 3. If fewer than MIN_READY proxies are working: a built-in sweep downloads
//    fresh free-proxy lists (http + socks5) from the web, verifies each
//    candidate (non-AU exit AND reaches redgifs.com), merges the best 8 into
//    the chain and re-applies — the bypass heals itself, no restart.
// 4. Status page (toolbar icon) shows everything live: per-proxy status table,
//    next check, last sweep. status.html#sweep forces a sweep; #reapply forces
//    a re-apply.
//
// NOTE: this Chrome build's proxy API validates the camelCase `pacScript`
// property; snake_case `pac_script` sync-throws TypeError: Invalid invocation
// (verified empirically 2026-12-10).

const IS_AU = (ip) => /^1\.(145|202)\./.test(ip || '');
const TEST_HOSTS = ['api.ipify.org', 'ipify.org'];
const SWEEP_TEST_HOSTS = TEST_HOSTS.concat(['redgifs.com', 'www.redgifs.com']);
const MIN_READY = 2;
const MAX_CHAIN = 12;
const PROBE_MS = 6000;
const REDGIFS_MS = 9000;
const SWEEP_CANDIDATES = 30;
const SWEEP_WANT = 8;
const SWEEP_COOLDOWN_MS = 30 * 60 * 1000;
const ALARM = 'self-apply';

let busy = false;

// ---------- PAC building ----------

async function getDomains() {
  const res = await fetch(chrome.runtime.getURL('domains.json'));
  return (await res.json()).domains;
}

function chainStr(list) {
  return list.map(p => p.startsWith('socks5:') ? 'SOCKS5 ' + p.slice(7) : 'PROXY ' + p).join('; ') + '; DIRECT';
}

function makePac(domains, mainChain, testChain, testHosts) {
  const fn = 'function FindProxyForURL(url, host) {\n'
    + '  var h = host.toLowerCase();\n'
    + (testChain ? '  if (T.indexOf(h) !== -1) return TEST;\n' : '')
    + '  for (var i = 0; i < DOMAINS.length; i++) {\n'
    + '    var d = DOMAINS[i];\n'
    + '    if (h === d || h.substring(h.length - d.length - 1) === \'.\' + d) return CHAIN;\n'
    + '  }\n'
    + '  return \'DIRECT\';\n'
    + '}';
  let L = [
    'var CHAIN = ' + JSON.stringify(mainChain) + ';',
    'var DOMAINS = ' + JSON.stringify(domains) + ';'
  ];
  if (testChain) {
    L.push('var TEST = ' + JSON.stringify(testChain) + ';');
    L.push('var T = ' + JSON.stringify(testHosts) + ';');
  }
  L.push(fn);
  return L.join('\n');
}

async function applyPac(domains, mainChain, testChain, testHosts) {
  const pac = makePac(domains, mainChain, testChain, testHosts);
  await chrome.proxy.settings.clear({});
  await chrome.proxy.settings.set({ value: { mode: 'pac_script', pacScript: { data: pac } } });
  return pac;
}

async function applyChain(list) {
  const domains = await getDomains();
  const pac = await applyPac(domains, chainStr(list), null, null);
  await chrome.storage.local.set({
    liveChain: list, pac: pac,
    appliedAt: new Date().toISOString(), step: 'done', error: null
  });
}

// ---------- chain state ----------

async function getLiveChain() {
  const st = await chrome.storage.local.get(['liveChain']);
  if (st.liveChain && st.liveChain.length) return st.liveChain;
  try {
    const res = await fetch(chrome.runtime.getURL('proxies.json'));
    const j = await res.json();
    if (j.proxies && j.proxies.length) {
      await chrome.storage.local.set({ liveChain: j.proxies });
      return j.proxies;
    }
  } catch (e) {}
  return [];
}

function rankMs(p, status) { return status[p].bulkMs != null ? status[p].bulkMs : (status[p].ms || 0); }
function aliveSorted(chain, status) {
  return chain.filter(p => status[p] && status[p].ok)
    .sort((a, b) => rankMs(a, status) - rankMs(b, status));
}

function orderChain(chain, status) {
  return aliveSorted(chain, status)
    .concat(chain.filter(p => !(status[p] && status[p].ok)))
    .slice(0, MAX_CHAIN);
}

function fetchT(url, ms, opts) {
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), ms);
  return fetch(url, Object.assign({ cache: 'no-store', signal: ctl.signal }, opts || {}))
    .finally(() => clearTimeout(tm));
}

// Test one proxy: point ONLY the test hosts at it (blocked domains keep the
// current best chain, so the user is never cut off mid-test).
async function testProxy(p, domains, mainChain, testHosts) {
  const spec = (p.startsWith('socks5:') ? 'SOCKS5 ' : 'PROXY ') + p.slice(p.startsWith('socks5:') ? 7 : 0);
  try { await applyPac(domains, mainChain, spec + '; DIRECT', testHosts || TEST_HOSTS); } catch (e) { return { ok: false, ip: '', ms: 0, err: String(e) }; }
  const t0 = Date.now();
  const res = { ok: false, ip: '', ms: 0 };
  try {
    const r = await fetchT('https://' + TEST_HOSTS[0], PROBE_MS);
    const ip = (await r.text()).trim();
    res.ip = ip;
    res.ok = !!ip && !IS_AU(ip);
  } catch (e) {}
  res.ms = Date.now() - t0;
  if (res.ok && testHosts === SWEEP_TEST_HOSTS) {
    // redgifs is routed to the candidate too (it's in testHosts): the timed homepage
    // fetch is the bulk transfer that small ipify GETs miss — stalled proxies fail or rank last
    const bt = Date.now();
    try { await fetchT('https://www.redgifs.com/', REDGIFS_MS, { mode: 'no-cors' }); res.bulkMs = Date.now() - bt; }
    catch (e) { res.ok = false; }
  }
  return res;
}

async function probeChainIp() {
  try {
    const r = await fetchT('https://' + TEST_HOSTS[0], 15000);
    const ip = (await r.text()).trim();
    await chrome.storage.local.set({
      lastIp: ip, lastIpAt: new Date().toISOString(), lastIpAU: IS_AU(ip) ? 'yes' : 'no'
    });
  } catch (e) {}
}

// ---------- minute-by-minute health cycle ----------

const CYCLE_LIMIT_MS = 180000;

async function stage(s) {
  try { await chrome.storage.local.set({ healthStage: s, healthStageAt: new Date().toISOString() }); } catch (e) {}
}

async function healthCycle() {
  if (busy) return;
  busy = true;
  await stage('start ' + new Date().toISOString());
  const deadline = Date.now() + CYCLE_LIMIT_MS;
  try {
    const st = await chrome.storage.local.get(['liveChain', 'proxyStatus', 'lastSweepAt']);
    const chain = (st.liveChain && st.liveChain.length) ? st.liveChain : await getLiveChain();
    const status = Object.assign({}, st.proxyStatus);
    const domains = await getDomains();
    for (let i = 0; i < chain.length; i++) {
      const p = chain[i];
      if (Date.now() > deadline) { await stage('watchdog: stopping at ' + i); break; }
      await stage('test ' + i + '/' + chain.length);
      const main = chainStr(aliveSorted(chain, status).length ? aliveSorted(chain, status) : chain);
      const r = await testProxy(p, domains, main, SWEEP_TEST_HOSTS);
      status[p] = { ok: r.ok, ip: r.ip || '', ms: r.ms, bulkMs: r.bulkMs, at: new Date().toISOString() };
    }
    const ordered = orderChain(chain, status);
    if (JSON.stringify(ordered) !== JSON.stringify(st.liveChain || [])) {
      await applyChain(ordered);
    }
    await chrome.storage.local.set({ proxyStatus: status, lastHealthAt: new Date().toISOString() });
    await probeChainIp();
    await stage('done ' + new Date().toISOString());
    const aliveCount = ordered.filter(p => status[p] && status[p].ok).length;
    const lastSweep = st.lastSweepAt ? Date.parse(st.lastSweepAt) : 0;
    if (aliveCount < MIN_READY && Date.now() - lastSweep > SWEEP_COOLDOWN_MS) {
      await doSweep();
    }
  } catch (e) {
    await stage('error: ' + String(e));
  } finally { busy = false; }
}

// ---------- self-replenishing sweep (runs entirely in the browser) ----------

async function fetchLists() {
  const out = [];
  const re = /^(\d{1,3}(?:\.\d{1,3}){3}:\d+)$/;
  for (const name of ['http.txt', 'socks5.txt']) {
    const pre = name === 'socks5.txt' ? 'socks5:' : '';
    try {
      const r = await fetchT('https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/' + name, 15000);
      const txt = await r.text();
      for (const line of txt.split('\n')) {
        const m = line.trim().match(re);
        if (m) out.push(pre + m[1]);
      }
    } catch (e) {}
  }
  return out;
}

async function doSweep() {
  const found = [];
    const st = await chrome.storage.local.get(['liveChain', 'proxyStatus']);
    const status = Object.assign({}, st.proxyStatus);
    const chain = st.liveChain || [];
    const domains = await getDomains();
    const baseChain = chainStr(orderChain(chain, status));
    const known = new Set(chain.concat(Object.keys(status)));
    const lists = await fetchLists();
    const cands = lists.filter(p => !known.has(p)).slice(0, SWEEP_CANDIDATES);
    for (const p of cands) {
      const r = await testProxy(p, domains, baseChain, SWEEP_TEST_HOSTS);
      if (r.ok) {
        status[p] = { ok: true, ip: r.ip || '', ms: r.ms, bulkMs: r.bulkMs, at: new Date().toISOString() };
        found.push(p);
        if (found.length >= SWEEP_WANT) break;
      }
    }
    const merged = orderChain(chain.concat(found), status);
    await applyChain(merged);
    await chrome.storage.local.set({
      proxyStatus: status, lastSweepAt: new Date().toISOString(),
      sweepFound: found.length, lastHealthAt: new Date().toISOString()
    });
    await probeChainIp();
    return found;
}

// Guarded wrapper for manual (message-driven) sweeps.
// Returns null when a health cycle is in flight so the caller can retry.
async function sweep() {
  if (busy) return null;
  busy = true;
  try { return await doSweep(); } finally { busy = false; }
}

// ---------- events ----------

function ensureAlarm() {
  chrome.alarms.get(ALARM, (a) => {
    if (!a || a.periodInMinutes !== 1) {
      chrome.alarms.clear(ALARM, () => chrome.alarms.create(ALARM, { periodInMinutes: 1 }));
    }
  });
}

async function boot() {
  try {
    const st = await chrome.storage.local.get(['proxyStatus']);
    const c = await getLiveChain();
    await applyChain(orderChain(c, st.proxyStatus || {}));
  } catch (e) {
    try { await chrome.storage.local.set({ error: String(e) }); } catch (_) {}
  }
  ensureAlarm();
}

chrome.runtime.onInstalled.addListener(() => { boot(); });
chrome.runtime.onStartup.addListener(() => { boot(); });
// Return the promise so Chrome tracks the async work and keeps the SW alive
// for the whole cycle (a floating promise would let the idle timer kill it).
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === ALARM) return healthCycle();
  return Promise.resolve();
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return;
  if (msg.apply) {
    (async () => {
      try {
        const st = await chrome.storage.local.get(['proxyStatus']);
        const c = await getLiveChain();
        await applyChain(orderChain(c, st.proxyStatus || {}));
        sendResponse({ ok: true });
      } catch (e) { sendResponse({ ok: false, error: String(e) }); }
    })();
    return true;
  }
  if (msg.health || msg.sweep) {
    const run = msg.health
      ? healthCycle().then(() => ({ ok: true }))
      : (async () => {
          for (let i = 0; i < 8; i++) {
            const f = await sweep();
            if (f !== null) return { ok: true, found: (f || []).length };
            await new Promise((r) => setTimeout(r, 7500));
          }
          return { ok: true, found: 0, skipped: true };
        })();
    run.then((r) => sendResponse(r), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
});

boot();