import './env.js';
import express from 'express';
import webpush from 'web-push';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { LINES, STATIONS, PLACES, FESTIVALS } from './metro.js';
import { understand, readTimetable, llmName, localizeBullets, retrieveKnowledge, sanitizeHistory } from './llm.js';

const PORT = process.env.PORT || 3000;
const TT = process.env.TOMTOM_KEY || '';
const GMAPS = process.env.GOOGLE_MAPS_KEY || '';
const DB_PATH = process.env.DB_PATH || 'commutex.db';
if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(DB_PATH)), { recursive: true });

export const db = new DatabaseSync(DB_PATH);
try {
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
} catch {}

db.exec(`CREATE TABLE IF NOT EXISTS trips(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, origin TEXT, dest TEXT, deadline_min REAL);
CREATE TABLE IF NOT EXISTS advisories(id INTEGER PRIMARY KEY, line TEXT, delay_min REAL, note TEXT, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS geocache(q TEXT PRIMARY KEY, lat REAL, lng REAL, name TEXT);
CREATE TABLE IF NOT EXISTS alarms(id INTEGER PRIMARY KEY, title TEXT, at_ms INTEGER, fire_ms INTEGER, dest TEXT, note TEXT, fired INTEGER DEFAULT 0, dismissed INTEGER DEFAULT 0);`);
// NOTE: raw chat text (q column) is intentionally NOT stored – only origin/dest names from geocoding.

db.exec(`CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS subs(endpoint TEXT PRIMARY KEY, json TEXT);
CREATE TABLE IF NOT EXISTS price_reports(id INTEGER PRIMARY KEY, kind TEXT, ratio REAL, price REAL, at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS saved_places(id INTEGER PRIMARY KEY, dev TEXT, label TEXT, name TEXT, lat REAL, lng REAL);
CREATE TABLE IF NOT EXISTS recurring_alarms(id INTEGER PRIMARY KEY, dev TEXT, title TEXT, days TEXT, hour INTEGER, minute INTEGER, dest TEXT, lead_min REAL, active INTEGER DEFAULT 1);`);

for (const sql of [
  'ALTER TABLE alarms ADD COLUMN pushed INTEGER DEFAULT 0',
  'ALTER TABLE alarms ADD COLUMN dev TEXT',
  'ALTER TABLE subs ADD COLUMN dev TEXT',
  'ALTER TABLE alarms ADD COLUMN origin_lat REAL',
  'ALTER TABLE alarms ADD COLUMN origin_lng REAL',
  'ALTER TABLE alarms ADD COLUMN dest_lat REAL',
  'ALTER TABLE alarms ADD COLUMN dest_lng REAL',
  'ALTER TABLE alarms ADD COLUMN store_route INTEGER DEFAULT 0',
  'ALTER TABLE alarms ADD COLUMN recur_id INTEGER',
  'CREATE INDEX IF NOT EXISTS idx_alarms_dev ON alarms(dev, dismissed, fire_ms)',
  'CREATE INDEX IF NOT EXISTS idx_places_dev ON saved_places(dev, label)',
  'CREATE INDEX IF NOT EXISTS idx_price_kind ON price_reports(kind, id)'
]) {
  try { db.exec(sql); } catch {}
}

let vk = db.prepare("SELECT v FROM kv WHERE k='vapid'").get()?.v;
if (!vk) {
  vk = JSON.stringify(webpush.generateVAPIDKeys());
  db.prepare("INSERT INTO kv VALUES('vapid',?)").run(vk);
}
const VAPID = JSON.parse(vk);
webpush.setVapidDetails('mailto:commutex@example.com', VAPID.publicKey, VAPID.privateKey);
const WA = { DMRC: process.env.DMRC_WHATSAPP || '919650855800', NMRC: process.env.NMRC_WHATSAPP || '919599030188' };

const GREY = '#8D9BAF', PURPLE = '#B58CFF';
export const hav = (a, b) => {
  const r = x => x * Math.PI / 180, dA = r(b[0] - a[0]), dO = r(b[1] - a[1]);
  const h = Math.sin(dA / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dO / 2) ** 2;
  return 12742 * Math.asin(Math.min(1, Math.sqrt(h)));
};
export const istNow = () => {
  const p = new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }).match(/(\d+):(\d+)/);
  return (+p[1] % 24) * 60 + +p[2];
};
export const clock = m => new Date(Date.now() + m * 60000).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true });
export const peak = () => { const h = istNow() / 60; return (h >= 8 && h < 11) || (h >= 17 && h < 21); };
export const isLateNight = () => { const h = istNow() / 60; return h >= 22 || h < 6; };
export const fare = km => km <= 2 ? 11 : km <= 5 ? 21 : km <= 12 ? 32 : km <= 21 ? 43 : km <= 32 ? 54 : 64; // DMRC slabs

const isValidLL = ll => Array.isArray(ll) && ll.length === 2 && Number.isFinite(+ll[0]) && Number.isFinite(+ll[1]) && Math.abs(+ll[0]) <= 90 && Math.abs(+ll[1]) <= 180;

// ---------- metro graph (node = station|line, transfers cost 5 min; Blue/Aqua walkway costs 8 min) ----------
const adj = {}, byStation = {};
const link = (a, b, w, km, line, type) => (adj[a] ??= []).push({ to: b, w, km, line, type });
for (const [line, { stops }] of Object.entries(LINES)) {
  stops.forEach((s, i) => {
    if (!i) return;
    const p = stops[i - 1], km = hav(STATIONS[p], STATIONS[s]) * 1.15, w = km * 1.75 + 0.8;
    link(`${p}|${line}`, `${s}|${line}`, w, km, line, 'ride');
    link(`${s}|${line}`, `${p}|${line}`, w, km, line, 'ride');
  });
}
Object.keys(adj).forEach(k => (byStation[k.split('|')[0]] ??= []).push(k));

for (const ks of Object.values(byStation)) {
  for (const a of ks) for (const b of ks) if (a !== b) link(a, b, 5, 0, null, 'xfer');
}

// Manually link long foot-overbridge / skywalk interchanges
if (adj['Noida Sector 52|Blue'] && adj['Noida Sector 51|Aqua']) {
  link('Noida Sector 52|Blue', 'Noida Sector 51|Aqua', 8, 0.3, null, 'xfer');
  link('Noida Sector 51|Aqua', 'Noida Sector 52|Blue', 8, 0.3, null, 'xfer');
}
if (adj['Dhaula Kuan|Orange'] && adj['Durgabai Deshmukh South Campus|Pink']) {
  link('Dhaula Kuan|Orange', 'Durgabai Deshmukh South Campus|Pink', 10, 1.2, null, 'xfer');
  link('Durgabai Deshmukh South Campus|Pink', 'Dhaula Kuan|Orange', 10, 1.2, null, 'xfer');
}

export function metro(from, to, mode = 'fast') {
  if (!byStation[from] || !byStation[to]) return null;
  if (from === to) return null;
  const cost = e => mode === 'cheap' ? e.km + (e.type === 'xfer' ? 0.8 : 0) : e.w;
  const dist = {}, prev = {}, q = new Set();
  let end = null;
  byStation[from].forEach(k => { dist[k] = 0; q.add(k); });
  while (q.size) {
    let u = null;
    for (const k of q) if (u === null || dist[k] < dist[u]) u = k;
    q.delete(u);
    if (u.startsWith(to + '|')) { end = u; break; }
    for (const e of (adj[u] || [])) {
      const nd = dist[u] + cost(e);
      if (nd < (dist[e.to] ?? 1e9)) { dist[e.to] = nd; prev[e.to] = { u, e }; q.add(e.to); }
    }
  }
  if (!end) return null;
  const path = [];
  for (let k = end; prev[k]; k = prev[k].u) path.unshift(prev[k]);
  const legs = [];
  for (const { u, e } of path) {
    const a = u.split('|')[0], b = e.to.split('|')[0];
    if (e.type === 'xfer') {
      legs.push({ kind: 'xfer', at: a, to: b, mins: Math.round(e.w), km: e.km });
      continue;
    }
    const L = legs[legs.length - 1];
    if (L && L.kind === 'ride' && L.line === e.line) {
      L.to = b; L.mins += e.w; L.km += e.km; L.geom.push(STATIONS[b]);
    } else {
      legs.push({ kind: 'ride', line: e.line, from: a, to: b, mins: e.w, km: e.km, geom: [STATIONS[a], STATIONS[b]] });
    }
  }
  return { legs, mins: legs.reduce((a, l) => a + l.mins, 0), km: legs.reduce((a, l) => a + l.km, 0) };
}

