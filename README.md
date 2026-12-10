# AU Geoblock Bypass

![CI](https://img.shields.io/github/actions/workflow/status/acts-seven/au-geoblock-bypass/ci.yml)
![Version](https://img.shields.io/badge/version-1.0.16-blue)
![License](https://img.shields.io/badge/license-MIT-green)

A Chrome extension (Manifest V3) that automatically bypasses IP-based geoblocking
for the sites you list. Some services (RedGIFs and Hypnotube are classic examples) detect your
IP and serve a degraded "lite" page — or block you outright — when you're in a
region like Australia. This extension routes **only** the domains you list through
a self-maintaining chain of free, non-AU proxies. Everything else you browse stays
100% direct.

![Status page — live proxy health, exit IPs and probe times](assets/screenshot.png)

## Contents

- [What it does by itself](#what-it-does-by-itself)
- [How it works](#how-it-works)
- [Downloads](#downloads)
- [Install](#install)
- [Configure](#configure)
- [Health checks & auto-sweep](#health-checks--auto-sweep)
- [Privacy](#privacy)
- [Troubleshooting](#troubleshooting)
- [Notes](#notes)
- [License](#license)

## What it does by itself

- **Proxies only what's blocked.** A PAC script sends just the domains in
  [`domains.json`](domains.json) through the chain; every other request goes direct.
- **Health-checks every proxy every minute.** Each proxy must return a non-AU
  exit IP and complete a timed page fetch of a blocked site — the bulk probe
  catches proxies that answer small requests but stall on real traffic.
- **Rotates automatically.** Working proxies float to the front of the chain,
  sorted by real page-fetch time; dead ones sink to the back, where the PAC
  fall-through still uses them if a front proxy dies mid-check. The PAC is
  re-applied the moment the order changes — no restarts, no console, no manual
  steps.
- **Refills itself.** If fewer than 2 proxies are ready, the extension downloads
  a fresh free-proxy list, verifies each candidate (non-AU exit, actually reaches
  the blocked site, bulk-timed), and merges the best 8 into the chain.
- **Status page.** Click the toolbar icon: per-proxy table (rank, exit IP, probe
  time, last check), ready count, and **Reapply PAC now** / **Run sweep now**.

## How it works

```mermaid
flowchart LR
    A["Minute alarm fires"] --> B["Test every proxy:<br/>non-AU exit IP + timed page fetch"]
    B --> C{"Chain order changed?"}
    C -- "yes" --> D["Re-apply PAC instantly"]
    C -- "no" --> E["Keep current PAC"]
    B --> F{"Ready < 2?"}
    F -- "yes" --> G["Sweep: download fresh proxy lists,<br/>verify up to 30 candidates,<br/>merge best 8 (30-min cooldown)"]
    G --> D
```

The PAC ends with `DIRECT`, so if the whole chain ever dies, traffic falls back
to your normal (direct) connection instead of failing — the auto-sweep refills
the chain within a minute or two.

## Downloads

| Source | What you get |
| --- | --- |
| [Releases](https://github.com/acts-seven/au-geoblock-bypass/releases) | Prebuilt, versioned zip — the recommended download |
| [`dist/au-geoblock-bypass-1.0.16.zip`](dist/au-geoblock-bypass-1.0.15.zip) | The same zip, checked into the repo |
| CI artifact (latest `main` build) | `gh run download --repo acts-seven/au-geoblock-bypass -n au-geoblock-bypass -d dist` |
| This repository | Install from source (options below) |

## Install

Works in Chrome and any Chromium browser, via *Load unpacked* (Developer mode).

**Option A — drag and drop (any OS):**

1. Get the folder: GitHub's **Download ZIP** (unzip it) or the prebuilt zip from
   [Releases](https://github.com/acts-seven/au-geoblock-bypass/releases).
2. Open `chrome://extensions`.
3. Toggle **Developer mode** (top right).
4. Click **Load unpacked** and select the unzipped folder.

**Option B — macOS helper:**

```sh
./install.sh
```

copies the extension to `~/Applications/Chrome Extensions/au-geoblock-bypass`, then
do steps 2–4 once.

That's it. It applies itself on every browser launch and keeps itself healthy after
that.

## Configure

| File | What it does |
| --- | --- |
| `domains.json` | Domains to route through the proxy (subdomains covered automatically). Add any geoblocked site here. Picked up within ~1 minute, no restart needed. |
| `proxies.json` | Optional **starter** list (`ip:port` or `socks5:ip:port`). Used as the seed on first launch only — afterwards the extension verifies, orders and rotates the chain itself. |

## Health checks & auto-sweep

Every minute the service worker, in turn:

1. Temporarily points **only** the test host (`api.ipify.org`) at one proxy,
   fetches it, and requires a non-AU IP back — then times a real fetch of the
   blocked site through the same proxy, so "ready" means it can actually serve
   pages, not just answer a one-line request.
2. Re-sorts the chain — fastest working proxy first, dead ones last.
3. Re-applies the PAC if the order changed.
4. Probes the visible IP through the live chain and stores it (shown on the status page).
5. If fewer than 2 proxies are working, runs a **sweep**: downloads the
   monosans free-proxy lists (HTTP + SOCKS5), tests up to 30 fresh candidates
   the same way, and merges up to 8 winners into the chain (max 12 total).
   30-minute cooldown between sweeps.

## Privacy

- Permissions: `proxy`, `storage`, `alarms`, plus host access to the two
  ipify probe endpoints only. No broad network permission, no cookies access,
  no analytics, no external accounts.
- Outbound requests the extension itself makes: `api.ipify.org` (IP checks),
  `raw.githubusercontent.com` (free-proxy lists, only when topping the chain up),
  and the blocked site's own host (once per candidate, during a sweep).
- All state (chain, per-proxy status, timestamps, last visible IP) lives in the
  extension's own `chrome.storage.local`. Nothing leaves your machine except the
  traffic you route through the proxies.

## Troubleshooting

- **Red lines on the status page** — click **Reapply PAC now**. If the ready
  count is below 2, click **Run sweep now** (takes ~1–10 min; the result is
  logged on the page).
- **Status page looks stale** — it renders once per load; click the toolbar icon
  again to reopen it.
- **A site suddenly shows its "lite" version** — every proxy in the chain is
  dead at that moment. A sweep starts automatically within a minute, or force one
  from the status page.
- **Added a domain** — nothing to do; it's live within a minute.

## Notes

- Free proxies are volatile (most die within a day). That's expected — the whole
  point is that the extension notices within a minute and tops the chain up
  itself, so there's always at least a couple of ready proxies.
- The health check treats Telstra's public ranges (`1.145.*.*`, `1.202.*.*`) as
  "you're in Australia", which is what these geoblocks key on.

## License

MIT — see [`LICENSE`](LICENSE).