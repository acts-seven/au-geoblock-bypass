(async () => {
  const el = (id) => document.getElementById(id);
  const lines = [];
  const log = (s) => { lines.push(s); el('pac').textContent = lines.join('\n'); document.title = 'AGB: ' + s.slice(-80); };
  const setLine = (id, text, ok) => { const d = el(id); d.textContent = text; d.className = ok ? 'ok' : 'bad'; };
  const isAU = (ip) => /^1\.(145|202)\./.test(ip || '');
  const ago = (iso) => {
    if (!iso) return 'never';
    const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
    if (isNaN(s)) return 'never';
    if (s < 90) return s + 's ago';
    if (s < 5400) return Math.round(s / 60) + ' min ago';
    return new Date(iso).toLocaleString();
  };

  let st = {};
  try {
    st = await chrome.storage.local.get(['liveChain', 'proxyStatus', 'lastHealthAt', 'lastSweepAt', 'sweepFound', 'lastIp', 'lastIpAU', 'lastIpAt', 'appliedAt']);
  } catch (e) { log('storage.get failed: ' + e); }

  // force re-apply (also proves the service worker is alive)
  log('auto-apply (re-applies current chain on every open)');
  let last = null;
  for (let i = 0; i < 5; i++) {
    try {
      last = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ apply: true }, (r) => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError.message);
          else resolve(r);
        });
      });
      log('apply#' + i + ' -> ' + JSON.stringify(last));
      if (last && last.ok) break;
    } catch (e) { log('apply#' + i + ' failed: ' + e); }
    await new Promise(r => setTimeout(r, 3000));
  }
  if (last && last.ok) {
    setLine('t2', 'Service worker: responding — chain applied ' + (st.appliedAt ? ago(st.appliedAt) : 'just now'), true);
  } else {
    setLine('t2', 'Service worker not running: ' + ((last && last.error) || 'no response'), false);
  }

  // effective proxy mode
  try {
    const s = await chrome.proxy.settings.get({});
    const mode = s.value && s.value.mode;
    const hasPac = s.value && (s.value.pacScript || s.value.pac_script);
    log('proxy mode: ' + mode + (hasPac ? ' (PAC set)' : ''));
    if (mode === 'pac_script' && hasPac) {
      setLine('proxy', 'PROXY: pac_script active — blocked sites proxied, everything else direct', true);
    } else {
      setLine('proxy', 'PROXY MODE: ' + mode + ' — should be pac_script. Click "Reapply PAC now".', false);
    }
  } catch (e) {
    log('proxy.get error: ' + e);
    setLine('proxy', 'PROXY: could not read mode (' + e + ')', false);
  }

  // live rotating chain + per-proxy status
  const chain = st.liveChain || [];
  const ps = st.proxyStatus || {};
  const ready = chain.filter(p => ps[p] && ps[p].ok).length;
  setLine('ready', ready + ' of ' + chain.length + ' proxies ready' + (ready >= 2 ? ' (target met)' : ' — auto-sweep will top it up within a minute'), ready >= 2);
  let rows = '';
  chain.forEach((p, i) => {
    const s = ps[p] || {};
    rows += '<tr class="' + (s.ok ? 'ok' : 'bad') + '"><td>' + (i + 1) + '</td><td>' + p +
      '</td><td>' + (s.ok ? 'OK' : 'down') + '</td><td>' + (s.ip || '—') +
      '</td><td>' + (s.bulkMs != null ? (s.bulkMs / 1000).toFixed(1) + 's' : (s.ms != null ? s.ms + ' ms' : '—')) + '</td><td>' + ago(s.at) + '</td></tr>';
  });
  el('pt').innerHTML = '<tr><th>rank</th><th>proxy (top = used first)</th><th>status</th><th>exit IP</th><th>probe</th><th>checked</th></tr>'
    + (rows || '<tr><td colspan="6">no chain yet</td></tr>');

  setLine('h1', 'Health checks: every 1 min, working proxies float to the top — last: ' + ago(st.lastHealthAt), true);
  setLine('h2', 'Auto-sweep (refills when ready < 2): last: ' + ago(st.lastSweepAt) + (st.sweepFound != null ? ' (found ' + st.sweepFound + ' new proxies)' : ''), true);
  log('storage: chain=' + chain.length + ' ready=' + ready + ' lastHealth=' + ago(st.lastHealthAt) + ' lastSweep=' + ago(st.lastSweepAt) + ' lastIp=' + (st.lastIp || '?'));

  // visible IP through the current chain. Primary source: the service
  // worker probes this through the live chain every minute (stored lastIp).
  // The direct fetch is a first-run fallback only — Chrome's address-space
  // check can block proxied cross-origin reads from this page (CORS console
  // error) while the SW's own probe is unaffected.
  if (st.lastIp) {
    setLine('t1', 'Visible IP through chain: ' + st.lastIp + ' — ' + (isAU(st.lastIp) ? 'AU = still blocked (sweep will top up)' : 'non-AU = working') + ' (checked ' + ago(st.lastIpAt) + ')', !isAU(st.lastIp));
    log('visible IP: ' + st.lastIp);
  } else {
    try {
      const r = await fetch('https://api.ipify.org', { cache: 'no-store' });
      const ip = (await r.text()).trim();
      setLine('t1', 'Visible IP through chain: ' + ip + ' — ' + (isAU(ip) ? 'AU = still blocked (sweep will top up)' : 'non-AU = working'), !isAU(ip));
      log('visible IP: ' + ip);
    } catch (e) {
      setLine('t1', 'Visible IP: no data yet (first run)', false);
      log('ipify fallback failed: ' + e);
    }
  }

  // buttons
  const btnR = el('reapply');
  btnR.addEventListener('click', async () => {
    btnR.textContent = 'Reapplying…'; btnR.disabled = true;
    try {
      const res = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage({ apply: true }, (r) => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError.message);
          else resolve(r);
        });
      });
      btnR.textContent = (res && res.ok) ? 'Reapplied' : 'Failed: ' + (res && res.error);
    } catch (e) { btnR.textContent = 'Failed: ' + e; }
    setTimeout(() => location.reload(), 1500);
  });
  const btnS = el('sweep');
  if (location.hash === '#sweep') {
    btnS.textContent = 'Sweeping (1–5 min)…'; btnS.disabled = true;
    chrome.runtime.sendMessage({ sweep: true }, (res) => {
      log('sweep -> ' + JSON.stringify(res || {}));
      setTimeout(() => { location.hash = ''; location.reload(); }, 1500);
    });
  }
  if (location.hash === '#reapply') btnR.click();
  btnS.addEventListener('click', () => {
    btnS.textContent = 'Sweeping (1–5 min)…'; btnS.disabled = true;
    chrome.runtime.sendMessage({ sweep: true }, (res) => {
      log('sweep -> ' + JSON.stringify(res || {}));
      setTimeout(() => location.reload(), 1500);
    });
  });

  log('DONE');
})();