// ---------- roads & live traffic (TomTom if key is set, otherwise time-of-day estimate) ----------
async function road(a, b) {
  const km = hav(a, b) * 1.3, free = km / 35 * 60;
  if (TT && process.env.NODE_ENV !== 'test') try {
    const j = await fetch(`https://api.tomtom.com/routing/1/calculateRoute/${a[0]},${a[1]}:${b[0]},${b[1]}/json?traffic=true&key=${TT}`, { signal: AbortSignal.timeout(6000) }).then(r => r.json());
    const r = j.routes?.[0], s = r?.summary, pts = r?.legs?.[0]?.points;
    if (s && pts?.length) {
      const step = Math.max(1, Math.ceil(pts.length / 150));
      return {
        km: s.lengthInMeters / 1000,
        mins: s.travelTimeInSeconds / 60,
        delay: s.trafficDelayInSeconds / 60,
        live: true,
        geom: pts.filter((_, i) => i % step === 0).map(p => [p.latitude, p.longitude])
      };
    }
  } catch {}
  const h = istNow() / 60, f = peak() ? (h < 12 ? 1.7 : 1.9) : (h >= 23 || h < 6) ? 1 : 1.15;
  let roadKm = km, roadFree = free, geom = [a, b];
  if (process.env.NODE_ENV !== 'test') {
    try {
      const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${a[1]},${a[0]};${b[1]},${b[0]}?overview=simplified&geometries=geojson`;
      const oj = await fetch(osrmUrl, { signal: AbortSignal.timeout(4000) }).then(r => r.json());
      const rt = oj?.routes?.[0];
      if (rt?.geometry?.coordinates?.length >= 2) {
        roadKm = rt.distance / 1000;
        roadFree = rt.duration / 60;
        const pts = rt.geometry.coordinates;
        const step = Math.max(1, Math.ceil(pts.length / 150));
        geom = pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map(p => [p[1], p[0]]);
      }
    } catch {}
  }
  return { km: roadKm, mins: roadFree * f, delay: roadFree * (f - 1), geom, live: false };
}

// ---------- price model: estimates, calibrated by "I paid" reports ----------
const RATES = { erick: [10, 8, 0.3], auto: [25, 11, 0.8], bike: [20, 7, 0.7], cab: [45, 13, 1.5] };
const NAMES = { erick: 'e-rickshaw', auto: 'auto', bike: 'bike taxi', cab: 'cab' };
const CAP = { bike: 1, auto: 3, erick: 4, cab: 4 };
const vehicles = (kind, pax) => Math.ceil(pax / CAP[kind]);
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5 };
const N = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|ek|do|teen|chaar|char|paanch)';
const num = w => /^\d+$/.test(w) ? +w : WORDS[w];
export const clampPax = n => { n = Math.round(+n); return Number.isFinite(n) && n >= 1 ? Math.min(n, 10) : null; };

// Reads "with a friend", "we are 3", "just me", "add 1 more person", "for 4 people", "mere saath dost hai"
export function paxFrom(t, currentPax = 1) {
  const s = String(t || '').toLowerCase();
  if (/\b(just me|only me|alone|solo|by myself|on my own|akela|akele|akeli|1 person|one person|only 1|just 1)\b/.test(s)) return 1;
  // Relative additions: "add 2 more people", "add a friend", "+1 person"
  let m = s.match(new RegExp('\\b(?:add|plus|\\+)\\s*' + N + '\\s*(?:more\\s+)?(?:people|persons?|friends?|pax|passengers?|log|others?)\\b'));
  if (m) return clampPax((currentPax || 1) + num(m[1]));
  if (/\b(?:add|plus)\s+(?:a|one|another)\s+(?:friend|person|more)\b/.test(s)) return clampPax((currentPax || 1) + 1);
  // Absolute group sizes
  m = s.match(new RegExp('\\b(?:we(?:\\s+are|\\u2019re|\'re)|hum|group of|party of|for|make it)\\s+' + N + '(?:\\s+(?:people|persons|passengers|pax|log|adults|of us))?\\b'));
  if (m && (/\b(?:we|hum|group|party|people|persons|passengers|pax|log|adults|of us)\b/.test(m[0]) || /^for\s+\d+\s*(?:people|persons|pax|log)?$/i.test(m[0]))) {
    return clampPax(num(m[1]));
  }
  m = s.match(new RegExp('\\b' + N + '\\s+(?:of us|people|persons|passengers|pax|log|adults)\\b'));
  if (m) return clampPax(num(m[1]));
  m = s.match(new RegExp('\\bwith\\s+' + N + '\\s+(?:friends?|kids|children|others|people|colleagues|cousins|more)\\b'));
  if (m) return clampPax(num(m[1]) + 1);
  if (/\b(?:with|saath)\s+(?:my\s+|a\s+|an\s+|one\s+|mere\s+|ek\s+)?(?:friend|wife|husband|mom|mum|mother|dad|father|brother|sister|colleague|girlfriend|boyfriend|partner|kid|child|son|daughter|baby|dost|bhai|behen|cousin|roommate|someone|somebody|another person)\b/.test(s)
    || /\b(?:another person|one more person|friend with me|someone with me|somebody with me|mere saath|saath me|saath mein)\b/.test(s)) return 2;
  return null;
}

let cx = null;
async function context() {
  if (cx && Date.now() - cx.t < 6e5) return cx.v;
  const v = { rain: false, temp: null, aqi: null, festival: null };
  if (process.env.NODE_ENV !== 'test') {
    const j = async u => (await fetch(u, { signal: AbortSignal.timeout(4000) })).json();
    const [wRes, aRes] = await Promise.allSettled([
      j('https://api.open-meteo.com/v1/forecast?latitude=28.6&longitude=77.2&current=temperature_2m,precipitation'),
      j('https://air-quality-api.open-meteo.com/v1/air-quality?latitude=28.6&longitude=77.2&current=us_aqi')
    ]);
    if (wRes.status === 'fulfilled' && wRes.value?.current) {
      v.temp = Math.round(wRes.value.current.temperature_2m);
      v.rain = wRes.value.current.precipitation > 0.2;
    }
    if (aRes.status === 'fulfilled' && aRes.value?.current) {
      v.aqi = aRes.value.current.us_aqi;
    }
  }
  v.festival = FESTIVALS.find(f => f.date === istDate().toISOString().slice(0, 10)) || null;
  cx = { t: Date.now(), v };
  return v;
}

const calib = kind => {
  const r = db.prepare('SELECT ratio FROM price_reports WHERE kind=? ORDER BY id DESC LIMIT 30').all(kind).map(x => x.ratio).sort((a, b) => a - b);
  return r.length >= 3 ? Math.min(1.8, Math.max(0.6, r[r.length >> 1])) : 1;
};

export function priceOf(kind, r, c, cal = calib(kind)) {
  const [b, k, m] = RATES[kind], free = Math.max(0, r.mins - r.delay), why = [], h = istNow() / 60, dow = istDate().getUTCDay();
  let mult = 1;
  if (peak()) { mult += 0.25; why.push('peak hours'); }
  if (h >= 22 || h < 5) { mult += 0.25 + (dow === 5 || dow === 6 ? 0.1 : 0); why.push('late night'); }
  if (c?.rain) { mult += 0.3; why.push('rain'); }
  if (c?.festival) { mult += c.festival.surge; why.push(c.festival.name); }
  if (r.delay >= 3) { mult += Math.min(0.3, r.delay / Math.max(1, r.mins)); why.push('traffic'); }
  const mid = Math.max(10, Math.round((b + k * r.km + m * free) * Math.min(2, mult) * cal / 5) * 5);
  return { mid, lo: Math.max(10, Math.round(mid * 0.88 / 5) * 5), hi: Math.round(mid * 1.15 / 5) * 5, why };
}

async function access(a, b, toName, pax = 1, cxv = null) {
  const [r, c] = await Promise.all([road(a, b), cxv ? Promise.resolve(cxv) : context()]);
  if (r.km < 1) return { kind: 'walk', title: `Walk to ${toName}`, mins: Math.max(1, Math.round(r.km * 13)), delay: 0, cost: 0, color: GREY, geom: [a, b] };
  const mode = r.km < 4 && pax <= CAP.auto ? 'auto' : 'cab', n = vehicles(mode, pax), p = priceOf(mode, r, c);
  const alts = ['erick', 'auto', 'bike', 'cab']
    .filter(k => k !== mode && !(k === 'erick' && r.km > 4) && !(k === 'bike' && pax > 1))
    .map(k => {
      const q = priceOf(k, r, c), v = vehicles(k, pax);
      return `${NAMES[k]}${v > 1 ? ' x' + v : ''} \u20B9${q.lo * v}\u2013${q.hi * v}`;
    }).join(' \u00B7 ');
  return {
    kind: 'cab', mode, vehicles: n, km: r.km, rawmins: r.mins,
    title: `${n > 1 ? n + ' ' + (mode === 'auto' ? 'autos' : 'cabs') : mode === 'auto' ? 'Auto' : 'Cab'} to ${toName}`,
    mins: Math.round(r.mins), delay: r.delay, cost: p.mid * n, lo: p.lo * n, hi: p.hi * n,
    why: p.why, alts, color: PURPLE, geom: r.geom, live: r.live
  };
}

export function uberLink(pickupLL, dropoffLL, dropoffName, pickupName = 'Pickup') {
  const cid = process.env.UBER_CLIENT_ID || process.env.UBER_API_KEY || '';
  const params = new URLSearchParams({ action: 'setPickup' });
  if (cid) params.set('client_id', cid);
  if (isValidLL(pickupLL)) {
    params.set('pickup[latitude]', String(pickupLL[0]));
    params.set('pickup[longitude]', String(pickupLL[1]));
    if (pickupName) {
      params.set('pickup[nickname]', pickupName);
      params.set('pickup[formatted_address]', pickupName);
    }
  } else {
    params.set('pickup', 'my_location');
  }
  if (isValidLL(dropoffLL)) {
    params.set('dropoff[latitude]', String(dropoffLL[0]));
    params.set('dropoff[longitude]', String(dropoffLL[1]));
  }
  if (dropoffName) {
    params.set('dropoff[nickname]', dropoffName);
    params.set('dropoff[formatted_address]', dropoffName);
  }
  return `https://m.uber.com/ul/?${params.toString()}`;
}

// ---------- planner ----------
export async function plan(A, B, dl, prefer, pax = 1) {
  const adv = {};
  for (const r of db.prepare('SELECT line, SUM(delay_min) d, MAX(note) note FROM advisories WHERE active=1 GROUP BY line').all()) {
    adv[r.line] = r;
  }
  const near = ll => Object.keys(STATIONS).map(n => [n, hav(ll, STATIONS[n])]).sort((x, y) => x[1] - y[1]).slice(0, 3);
  const nearA = near(A.ll), nearB = near(B.ll);
  const pick = {};
  for (const mode of ['cheap', 'fast']) {
    let best = null;
    for (const [s1, d1] of nearA) {
      for (const [s2, d2] of nearB) {
        if (s1 === s2) continue;
        const m = metro(s1, s2, mode);
        if (!m) continue;
        const score = mode === 'cheap' ? fare(m.km) + 11 * (d1 + d2) : m.mins + 3 * (d1 + d2);
        if (!best || score < best.score) best = { s1, s2, m, score };
      }
    }
    pick[mode] = best;
  }

  // Deduplicate cheap & fast metro picks before making road calls
  const metroPicks = [], seen = new Set();
  for (const [mode, label] of [['cheap', 'Metro, cheapest'], ['fast', 'Metro, fastest']]) {
    const p = pick[mode];
    if (!p) continue;
    const sig = p.s1 + '|' + p.s2 + '|' + p.m.legs.map(l => l.line || 'x').join(',');
    if (seen.has(sig)) {
      metroPicks[0].label = 'Metro, cheapest and fastest';
      continue;
    }
    seen.add(sig);
    metroPicks.push({ mode, label, p });
  }

  // Run context, direct road, and metro access legs in parallel for fast response times
  const cxv = await context();
  const [directRoad, ...metroAccessPairs] = await Promise.all([
    road(A.ll, B.ll),
    ...metroPicks.map(({ p }) => Promise.all([
      access(A.ll, STATIONS[p.s1], p.s1, pax, cxv),
      access(STATIONS[p.s2], B.ll, B.name, pax, cxv)
    ]))
  ]);

  const out = [];
  metroPicks.forEach(({ label, p }, idx) => {
    const [a, z] = metroAccessPairs[idx];
    let first = true;
    const mid = p.m.legs.map(l => {
      if (l.kind === 'xfer') {
        const isWalkway = l.to && l.to !== l.at;
        const isSkywalk = isWalkway && (l.at === 'Dhaula Kuan' || l.to === 'Dhaula Kuan');
        return {
          kind: 'xfer',
          walkway: isWalkway,
          walkKm: l.km || 0,
          title: isSkywalk
            ? `Skywalk transfer (travellators, ~1.2 km): ${l.at} to ${l.to}`
            : isWalkway
              ? `Walkway transfer (~300m): ${l.at} to ${l.to}`
              : `Change trains at ${l.at}`,
          mins: l.mins || 5,
          delay: 0,
          cost: 0,
          color: '#ECEAE3',
          geom: []
        };
      }
      const lineLabel = l.line === 'BlueBranch' ? 'Blue' : l.line === 'Orange' ? 'Airport Express' : l.line === 'Rapid' ? 'Rapid Metro' : l.line;
      const d = adv[l.line]?.d || adv[lineLabel]?.d || 0, c = first ? fare(p.m.km) * pax : 0;
      first = false;
      return {
        kind: 'metro',
        title: `${lineLabel} Line: ${l.from} to ${l.to}`,
        mins: Math.round(l.mins + d),
        delay: d,
        cost: c,
        color: LINES[l.line].color,
        geom: l.geom,
        note: adv[l.line]?.note || adv[lineLabel]?.note
      };
    });
    const legs = [a, { kind: 'wait', title: `Wait for train at ${p.s1}`, mins: peak() ? 3 : 6, delay: 0, cost: 0, color: GREY, geom: [] }, ...mid, z];
    const usesAqua = p.m.legs.some(l => l.line === 'Aqua');
    out.push({
      label, legs,
      board: { name: p.s1, ll: STATIONS[p.s1] },
      alight: { name: p.s2, ll: STATIONS[p.s2] },
      uber: uberLink(STATIONS[p.s2], B.ll, B.name, `${p.s2} Metro Station`),
      tickets: [{ network: 'DMRC', from: p.s1, to: p.s2, fare: fare(p.m.km), pax, wa: WA.DMRC }],
      nmrc: (usesAqua || (B.ll[0] > 28.45 && B.ll[1] > 77.3)) ? WA.NMRC : null
    });
  });

  for (const [mode, label, f] of [['cab', 'Uber, door to door', 1], ['bike', 'Bike taxi, door to door', 0.85]]) {
    if (mode === 'bike' && (directRoad.km > 30 || pax > 1)) continue;
    const rr = { ...directRoad, mins: directRoad.mins * f, delay: directRoad.delay * f };
    const n = vehicles(mode, pax), p = priceOf(mode, rr, cxv);
    out.push({
      label,
      legs: [{
        kind: 'cab', mode, km: directRoad.km, rawmins: rr.mins, vehicles: n,
        title: `${mode === 'bike' ? 'Bike taxi' : n > 1 ? n + ' Ubers' : 'Uber'} to ${B.name}`,
        mins: Math.round(rr.mins), delay: rr.delay, cost: p.mid * n, lo: p.lo * n, hi: p.hi * n,
        why: p.why, color: PURPLE, geom: directRoad.geom, live: directRoad.live
      }],
      board: { name: A.name, ll: A.ll },
      alight: { name: B.name, ll: B.ll },
      directUber: mode === 'cab',
      uber: uberLink(A.ll, B.ll, B.name, A.name)
    });
  }

  const night = isLateNight(), offPeak = !peak();
  for (const o of out) {
    o.mins = o.legs.reduce((s, l) => s + l.mins, 0);
    o.cost = o.legs.reduce((s, l) => s + l.cost, 0);
    o.lo = o.legs.reduce((s, l) => s + (l.lo ?? l.cost), 0);
    o.hi = o.legs.reduce((s, l) => s + (l.hi ?? l.cost), 0);
    o.perPerson = Math.round(o.cost / Math.max(1, pax));
    o.why = [...new Set(o.legs.flatMap(l => l.why || []))];
    o.from = A.name; o.to = B.name; o.originLL = A.ll; o.destLL = B.ll; o.pax = pax;
    o.delay = o.legs.reduce((s, l) => s + l.delay, 0);
    o.live = o.legs.some(l => l.live);
    o.arrive = clock(o.mins);
    o.late = dl != null ? Math.max(0, Math.round(o.mins - dl)) : 0;
    o.slack = dl != null && !o.late ? Math.round(dl - o.mins) : null;

    const hasMetro = o.legs.some(l => l.kind === 'metro');
    o.womensCoach = hasMetro;
    o.lateNight = night;
    o.lastMetroWarn = hasMetro && night;
    o.longWalkways = o.legs.filter(l => l.walkway).map(l => `${l.title} (${l.mins} min)`);
    if (hasMetro && o.tickets?.[0]) {
      const basePerPax = o.tickets[0].fare;
      const cardPerPax = Math.round(basePerPax * (offPeak ? 0.81 : 0.9)); // 10% Smart Card/NCMC + extra 10% off-peak
      o.smartCard = {
        perPax: cardPerPax,
        total: cardPerPax * pax,
        savedTotal: Math.max(0, (basePerPax - cardPerPax) * pax),
        offPeak
      };
    }
    // Safety score (lower is safer): penalizes bike taxis, long walks, walkways, and multi-interchanges (especially late at night)
    const walkMins = o.legs.filter(l => l.kind === 'walk').reduce((s, l) => s + l.mins, 0);
    const xferCount = o.legs.filter(l => l.kind === 'xfer').length;
    const isBike = o.legs.some(l => l.mode === 'bike');
    const isDirectCab = !hasMetro && !isBike;
    o.safeScore = (isBike ? 100 : 0) + walkMins * (night ? 5 : 2) + xferCount * (night ? 18 : 8) + o.longWalkways.length * 15 + (night && !isDirectCab ? 20 : 0) + o.mins * 0.25;
  }

  const ok = out.filter(o => !o.late);
  const pool = ok.length ? ok : out;
  const by = !ok.length ? 'mins' : prefer === 'fast' ? 'mins' : prefer === 'safe' ? 'safeScore' : 'cost';
  const best = out.indexOf([...pool].sort((x, y) => x[by] - y[by] || x.mins - y.mins)[0]);
  return { out, best, ontime: ok.length };
}

// ---------- chat parsing & geocoding ----------
function cleanPlace(s) {
  if (!s) return '';
  if (/^https?:\/\//i.test(s.trim())) return s.trim();
  return s
    .replace(/\b(?:fastest|faster|quickest|quicker|cheapest|cheaper|budget|affordable|sasta|jaldi|safest|safer|safe|route|option|way|please|pls|thanks|thank you|instead|actually|now)\b/ig, ' ')
    .replace(/\b(?:no deadline|remove deadline|clear deadline|anytime|whenever|no rush)\b/ig, ' ')
    .replace(/\b(?:by|before|at|reach by|arrive by)\s+\d{1,2}(?::\d{2})?\s*(?:am|pm)?\b/ig, ' ')
    .replace(/\b(?:in|within)\s+\d+\s*(?:min|mins|minutes|hr|hrs|hour|hours)\b/ig, ' ')
    .replace(/\b(?:with|saath)\s+(?:\d+|a|an|one|two|three|four|five|my|mere|ek)\s*(?:friends?|people|persons?|pax|colleagues?|cousins?|kids?|dost|bhai|log|more|others?)?\b/ig, ' ')
    .replace(/\b(?:for\s+\d+\s*(?:people|persons?|pax|log)?|just me|only me|solo|alone)\b/ig, ' ')
    .replace(/^[\s,.:;?!-]+|[\s,.:;?!-]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractPrefer(t) {
  const s = String(t || '').toLowerCase();
  if (/\b(safest|safer|safe route|safe option|safety|less walking|avoid dark|women safety)\b/.test(s)) return 'safe';
  if (/\b(fastest|faster|quickest|quicker|jaldi|fast route|fast option|asap|hurry)\b/.test(s)) return 'fast';
  if (/\b(cheapest|cheaper|lowest cost|lowest fare|budget|affordable|sasta|cheap route|cheap option|save money)\b/.test(s)) return 'cheap';
  return null;
}

export function extractDeadline(t) {
  const s = String(t || '');
  if (/\b(no deadline|remove deadline|clear deadline|cancel deadline|anytime|whenever|no rush|no time limit)\b/i.test(s)) {
    return { dl: null, dlText: null, clearDeadline: true };
  }
  const rel = s.match(/\b(?:in|within)\s+(\d+)\s*(min|mins|minutes|hr|hrs|hour|hours)\b/i);
  if (rel) {
    const mins = /hr|hour/i.test(rel[2]) ? +rel[1] * 60 : +rel[1];
    if (mins > 0 && mins <= 1440) return { dl: mins, dlText: clock(mins), clearDeadline: false };
  }
  const tm = s.match(/(?:by|before|reach by|arrive by|at)\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/i);
  if (tm) {
    let h = +tm[1], mi = +(tm[2] || 0), now = istNow();
    if (h <= 23 && mi <= 59) {
      const mer = tm[3]?.toLowerCase();
      if (mer === 'pm' && h < 12) h += 12;
      if (mer === 'am' && h === 12) h = 0;
      let target = h * 60 + mi;
      if (!mer && h < 12 && target <= now) target += 720;
      while (target <= now) target += 1440;
      const dlText = new Date(2000, 0, 1, Math.floor((target % 1440) / 60), mi)
        .toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
      return { dl: target - now, dlText, clearDeadline: false };
    }
  }
  return { dl: null, dlText: null, clearDeadline: false };
}

export function parse(t, ctx) {
  const raw = String(t || '').trim();
  if (!raw) return null;
  const prefer = extractPrefer(raw);
  const { dl, dlText, clearDeadline } = extractDeadline(raw);

  // Swap / return trip on active context
  if (ctx?.from && ctx?.to && /\b(swap|reverse|return trip|way back|go back|back to start|opposite direction|flip)\b/i.test(raw)) {
    return { from: ctx.to, to: ctx.from, dl, dlText, clearDeadline, prefer, swapped: true };
  }

  // Strip common conversational prefixes before matching route patterns
  const stripped = raw.replace(/^(?:(?:hi|hey|hello|ok|okay|actually|instead|please|pls|can you|could you|how do i|how to|i want to|i need to|take me|show me|plan(?: a trip| a route)?|get me|find(?: a)? route|directions?|go|travel|commute|switch|change|make it|update)\s+)+/i, '').trim();

  // Direct pasted Google Maps URL (single link -> route from my location to that pin)
  if (/^https?:\/\/(?:www\.)?(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)\S*$/i.test(raw)) {
    return { from: ctx?.from || 'my location', to: raw, dl, dlText, clearDeadline, prefer };
  }

  // Explicit "from X to Y" (allow URLs inside X or Y without cutting at dots)
  let m = raw.match(/\bfrom\s+(.+?)\s+to\s+(https?:\/\/\S+|.+?)(?:\s+(?:but|and\s+(?:reach|arrive|make)|by|before|reach|arrive|with|saath|for\s+\d|in\s+\d|within\s+\d)\b|(?!\/)[?!]|$)/i);
  if (m) {
    const f = cleanPlace(m[1]), to = cleanPlace(m[2]);
    if (f && to) return { from: f, to, dl, dlText, clearDeadline, prefer };
  }

  // Explicit "to Y from X"
  m = raw.match(/\bto\s+(.+?)\s+from\s+(.+?)(?:\s+(?:but|by|before|reach|arrive|with|saath|for\s+\d)\b|[.?!]|$)/i);
  if (m) {
    const to = cleanPlace(m[1]), f = cleanPlace(m[2]);
    if (f && to) return { from: f, to, dl, dlText, clearDeadline, prefer };
  }

  // Partial modification on active trip: origin-only change ("start from Saket", "change origin to Hauz Khas", "from Saket instead")
  if (ctx?.to) {
    const origMod = raw.match(/\b(?:change\s+(?:origin|start|starting\s+point|pickup)\s+to|start(?:ing)?\s+from|leav(?:e|ing)\s+from|origin\s+(?:is\s+|to\s+)?|from)\s+(.+?)(?:\s+(?:instead|now|but|by|before|with|saath)\b|[.?!]|$)/i);
    if (origMod && !/\bto\b/i.test(origMod[1])) {
      const f = cleanPlace(origMod[1]);
      if (f) return { from: f, to: ctx.to, dl, dlText, clearDeadline, prefer };
    }
    const destMod = raw.match(/\b(?:change\s+(?:destination|dest|drop)\s+to|destination\s+(?:is\s+|to\s+)?|(?:actually|instead)\s+(?:go\s+)?to|go\s+to|head(?:ing)?\s+to|make\s+(?:it|destination)\s+(?:to\s+)?)\s*(.+?)(?:\s+(?:instead|now|but|by|before|with|saath)\b|[.?!]|$)/i);
    if (destMod) {
      const to = cleanPlace(destMod[1]);
      if (to) return { from: ctx.from || 'my location', to, dl, dlText, clearDeadline, prefer };
    }
  }

  // "X to Y" without leading "from" (only if X is not a conversational question/verb phrase)
  m = stripped.match(/^(.+?)\s+to\s+(.+?)(?:\s+(?:but|by|before|reach|arrive|with|saath|for\s+\d)\b|[.?!]|$)/i);
  if (m && !/^(?:i|we|me|how|what|when|where|why|alarm|remind|set|add|make|change|switch|update)\b/i.test(m[1].trim())) {
    const f = cleanPlace(m[1]), to = cleanPlace(m[2]);
    if (f && to) return { from: f, to, dl, dlText, clearDeadline, prefer };
  }

  // Destination-only: "to Y"
  const only = raw.match(/\bto\s+(.+?)(?:\s+(?:but|by|before|reach|arrive|with|saath|for\s+\d)\b|[.?!]|$)/i);
  if (only) {
    const to = cleanPlace(only[1]);
    if (to && !/^(?:leave|reach|arrive|go|start|book|change|switch|set|make|get)$/i.test(to)) {
      // If user already has an active trip and says "to X instead" or "actually to X", keep ctx.from
      const keepFrom = (ctx?.from && /\b(instead|actually|change|switch|now|rather)\b/i.test(raw)) ? ctx.from : 'my location';
      return { from: keepFrom, to, dl, dlText, clearDeadline, prefer };
    }
  }

  // Modifier-only follow-up on active trip (deadline, clearDeadline, or prefer)
  if (ctx?.from && ctx?.to && (dl != null || clearDeadline || prefer != null)) {
    return { from: ctx.from, to: ctx.to, dl, dlText, clearDeadline, prefer };
  }

  return null;
}

const SORTED_PLACES = Object.entries(PLACES).sort((a, b) => b[0].length - a[0].length);
const normalizeQuery = s => String(s || '')
  .toLowerCase()
  .trim()
  .replace(/\bsec\.?\s*(\d+)/g, 'sector $1')
  .replace(/\bstn\.?\b/g, 'station')
  .replace(/\buniv\.?\b/g, 'university')
  .replace(/\bgurgaon\b/g, 'gurugram')
  .replace(/\s+/g, ' ');

export function parseGoogleMapsUrl(raw) {
  const s = String(raw || '').trim();
  if (!/^https?:\/\//i.test(s)) return null;
  let lat = null, lng = null, label = null;
  // Extract human-readable /place/<Name>/ if present
  const placeM = s.match(/\/maps\/place\/([^/@?]+)/i);
  if (placeM) {
    try { label = decodeURIComponent(placeM[1].replace(/\+/g, ' ')).trim(); } catch {}
  }
  // 1. Exact pin coords in Google Maps URLs: !3d<lat>!4d<lng> (more exact than viewport @lat,lng)
  const d34 = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/);
  if (d34) { lat = +d34[1]; lng = +d34[2]; }
  // 2. Query params: ?q=lat,lng | query=lat,lng | ll=lat,lng | destination=lat,lng
  if (lat == null) {
    const qp = s.match(/[?&](?:q|query|ll|destination|center)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/i);
    if (qp) { lat = +qp[1]; lng = +qp[2]; }
  }
  // 3. Viewport center: @lat,lng
  if (lat == null) {
    const at = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (at) { lat = +at[1]; lng = +at[2]; }
  }
  if (isValidLL([lat, lng])) {
    return { name: label || `${lat.toFixed(5)}, ${lng.toFixed(5)}`, ll: [lat, lng] };
  }
  // Fallback: ?q=<text address>
  try {
    const u = new URL(s);
    const qText = u.searchParams.get('q') || u.searchParams.get('query') || label;
    if (qText && qText.length >= 2) return { queryText: qText };
  } catch {}
  return null;
}

const isDetailedAddress = (raw, k) => {
  if (/,/.test(raw)) return true;
  if (/\b(house|flat|apt|apartment|tower|block|plot|floor|gate|shop|lane|gali|marg|road|rd|street|st|phase|pocket|enclave|vihar|colony|society|residency|heights|plaza|near|opp|opposite|behind|beside)\b/i.test(k)) return true;
  return k.split(/\s+/).length >= 5;
};

export async function reverseGeocode(lat, lng) {
  if (!isValidLL([lat, lng])) return null;
  const fallbackName = `${Number(lat).toFixed(5)}, ${Number(lng).toFixed(5)}`;
  if (process.env.NODE_ENV === 'test') return { name: fallbackName, ll: [+lat, +lng] };

  if (GMAPS) {
    try {
      const j = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?latlng=${lat},${lng}&key=${GMAPS}`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
      const addr = j?.results?.[0]?.formatted_address;
      if (addr) return { name: addr.split(',').slice(0, 3).join(',').trim(), ll: [+lat, +lng] };
    } catch {}
  }
  if (TT) {
    try {
      const j = await fetch(`https://api.tomtom.com/search/2/reverseGeocode/${lat},${lng}.json?key=${TT}`, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
      const addr = j?.addresses?.[0]?.address?.freeformAddress;
      if (addr) return { name: addr, ll: [+lat, +lng] };
    } catch {}
  }
  try {
    const j = await fetch(`https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat}&lon=${lng}`, { headers: { 'User-Agent': 'commutex-delhi-ncr' }, signal: AbortSignal.timeout(5000) }).then(r => r.json());
    if (j?.display_name) return { name: j.display_name.split(',').slice(0, 3).join(',').trim(), ll: [+lat, +lng] };
  } catch {}
  return { name: fallbackName, ll: [+lat, +lng] };
}

export async function geocode(q, me, dev = null) {
  if (!q) return null;
  const raw = String(q).trim();

  // 0a. Pasted Google Maps URL (full or maps.app.goo.gl short link)
  if (/^https?:\/\//i.test(raw)) {
    let targetUrl = raw;
    if (/^https?:\/\/(?:maps\.app\.goo\.gl|goo\.gl\/maps)\//i.test(raw) && process.env.NODE_ENV !== 'test') {
      try {
        const resp = await fetch(raw, { method: 'GET', redirect: 'follow', signal: AbortSignal.timeout(5000) });
        if (resp?.url) targetUrl = resp.url;
      } catch {}
    }
    const parsedUrl = parseGoogleMapsUrl(targetUrl);
    if (parsedUrl?.ll) return parsedUrl;
    if (parsedUrl?.queryText) return geocode(parsedUrl.queryText, me, dev);
  }

  const k = normalizeQuery(raw);
  if (!k) return null;

  if (/^(my location|here|current location|me|apna location|meri location|your location)$/.test(k)) {
    return isValidLL(me) ? { name: 'Your location', ll: [+me[0], +me[1]] } : null;
  }

  // 0b. Direct "lat, lng" coordinate pair
  const coordMatch = raw.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (coordMatch) {
    const lat = +coordMatch[1], lng = +coordMatch[2];
    if (isValidLL([lat, lng])) return { name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, ll: [lat, lng] };
  }

  // 1. Check user saved places
  if (dev) {
    const sp = db.prepare('SELECT name, lat, lng FROM saved_places WHERE dev=? AND (LOWER(label)=? OR LOWER(name)=? OR LOWER(name) LIKE ?) LIMIT 1').get(dev, k, k, `%${k}%`);
    if (sp) return { name: sp.name, ll: [sp.lat, sp.lng] };
  }

  // 2. Exact or normalized match in metro stations
  for (const [stn, coord] of Object.entries(STATIONS)) {
    const sl = stn.toLowerCase();
    if (k === sl || k === `${sl} metro` || k === `${sl} station` || k === `${sl} metro station`) {
      return { name: `${stn} Metro Station`, ll: coord };
    }
  }

  // 3. Predefined curated places — ONLY when query is not a specific street/building address (unless offline/test)
  const detailed = isDetailedAddress(raw, k);
  if (!detailed || process.env.NODE_ENV === 'test') {
    for (const [n, v] of SORTED_PLACES) {
      if (k === n || (!detailed && k.includes(n))) return v;
    }
  }

  // 4. Geocache lookup in SQLite
  const c = db.prepare('SELECT * FROM geocache WHERE q=?').get(k);
  if (c) return { name: c.name, ll: [c.lat, c.lng] };

  if (process.env.NODE_ENV === 'test') return null;

  // Normalize terms (e.g. skymarkone -> skymark one, sector101 -> sector 101)
  const cleanQ = raw
    .replace(/\bskymarkone\b/ig, 'skymark one')
    .replace(/\bsec\.?\s*(\d+)/ig, 'sector $1')
    .replace(/([a-zA-Z])(\d+)/g, '$1 $2')
    .replace(/(\d+)([a-zA-Z])/g, '$1 $2');

  // 4.5 Google Geocoding API (highest precision for exact Indian addresses, societies, gates & storefronts)
  if (GMAPS) {
    try {
      const gUrl = `https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(cleanQ)}&components=country:IN&bounds=28.2,76.8|29.0,77.7&key=${GMAPS}`;
      const gj = await fetch(gUrl, { signal: AbortSignal.timeout(5000) }).then(r => r.json());
      const top = gj?.results?.[0];
      if (top?.geometry?.location) {
        const res = {
          name: top.formatted_address.split(',').slice(0, 3).join(',').trim(),
          ll: [top.geometry.location.lat, top.geometry.location.lng]
        };
        db.prepare('INSERT OR REPLACE INTO geocache VALUES(?,?,?,?)').run(k, res.ll[0], res.ll[1], res.name);
        return res;
      }
    } catch (e) { console.warn('Google geocode:', e.message); }
  }

  // 5. TomTom fuzzy search
  if (TT) {
    try {
      const trySearch = async (term) => {
        const url = `https://api.tomtom.com/search/2/search/${encodeURIComponent(term)}.json?countrySet=IN&lat=28.6&lon=77.2&radius=90000&idxSet=POI,PAD,Str,XStr,Geo&limit=1&key=${TT}`;
        const j = await fetch(url, { signal: AbortSignal.timeout(6000) }).then(r => r.json());
        if (j?.results?.[0]) {
          const top = j.results[0];
          const placeTitle = top.poi?.name ? `${top.poi.name}, ${top.address?.freeformAddress || 'NCR'}` : (top.address?.freeformAddress || term);
          return { name: placeTitle, ll: [top.position.lat, top.position.lon] };
        }
        return null;
      };
      let res = await trySearch(cleanQ);
      if (!res && cleanQ.split(/\s+/).length >= 3) {
        res = await trySearch(cleanQ.split(/\s+/).slice(0, 2).join(' '));
      }
      if (res) {
        db.prepare('INSERT OR REPLACE INTO geocache VALUES(?,?,?,?)').run(k, res.ll[0], res.ll[1], res.name);
        return res;
      }
    } catch (e) { console.warn('TomTom geocode:', e.message); }
  }

  // 6. OpenStreetMap Nominatim with NCR bounds
  try {
    const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&viewbox=76.8,29.0,77.7,28.2&bounded=0&countrycodes=in&q=${encodeURIComponent(cleanQ)}`;
    const r = await fetch(nomUrl, { headers: { 'User-Agent': 'commutex-delhi-ncr' }, signal: AbortSignal.timeout(6000) }).then(r => r.json());
    if (r?.[0]) {
      const v = { name: r[0].display_name.split(',').slice(0, 3).join(',').trim(), ll: [+r[0].lat, +r[0].lon] };
      db.prepare('INSERT OR REPLACE INTO geocache VALUES(?,?,?,?)').run(k, v.ll[0], v.ll[1], v.name);
      return v;
    }
  } catch {}

  // 7. Sector fallback
  const secMatch = cleanQ.match(/\b(sector\s*\d+|sec\s*\d+)\b.*?(noida|gurugram|gurgaon|faridabad|ghaziabad|delhi)/i);
  if (secMatch) {
    const simplified = `${secMatch[1]} ${secMatch[2]}`;
    if (normalizeQuery(simplified) !== k) return await geocode(simplified, me, dev);
  }

  return null;
}

// ---------- alarms ----------
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const istDate = () => new Date(Date.now() + 19800000);
const istEpoch = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h, mi) - 19800000;
const stamp = () => `${DAYS[istDate().getUTCDay()]} ${istDate().toISOString().slice(0, 10)} ${clock(0)} IST`;
const when = ms => new Date(ms).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });

export function parseAlarm(t) {
  const tm = String(t || '').match(/(?:\b(?:at|by|before)\s+)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i)
    || String(t || '').match(/(?:\b(?:at|by|before)\s+)?\b(\d{1,2}):(\d{2})()\b/);
  if (!tm) return { error: 'What time should I set it for? For example: \u201Calarm for my 9am class tomorrow\u201D.' };
  let h = +tm[1], mi = +(tm[2] || 0);
  const mer = (tm[3] || '').toLowerCase();
  if (h > 23 || mi > 59) return { error: 'That time does not look valid. Try something like 9am or 14:30.' };
  if (mer === 'pm' && h < 12) h += 12;
  if (mer === 'am' && h === 12) h = 0;
  const n = istDate(), wd = DAYS.findIndex(w => new RegExp('\\b' + w + '\\b', 'i').test(t));
  let day = /\b(tomorrow|kal)\b/i.test(t) ? 1 : 0;
  if (wd >= 0) day = (wd - n.getUTCDay() + 7) % 7;
  let at = istEpoch(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate() + day, h, mi);
  if (at <= Date.now()) at += (wd >= 0 ? 7 : 1) * 86400000;
  let rest = t.replace(tm[0], ' ').replace(/\b(tomorrow|today|kal)\b/ig, ' ').replace(new RegExp('\\b(on\\s+)?(' + DAYS.join('|') + ')\\b', 'ig'), ' ');
  const lm = rest.match(/(\d+)\s*(?:min|mins|minutes)\s*before/i);
  rest = rest.replace(/(\d+)\s*(?:min|mins|minutes)\s*before/i, ' ');
  const dm = rest.match(/\b(?:at|in|to|near)\s+([^,.]+?)\s*$/i);
  let title = (dm ? rest.slice(0, dm.index) : rest)
    .replace(/\b(set|add|create|make)\b|\b(alarm|reminder)\b|\b(remind me|wake me)( up)?\b|\b(for|about|to)\b/ig, ' ')
    .replace(/\s+/g, ' ').trim().replace(/^((my|the|a|an)\s+)+/i, '');
  title = title ? title[0].toUpperCase() + title.slice(1) : 'Event';
  return { title, at, dest: dm ? dm[1].trim() : null, lead: lm ? +lm[1] : null };
}

export function smartBuffer(baseMins, atMs, cxv) {
  let extra = 0, reasons = [];
  const h = (new Date(atMs).getUTCHours() + 5.5) % 24;
  if ((h >= 8 && h < 11) || (h >= 17 && h < 21)) { extra += 10; reasons.push('peak traffic at event time'); }
  if (cxv?.rain) { extra += 10; reasons.push('rain'); }
  if (cxv?.festival) { extra += Math.round(cxv.festival.surge * 20); reasons.push(cxv.festival.name); }
  return { extra, reasons };
}

async function makeAlarm({ title, at, dest, destLL, originLL, storeRoute, lead, me, dev }, cache = {}) {
  let leadMin = lead ?? 15, note = lead != null ? `${lead} min before the event` : '';
  let dLat = null, dLng = null, oLat = null, oLng = null;
  if (lead == null && dest && cache[dest]) {
    ({ leadMin, note } = cache[dest]);
  } else if (lead == null && dest) {
    const B = destLL ? { name: dest, ll: destLL } : await geocode(dest, me, dev);
    const origin = originLL ? { name: 'You', ll: originLL } : (isValidLL(me) ? { name: 'You', ll: me } : null);
    if (B && origin) {
      const cxv = await context();
      const { out, best } = await plan(origin, B, null, 'fast'), r = out[best];
      const { extra, reasons } = smartBuffer(r.mins, at, cxv);
      leadMin = r.mins + 10 + extra;
      const whyExtra = reasons.length ? `; +${extra} min for ${reasons.join(', ')}` : '';
      note = `Leave-by: ${r.mins} min via ${r.label.toLowerCase()} + 10 min buffer${whyExtra}`;
      if (B.ll) { dLat = B.ll[0]; dLng = B.ll[1]; }
      if (origin.ll) { oLat = origin.ll[0]; oLng = origin.ll[1]; }
    } else {
      note = B ? 'Allow location access to include travel time' : `Couldn\u2019t find \u201C${dest}\u201D on the map`;
    }
  }
  if (isValidLL(destLL)) { dLat = destLL[0]; dLng = destLL[1]; }
  if (isValidLL(originLL)) { oLat = originLL[0]; oLng = originLL[1]; }
  if (lead == null && dest) cache[dest] = { leadMin, note };
  const fire = at - Math.round(leadMin) * 60000;
  const sr = storeRoute ? 1 : 0;
  const id = Number(db.prepare('INSERT INTO alarms(title,at_ms,fire_ms,dest,note,dev,origin_lat,origin_lng,dest_lat,dest_lng,store_route) VALUES(?,?,?,?,?,?,?,?,?,?,?)')
    .run(title, at, fire, dest || null, note, dev || 'anon', oLat, oLng, dLat, dLng, sr).lastInsertRowid);
  return { id, title, at_ms: at, fire_ms: fire, dest: dest || null, note };
}

async function recheckAlarm(a) {
  if (!a.dest_lat || !a.origin_lat) return;
  const origin = { name: 'You', ll: [a.origin_lat, a.origin_lng] };
  const dest = { name: a.dest, ll: [a.dest_lat, a.dest_lng] };
  try {
    const cxv = await context();
    const { out, best } = await plan(origin, dest, null, 'fast');
    const r = out[best];
    const { extra, reasons } = smartBuffer(r.mins, a.at_ms, cxv);
    const newLead = r.mins + 10 + extra;
    const newFire = a.at_ms - newLead * 60000;
    if (newFire >= a.fire_ms) return;
    const whyExtra = reasons.length ? `; +${extra} min for ${reasons.join(', ')}` : '';
    const note = `Moved earlier: ${r.mins} min via ${r.label.toLowerCase()} + 10 min buffer${whyExtra} (live traffic)`;
    db.prepare('UPDATE alarms SET fire_ms=?, note=?, pushed=0 WHERE id=?').run(newFire, note, a.id);
    console.log(`Alarm ${a.id} moved earlier by ${Math.round((a.fire_ms - newFire) / 60000)} min`);
  } catch (e) { console.warn('recheckAlarm:', e.message); }
}

function spawnRecurringForToday(r) {
  const now = istDate(), todayDow = now.getUTCDay();
  const days = JSON.parse(r.days || '[]');
  if (!days.includes(todayDow)) return;
  const at = istEpoch(now.getUTCFullYear(), now.getUTCMonth() + 1, now.getUTCDate(), r.hour, r.minute);
  if (at <= Date.now()) return;
  const exists = db.prepare('SELECT id FROM alarms WHERE recur_id=? AND at_ms=?').get(r.id, at);
  if (!exists) {
    const fire = at - Math.round(r.lead_min || 15) * 60000;
    db.prepare('INSERT INTO alarms(title,at_ms,fire_ms,dest,note,dev,recur_id) VALUES(?,?,?,?,?,?,?)')
      .run(r.title, at, fire, r.dest || null, `Recurring alarm (${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][todayDow]})`, r.dev, r.id);
  }
}

// ---------- API ----------
export const app = express();
app.set('trust proxy', 1);
app.use('/api/timetable', express.json({ limit: '12mb' }));
app.use(express.json({ limit: '100kb' }));

// Prevent stale HTML/API caching while allowing static SVG/manifest assets to load cleanly
app.use((req, res, next) => {
  if (req.path === '/' || req.path.endsWith('.html') || req.path.startsWith('/api/') || req.path === '/sw.js') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
  next();
});
app.use(express.static('public', { etag: false, maxAge: 0 }));

const ah = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const dev = req => String(req.get('x-device') || 'anon').slice(0, 64);
const hits = new Map();
const limit = (max, ms = 60000) => (req, res, next) => {
  if (process.env.NODE_ENV === 'test') return next();
  const k = req.ip + req.path, now = Date.now();
  let h = hits.get(k);
  if (!h || now > h.reset) hits.set(k, h = { n: 0, reset: now + ms });
  if (++h.n > max) return res.status(429).json({ reply: ['Too many requests. Please wait a minute and try again.'], error: 'Too many requests. Please wait a minute.' });
  next();
};
setInterval(() => { const now = Date.now(); for (const [k, h] of hits) if (now > h.reset) hits.delete(k); }, 60000).unref();

const admin = (req, res, next) => {
  const t = process.env.ADMIN_TOKEN;
  if (t) return req.get('x-admin-token') === t ? next() : res.status(401).json({ error: 'x-admin-token required' });
  if (process.env.NODE_ENV === 'production') return res.status(403).json({ error: 'Set ADMIN_TOKEN to enable this endpoint' });
  next();
};

app.get('/healthz', (_, res) => res.send('ok'));
app.get('/api/health', (_, res) => res.json({ ai: llmName, traffic: TT ? 'live' : 'estimated', geocoder: GMAPS ? 'Google' : TT ? 'TomTom' : 'OSM', uber: Boolean(process.env.UBER_CLIENT_ID || process.env.UBER_API_KEY) }));
app.get('/api/reverse', limit(60), ah(async (req, res) => {
  const lat = Number(req.query.lat), lng = Number(req.query.lng);
  if (!isValidLL([lat, lng])) return res.status(400).json({ error: 'valid lat and lng required' });
  const r = await reverseGeocode(lat, lng);
  res.json(r || { name: `${lat.toFixed(5)}, ${lng.toFixed(5)}`, ll: [lat, lng] });
}));

app.post('/api/chat', limit(30), ah(async (req, res) => {
  const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  const lang = typeof req.body?.lang === 'string' ? req.body.lang : 'en-IN';
  const me = isValidLL(req.body?.me) ? [+req.body.me[0], +req.body.me[1]] : null;
  const fromLL = isValidLL(req.body?.fromLL) ? [+req.body.fromLL[0], +req.body.fromLL[1]] : null;
  const toLL = isValidLL(req.body?.toLL) ? [+req.body.toLL[0], +req.body.toLL[1]] : null;
  const ctx = (req.body?.ctx && typeof req.body.ctx === 'object') ? req.body.ctx : null;
  const history = sanitizeHistory(req.body?.history);
  const storeRoute = !!req.body?.storeRoute;
  const dId = dev(req);

  if (!rawText) {
    return res.json({ reply: await localizeBullets(['Type a route like “from Hauz Khas to Noida Sector 18” or ask a question.'], lang), ctx });
  }
  const text = rawText.slice(0, 1000);

  const cxv = await context();
  const live = `${cxv.rain ? 'raining' : 'dry'}, ${cxv.temp ?? '?'}C, AQI ${cxv.aqi ?? '?'}, ${cxv.festival ? cxv.festival.name + ' today' : 'no festival today'}, ${peak() ? 'peak traffic hours' : 'off-peak'}`;
  const L = await understand(text, ctx, stamp(), live, lang, history);

  // Group size: explicit phrase wins; otherwise trust AI when it explicitly reports a number (>= 1); otherwise keep ctx.pax
  const paxMsg = paxFrom(text, ctx?.pax ?? 1) ?? (L?.passengers != null ? clampPax(L.passengers) : null);
  const pax = paxMsg ?? ctx?.pax ?? 1;
  const keep = { ...(ctx || {}), pax };

  // Detect explicit modification signals on an active trip
  const parsedLocal = parse(text, ctx);
  const paxChanged = paxMsg != null && paxMsg !== (ctx?.pax ?? 1) && !!ctx?.to && L?.intent !== 'alarm';
  const prefChanged = (parsedLocal?.prefer != null || L?.prefer != null) && !!ctx?.to && L?.intent !== 'alarm';
  const dlChanged = (parsedLocal?.dl != null || parsedLocal?.clearDeadline || L?.deadline != null || L?.clear_deadline) && !!ctx?.to && L?.intent !== 'alarm';
  const swapRequested = (!!parsedLocal?.swapped || !!L?.swap) && !!ctx?.from && !!ctx?.to && L?.intent !== 'alarm';
  const modified = paxChanged || prefChanged || dlChanged || swapRequested;

  // 1. Alarm intent
  const wantsAlarm = L?.intent === 'alarm' || (L?.intent !== 'route' && L?.intent !== 'chat' && !modified && /\b(alarm|remind|reminder|wake me)\b/i.test(text));
  if (wantsAlarm) {
    let a = null, m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(L?.event_time || '');
    if (m) a = { title: L.title || 'Event', at: istEpoch(+m[1], +m[2], +m[3], +m[4], +m[5]), dest: L.dest || null, lead: L.lead_min ?? null };
    a ??= parseAlarm(text);
    if (a.error) return res.json({ reply: await localizeBullets([a.error], lang), ctx: keep });
    let destLL = null, originLL = me || null;
    if (a.dest) { const B = await geocode(a.dest, me, dId); if (B?.ll) destLL = B.ll; }
    const r = await makeAlarm({ ...a, destLL, originLL, storeRoute, me, dev: dId });
    const consentNote = storeRoute
      ? ' Route location is stored to re-check traffic before it rings.'
      : ' Route location was NOT stored (you can enable this in settings for smarter wake-up times).';
    const alarmMsgs = [
      `Alarm set for “${r.title}” on ${when(r.at_ms)}.`,
      `It will ring at ${when(r.fire_ms)}${r.note ? ` (${r.note})` : ''}.${consentNote} Open the Alarms panel once and allow notifications so it can also ring when this tab is closed.`
    ];
    return res.json({ reply: await localizeBullets(alarmMsgs, lang), alarm: r, ctx: keep });
  }

  // 2. Pure conversational chat (only when NOT modifying the active trip)
  if (L?.intent === 'chat' && L.reply && !modified) return res.json({ reply: [L.reply], ctx: keep });
  if (L?.reply && L.intent !== 'route' && L.intent !== 'alarm' && !modified) return res.json({ reply: [L.reply], ctx: keep });

  // 3. Route planning / route modification
  let p = null;
  if ((L?.intent === 'route' || (modified && L)) && (L?.to || ctx?.to)) {
    const hm = /^(\d{1,2}):(\d{2})$/.exec(L?.deadline || ''), now = istNow();
    let dl = null, dlText = null;
    if (hm) {
      let t = +hm[1] * 60 + +hm[2];
      while (t <= now) t += 1440;
      dl = t - now;
      dlText = new Date(2000, 0, 1, +hm[1], +hm[2]).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
    }
    const aiPref = L?.prefer ? (/safe/i.test(L.prefer) ? 'safe' : /fast/i.test(L.prefer) ? 'fast' : /cheap/i.test(L.prefer) ? 'cheap' : null) : null;
    const isSwap = !!L?.swap && ctx?.from && ctx?.to;
    p = {
      from: isSwap ? ctx.to : (L?.from || ctx?.from || 'my location'),
      to: isSwap ? ctx.from : (L?.to || ctx?.to),
      dl: dl ?? parsedLocal?.dl ?? null,
      dlText: dlText ?? parsedLocal?.dlText ?? null,
      clearDeadline: !!L?.clear_deadline || !!parsedLocal?.clearDeadline,
      prefer: aiPref ?? parsedLocal?.prefer ?? null
    };
  }
  p ??= parsedLocal;
  if (!p && paxChanged) {
    p = { from: ctx.from, to: ctx.to, dl: null, dlText: null, clearDeadline: false, prefer: null };
  }
  if (!p && paxMsg != null) {
    return res.json({ reply: await localizeBullets([`Got it, planning for ${pax} ${pax === 1 ? 'person' : 'people'}. Where are you headed?`], lang), ctx: keep });
  }
  if (!p) {
    // Graceful built-in conversational replies when AI is offline/unavailable
    const lo = text.toLowerCase();
    if (/^(hi|hello|hey|namaste|namaskar|yo|sat sri akal|kem cho|hola|good morning|good afternoon|good evening)\b/.test(lo)) {
      return res.json({ reply: await localizeBullets(['Hey! Where are you headed in Delhi NCR? Try “from Hauz Khas to Noida Sector 18”, or modify an active trip anytime (e.g. “make it fastest”, “with 2 friends”, “by 6pm”).'], lang), ctx: keep });
    }
    if (/\b(thanks|thank you|thx|shukriya|dhanyawad)\b/.test(lo)) {
      return res.json({ reply: await localizeBullets(['You’re welcome! Let me know if you want to adjust the route, add a deadline, or set an alarm.'], lang), ctx: keep });
    }
    if (/\b(help|what can you do|commands|how to use)\b/.test(lo)) {
      return res.json({ reply: await localizeBullets(['You can ask for any Delhi NCR trip (e.g. “from Hauz Khas to Cyber Hub”), then modify it naturally: “make it fastest”, “switch to cheapest”, “reach by 7pm”, “no deadline”, “with 2 friends”, “change destination to Amity”, “swap”, or “alarm for my 9am class tomorrow”.'], lang), ctx: keep });
    }
    if (/\b(weather|rain|aqi|temperature|pollution)\b/.test(lo)) {
      const msg = `Current Delhi NCR conditions: ${cxv.rain ? 'raining' : 'dry'}${cxv.temp != null ? `, ${cxv.temp}°C` : ''}${cxv.aqi != null ? `, AQI ${cxv.aqi}` : ''}${cxv.festival ? `, ${cxv.festival.name} today` : ''}, ${peak() ? 'peak traffic hours' : 'off-peak'}.`;
      return res.json({ reply: await localizeBullets([msg], lang), ctx: keep });
    }
    // Follow-up edit on previous assistant message (works even when offline/without AI key)
    const lastBot = [...history].reverse().find(m => m.role === 'assistant')?.text;
    if (lastBot && /\b(shorter|short|summarize|brief|1 line|one line|tldr|simplify)\b/.test(lo)) {
      const firstSentence = lastBot.split(/(?<=[.!?])\s+/)[0] || lastBot.slice(0, 140);
      return res.json({ reply: await localizeBullets([firstSentence], lang), ctx: keep });
    }
    if (lastBot && /\b(bullet|bullets|points|list)\b/.test(lo)) {
      const parts = lastBot.split(/(?<=[.!?])\s+/).filter(Boolean).map(x => '• ' + x);
      return res.json({ reply: await localizeBullets([parts.join('\n')], lang), ctx: keep });
    }
    // Local RAG lookup over the Delhi NCR transit knowledge base
    const ragHits = retrieveKnowledge(text, ctx, 2);
    if (ragHits.length) {
      const ragReplies = ragHits.map(c => `${c.topic}: ${c.text}`);
      return res.json({ reply: await localizeBullets(ragReplies, lang), ctx: keep });
    }
    return res.json({ reply: await localizeBullets(['Tell me where you’re headed, like “from Gurugram Worldmark to Amity University Noida”. Add “by 6pm” if you have a deadline, or modify your current trip with “fastest”, “cheapest”, “safest”, “with 2 friends”, or “change destination to…”.'], lang), ctx: keep });
  }

  // Carry over deadline and preference when modifying the same trip (unless explicitly changed or cleared)
  const sameTrip = !!(ctx?.to && p.from === ctx.from && p.to === ctx.to);
  if (sameTrip) {
    if (!p.clearDeadline && p.dl == null && ctx.dlAt > Date.now()) {
      p.dl = (ctx.dlAt - Date.now()) / 60000;
      p.dlText = ctx.dlText;
    }
    if (p.prefer == null && ctx.prefer) {
      p.prefer = ctx.prefer;
    }
  } else if (ctx?.to) {
    // Even if origin or destination changed, preserve an explicit ongoing preference if none stated
    if (p.prefer == null && ctx.prefer && !p.swapped) p.prefer = ctx.prefer;
  }

  const [A, B] = await Promise.all([
    fromLL ? Promise.resolve({ name: p.from && !/^my location$/i.test(p.from) ? p.from : 'Pinned Origin', ll: fromLL }) : geocode(p.from, me, dId),
    toLL ? Promise.resolve({ name: p.to || 'Pinned Destination', ll: toLL }) : geocode(p.to, me, dId)
  ]);
  if (!A || !B) {
    const errMsg = !A && /^my location$/i.test(p.from)
      ? 'Allow location access so I can start from where you are, or type a starting station/landmark.'
      : `I couldn’t find “${!A ? p.from : p.to}” in NCR. Try a landmark, metro station, or sector name.`;
    return res.json({ reply: await localizeBullets([errMsg], lang), ctx: keep });
  }

  const { out, best, ontime } = await plan(A, B, p.dl, p.prefer, pax);
  const rec = out[best];
  db.prepare('INSERT INTO trips(origin,dest,deadline_min) VALUES(?,?,?)').run(A.name, B.name, p.dl);

  const reply = [], who = pax > 1 ? ` (total for ${pax} people)` : '';
  if (pax > 1) reply.push(`Planning for ${pax} people. Bike taxis are left out because they carry one rider each.`);
  if (p.dl != null) {
    reply.push(ontime
      ? `${ontime} of ${out.length} routes make your ${p.dlText} deadline. ${p.prefer === 'fast' ? 'Fastest' : p.prefer === 'safe' ? 'Safest' : 'Cheapest'} that does: ${rec.label}, ₹${rec.cost}${who}, arriving ${rec.arrive}.`
      : `No route makes ${p.dlText} right now. Fastest is ${rec.label} at ${rec.mins} min, which lands ${rec.late} min late.`);
  } else {
    reply.push(`${p.prefer === 'fast' ? 'Fastest' : p.prefer === 'safe' ? 'Safest' : 'Cheapest'} way: ${rec.label}, about ₹${rec.cost}${who} and ${rec.mins} min, arriving ${rec.arrive}.`);
  }
  const roadLegs = rec.legs.filter(l => l.kind === 'cab' || l.kind === 'walk');
  const rd = roadLegs.reduce((s, l) => s + l.delay, 0);
  reply.push(rd >= 1
    ? `Traffic: expect about +${Math.round(rd)} min on the road legs${rec.live ? ' (live data)' : ' (estimated from time of day; add a TOMTOM_KEY for live data)'}.`
    : 'Traffic: roads look clear on your legs.');
  reply.push(rec.why.length
    ? `Prices are estimates (about ±15%) and include ${rec.why.join(', ')}.`
    : 'Prices are estimates (about ±15%); no surge factors right now.');
  for (const l of rec.legs) if (l.note) reply.push(`Metro advisory on the ${l.title.split(' ')[0]} Line: ${l.note}`);
  if (rec.lastMetroWarn) reply.push('Late-night note: DMRC/NMRC last trains usually depart between 11:00 PM and 11:30 PM. Check last-train timings or use direct cab + Share ETA.');
  if (p.dl != null) {
    const lb = p.dl - rec.mins;
    reply.push(lb > 0 ? `To arrive by ${p.dlText}, leave by ${clock(lb)}.` : 'To arrive by then you would have needed to leave already.');
  }

  const finalReply = await localizeBullets(reply, lang);
  res.json({
    reply: finalReply,
    options: out,
    best,
    originName: A.name,
    destName: B.name,
    ctx: {
      from: p.from,
      to: p.to,
      originName: A.name,
      destName: B.name,
      pax,
      prefer: p.prefer,
      dlAt: p.dl != null ? Date.now() + p.dl * 60000 : null,
      dlText: p.dl != null ? p.dlText : null
    }
  });
}));

app.get('/api/alarms', (req, res) => {
  const d = dev(req);
  const showAll = req.query.all === '1' || req.query.all === 'true';
  const rows = showAll
    ? db.prepare('SELECT * FROM alarms WHERE dev=? ORDER BY at_ms DESC').all(d)
    : db.prepare('SELECT * FROM alarms WHERE dismissed=0 AND dev=? ORDER BY fire_ms ASC').all(d);
  res.json(rows);
});

app.get('/api/suggest', limit(60), ah(async (req, res) => {
  const q = normalizeQuery(req.query.q || '');
  if (q.length < 2) return res.json({ list: [] });
  const d = dev(req);
  const out = [];

  // 1. Saved places
  try {
    const sps = db.prepare('SELECT label, name, lat, lng FROM saved_places WHERE dev=? AND (LOWER(label) LIKE ? OR LOWER(name) LIKE ?) LIMIT 3').all(d, `%${q}%`, `%${q}%`);
    for (const s of sps) out.push({ name: `${s.label}: ${s.name}`, query: s.name, ll: [s.lat, s.lng], type: 'saved' });
  } catch {}

  // 2. Metro stations
  for (const [stn, coord] of Object.entries(STATIONS)) {
    if (stn.toLowerCase().includes(q) && out.length < 5) {
      out.push({ name: `${stn} Metro Station`, query: `${stn} Metro`, ll: coord, type: 'metro' });
    }
  }

  // 3. Predefined curated places
  for (const [key, val] of SORTED_PLACES) {
    if ((key.includes(q) || val.name.toLowerCase().includes(q)) && out.length < 6 && !out.some(o => o.query === val.name)) {
      out.push({ name: val.name, query: val.name, ll: val.ll, type: 'poi' });
    }
  }

  // 3.5 Google Places search (exact addresses, shops, towers, societies)
  if (GMAPS && out.length < 6 && process.env.NODE_ENV !== 'test') {
    try {
      const gUrl = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${encodeURIComponent(q + ' Delhi NCR')}&location=28.6,77.2&radius=65000&key=${GMAPS}`;
      const gj = await fetch(gUrl, { signal: AbortSignal.timeout(4000) }).then(r => r.json());
      for (const it of (gj?.results || []).slice(0, 4)) {
        const label = it.name ? `${it.name}, ${it.formatted_address?.split(',').slice(0, 2).join(',') || ''}`.replace(/,\s*$/, '') : it.formatted_address;
        if (label && it.geometry?.location && !out.some(o => o.query === label)) {
          out.push({ name: label, query: label, ll: [it.geometry.location.lat, it.geometry.location.lng], type: 'google' });
        }
      }
    } catch {}
  }

  // 4. TomTom live search
  if (TT && out.length < 6 && process.env.NODE_ENV !== 'test') {
    try {
      const url = `https://api.tomtom.com/search/2/search/${encodeURIComponent(q)}.json?countrySet=IN&lat=28.6&lon=77.2&radius=90000&idxSet=POI,PAD,Str,XStr,Geo&limit=4&key=${TT}`;
      const j = await fetch(url, { signal: AbortSignal.timeout(4000) }).then(r => r.json());
      for (const it of (j?.results || [])) {
        const label = it.poi?.name ? `${it.poi.name}, ${it.address?.freeformAddress || ''}` : it.address?.freeformAddress;
        if (label && !out.some(o => o.query === label)) {
          out.push({ name: label, query: label, ll: [it.position.lat, it.position.lon], type: 'poi' });
        }
      }
    } catch {}
  }
  res.json({ list: out.slice(0, 6) });
}));

app.post('/api/alarms', limit(30), ah(async (req, res) => {
  const a = req.body || {};
  if (!Number.isFinite(+a.at_ms)) return res.status(400).json({ error: 'valid at_ms required' });
  let destLL = null, originLL = isValidLL(a.me) ? [+a.me[0], +a.me[1]] : null;
  const dId = dev(req);
  if (a.dest) { const B = await geocode(a.dest, originLL, dId); if (B?.ll) destLL = B.ll; }
  res.json(await makeAlarm({
    title: String(a.title || 'Event').slice(0, 120),
    at: +a.at_ms,
    dest: a.dest ? String(a.dest).slice(0, 120) : null,
    destLL, originLL,
    storeRoute: !!a.store_route,
    lead: a.lead_min == null ? null : +a.lead_min,
    me: originLL,
    dev: dId
  }));
}));

app.post('/api/alarms/:id/fired', (req, res) => {
  const id = +req.params.id;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
  db.prepare('UPDATE alarms SET fired=1 WHERE id=? AND dev=?').run(id, dev(req));
  res.json({ ok: true });
});

app.post('/api/alarms/:id/snooze', (req, res) => {
  const id = +req.params.id;
  const mins = Math.max(1, Math.min(120, +req.body?.min || 5));
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
  db.prepare('UPDATE alarms SET fired=0, pushed=0, fire_ms=? WHERE id=? AND dev=?').run(Date.now() + mins * 60000, id, dev(req));
  res.json({ ok: true });
});

app.delete('/api/alarms/:id', (req, res) => {
  const id = +req.params.id;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
  db.prepare('UPDATE alarms SET dismissed=1 WHERE id=? AND dev=?').run(id, dev(req));
  res.json({ ok: true });
});

// ---------- context, price feedback, timetable photo, web push ----------
app.get('/api/context', ah(async (_, res) => res.json({ ...(await context()), peak: peak() })));

app.post('/api/price-report', limit(20), ah(async (req, res) => {
  const { kind, km, mins, delay = 0, price: total, vehicles: nv = 1 } = req.body || {};
  const price = +total / Math.max(1, Math.min(5, +nv || 1));
  if (!RATES[kind] || !Number.isFinite(price) || !(price > 0) || !Number.isFinite(+km) || !Number.isFinite(+mins)) {
    return res.status(400).json({ error: 'bad report' });
  }
  const p = priceOf(kind, { km: +km, mins: +mins, delay: +delay || 0 }, await context(), 1);
  db.prepare('INSERT INTO price_reports(kind,ratio,price) VALUES(?,?,?)').run(kind, price / Math.max(5, p.mid), price);
  res.json({ ok: true, factor: calib(kind) });
}));

app.post('/api/timetable', limit(5), ah(async (req, res) => {
  const { image, mime = 'image/jpeg', venue, me } = req.body || {};
  if (!image) return res.status(400).json({ error: 'No image received' });
  let t;
  try { t = await readTimetable(image, mime); } catch (e) { return res.json({ error: 'Couldn\u2019t read the image: ' + e.message }); }
  const n = istDate(), cache = {}, made = [];
  const dId = dev(req);
  for (const e of (t.events || []).slice(0, 25)) {
    const wd = DAYS.indexOf(String(e.day).toLowerCase()), m = /^(\d{1,2}):(\d{2})/.exec(e.time || '');
    if (wd < 0 || !m) continue;
    let at = istEpoch(n.getUTCFullYear(), n.getUTCMonth() + 1, n.getUTCDate() + ((wd - n.getUTCDay() + 7) % 7), +m[1], +m[2]);
    if (at <= Date.now()) at += 7 * 864e5;
    made.push(await makeAlarm({ title: e.title || 'Class', at, dest: e.place || venue || null, lead: null, me: isValidLL(me) ? me : null, dev: dId }, cache));
  }
  res.json({ count: made.length, alarms: made });
}));

app.get('/api/push/key', (_, res) => res.json({ key: VAPID.publicKey }));
app.post('/api/push/subscribe', (req, res) => {
  if (!req.body?.endpoint) return res.status(400).json({ error: 'bad subscription' });
  db.prepare('INSERT OR REPLACE INTO subs(endpoint,json,dev) VALUES(?,?,?)').run(req.body.endpoint, JSON.stringify(req.body), dev(req));
  res.json({ ok: true });
});

app.get('/api/advisories', (_, res) => res.json(db.prepare('SELECT * FROM advisories').all()));
app.post('/api/advisory', admin, (req, res) => {
  const { line, delay_min = 10, note = 'Delays reported' } = req.body || {};
  if (!line || !LINES[line]) return res.status(400).json({ error: `Invalid line. Expected one of: ${Object.keys(LINES).join(', ')}` });
  const dm = Math.max(0, Math.min(180, Number(delay_min) || 10));
  res.json({ id: db.prepare('INSERT INTO advisories(line,delay_min,note) VALUES(?,?,?)').run(line, dm, String(note).slice(0, 200)).lastInsertRowid.toString() });
});
app.delete('/api/advisories', admin, (_, res) => { db.prepare('UPDATE advisories SET active=0').run(); res.json({ ok: true }); });

// ---------- saved places ----------
app.get('/api/places', (req, res) => res.json(db.prepare('SELECT * FROM saved_places WHERE dev=? ORDER BY id DESC').all(dev(req))));
app.post('/api/places', limit(30), (req, res) => {
  const { label, name, lat, lng } = req.body || {};
  if (!label || !name || !isValidLL([lat, lng])) return res.status(400).json({ error: 'label, name, valid lat and lng required' });
  const d = dev(req), lbl = String(label).trim().slice(0, 30), nm = String(name).trim().slice(0, 120);
  const existing = db.prepare('SELECT id FROM saved_places WHERE dev=? AND LOWER(label)=LOWER(?)').get(d, lbl);
  if (existing) {
    db.prepare('UPDATE saved_places SET label=?, name=?, lat=?, lng=? WHERE id=?').run(lbl, nm, +lat, +lng, existing.id);
    return res.json({ ok: true, id: existing.id, updated: true });
  }
  const id = Number(db.prepare('INSERT INTO saved_places(dev,label,name,lat,lng) VALUES(?,?,?,?,?)').run(d, lbl, nm, +lat, +lng).lastInsertRowid);
  res.json({ ok: true, id });
});
app.delete('/api/places/:id', (req, res) => {
  const id = +req.params.id;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
  db.prepare('DELETE FROM saved_places WHERE id=? AND dev=?').run(id, dev(req));
  res.json({ ok: true });
});

// ---------- recurring alarms ----------
app.get('/api/recurring', (req, res) => res.json(db.prepare('SELECT * FROM recurring_alarms WHERE dev=?').all(dev(req))));
app.post('/api/recurring', limit(10), (req, res) => {
  const { title, days, hour, minute, dest, lead_min } = req.body || {};
  const validDays = Array.isArray(days) ? [...new Set(days.map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6))] : [];
  const h = Number(hour), m = Number(minute);
  if (!title || !validDays.length || !Number.isInteger(h) || h < 0 || h > 23 || !Number.isInteger(m) || m < 0 || m > 59) {
    return res.status(400).json({ error: 'title, days[], valid hour (0-23) and minute (0-59) required' });
  }
  const d = dev(req), tStr = String(title).trim().slice(0, 120), destStr = dest ? String(dest).trim().slice(0, 120) : null;
  const id = Number(db.prepare('INSERT INTO recurring_alarms(dev,title,days,hour,minute,dest,lead_min) VALUES(?,?,?,?,?,?,?)')
    .run(d, tStr, JSON.stringify(validDays), h, m, destStr, lead_min ?? null).lastInsertRowid);
  // Immediately spawn today's instance if applicable
  spawnRecurringForToday({ id, dev: d, title: tStr, days: JSON.stringify(validDays), hour: h, minute: m, dest: destStr, lead_min: lead_min ?? null });
  res.json({ id });
});
app.delete('/api/recurring/:id', (req, res) => {
  const id = +req.params.id;
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'invalid id' });
  db.prepare('UPDATE recurring_alarms SET active=0 WHERE id=? AND dev=?').run(id, dev(req));
  res.json({ ok: true });
});

// ---------- privacy: download & delete ----------
app.get('/api/my-data', (req, res) => {
  const d = dev(req);
  res.json({
    alarms: db.prepare('SELECT id,title,at_ms,fire_ms,dest,note,fired,dismissed FROM alarms WHERE dev=?').all(d),
    saved_places: db.prepare('SELECT id,label,name,lat,lng FROM saved_places WHERE dev=?').all(d),
    recurring_alarms: db.prepare('SELECT id,title,days,hour,minute,dest,lead_min,active FROM recurring_alarms WHERE dev=?').all(d),
    push_subscriptions: db.prepare('SELECT endpoint FROM subs WHERE dev=?').all(d).map(r => r.endpoint)
  });
});
app.delete('/api/my-data', (req, res) => {
  const d = dev(req);
  db.prepare('UPDATE alarms SET dismissed=1 WHERE dev=?').run(d);
  db.prepare('DELETE FROM saved_places WHERE dev=?').run(d);
  db.prepare('UPDATE recurring_alarms SET active=0 WHERE dev=?').run(d);
  db.prepare('DELETE FROM subs WHERE dev=?').run(d);
  res.json({ ok: true, deleted: true });
});

app.use((err, req, res, next) => {
  console.error(`${req.method} ${req.path}:`, err);
  if (res.headersSent) return next(err);
  res.status(err.status >= 400 && err.status < 500 ? err.status : 500).json({
    reply: ['Something went wrong on my side. Please try again in a moment.'],
    error: 'Server error'
  });
});

// ---------- background workers & server start ----------
if (process.env.COMMUTEX_NO_LISTEN !== '1') {
  if (!llmName) {
    console.warn('\n  [CommuteX] No GEMINI_API_KEY or OPENAI_API_KEY found in .env — running with built-in parser. Add a key in .env for full AI & multilingual support.\n');
  }

  setInterval(async () => {
    try {
      for (const a of db.prepare('SELECT * FROM alarms WHERE fired=0 AND dismissed=0 AND pushed=0 AND fire_ms<=?').all(Date.now())) {
        db.prepare('UPDATE alarms SET pushed=1 WHERE id=?').run(a.id);
        const payload = JSON.stringify({
          id: a.id,
          dev: a.dev,
          title: a.title,
          body: `${a.dest ? 'Time to leave for ' + a.dest + '. ' : ''}Event at ${when(a.at_ms)}`
        });
        for (const s of db.prepare('SELECT * FROM subs WHERE dev=?').all(a.dev)) {
          try { await webpush.sendNotification(JSON.parse(s.json), payload); }
          catch (e) { if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM subs WHERE endpoint=?').run(s.endpoint); }
        }
      }
    } catch (e) { console.error('alarm loop:', e.message); }
  }, 20000).unref();

  setInterval(async () => {
    try {
      const upcoming = db.prepare('SELECT * FROM alarms WHERE fired=0 AND dismissed=0 AND store_route=1 AND dest_lat IS NOT NULL AND fire_ms>? AND at_ms<?').all(Date.now(), Date.now() + 7200000);
      for (const a of upcoming) await recheckAlarm(a);
    } catch (e) { console.error('recheck loop:', e.message); }
  }, 12 * 60000).unref();

  setInterval(() => {
    try {
      for (const r of db.prepare('SELECT * FROM recurring_alarms WHERE active=1').all()) spawnRecurringForToday(r);
    } catch (e) { console.error('recurring loop:', e.message); }
  }, 15 * 60000).unref();

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`CommuteX running on http://localhost:${PORT}  (traffic: ${TT ? 'live TomTom' : 'estimated'}, chatbot: ${llmName || 'built-in parser'}, db: ${DB_PATH})`);
  });
  const bye = () => {
    server.close(() => { try { db.close(); } catch {} process.exit(0); });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', bye);
  process.on('SIGINT', bye);
  process.on('unhandledRejection', e => console.error('unhandledRejection:', e));
  process.on('uncaughtException', e => { console.error('uncaughtException:', e); process.exit(1); });
}