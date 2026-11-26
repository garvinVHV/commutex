import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';

// Configure isolated test environment before importing server
process.env.NODE_ENV = 'test';
process.env.COMMUTEX_NO_LISTEN = '1';
process.env.DB_PATH = ':memory:';
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.TOMTOM_KEY;

const {
  app, db, metro, plan, parse, parseAlarm, paxFrom, geocode, priceOf, smartBuffer, fare, hav, extractPrefer, extractDeadline, uberLink, parseGoogleMapsUrl
} = await import('../server.js');
const { redact, extractJson, retrieveKnowledge, sanitizeHistory } = await import('../llm.js');

let passed = 0, failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  \u2713 ${name}`);
  } catch (err) {
    failed++;
    console.error(`  \u2717 ${name}`);
    console.error(`    ${err.stack || err.message}`);
  }
}

// Start ephemeral HTTP server for integration tests
const server = http.createServer(app);
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const { port } = server.address();
const baseUrl = `http://127.0.0.1:${port}`;
const api = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const res = await fetch(baseUrl + path, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-device': 'test-dev-1', ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text };
};

console.log('\n=== 1. Unit Tests: Metro Graph, Fare, Pricing, Redaction ===');

await test('metro() finds Yellow -> Blue interchange at Rajiv Chowk', () => {
  const r = metro('Hauz Khas', 'Noida Sector 18', 'fast');
  assert.ok(r, 'route should exist');
  assert.ok(r.mins > 10 && r.km > 5);
  assert.ok(r.legs.some(l => l.kind === 'xfer'));
});

await test('metro() preserves 8-min walkway transfer between Blue (Sec 52) and Aqua (Sec 51)', () => {
  const r = metro('Noida Sector 18', 'Pari Chowk', 'fast');
  assert.ok(r, 'Blue to Aqua route should exist');
  const xfer = r.legs.find(l => l.kind === 'xfer');
  assert.ok(xfer, 'should include walkway transfer leg');
  assert.equal(xfer.at, 'Noida Sector 52');
  assert.equal(xfer.to, 'Noida Sector 51');
  assert.equal(xfer.mins, 8);
});

await test('metro() returns null gracefully for unknown or identical stations', () => {
  assert.equal(metro('NonExistentStation', 'Hauz Khas'), null);
  assert.equal(metro('Hauz Khas', 'Hauz Khas'), null);
});

await test('fare() calculates DMRC slabs accurately', () => {
  assert.equal(fare(1.5), 11);
  assert.equal(fare(4), 21);
  assert.equal(fare(10), 32);
  assert.equal(fare(18), 43);
  assert.equal(fare(25), 54);
  assert.equal(fare(40), 64);
});

await test('priceOf() applies rain and festival surge factors cleanly', () => {
  const dry = priceOf('cab', { km: 10, mins: 25, delay: 0 }, { rain: false, festival: null }, 1);
  const wet = priceOf('cab', { km: 10, mins: 25, delay: 0 }, { rain: true, festival: { name: 'Diwali', surge: 0.4 } }, 1);
  assert.ok(wet.mid > dry.mid);
  assert.ok(wet.why.includes('rain'));
  assert.ok(wet.why.includes('Diwali'));
});

await test('smartBuffer() adds rain, festival, and peak hour buffers', () => {
  // 09:00 IST = 03:30 UTC
  const nineAmIst = Date.UTC(2026, 10, 20, 3, 30, 0);
  const b = smartBuffer(30, nineAmIst, { rain: true, festival: { name: 'Diwali', surge: 0.4 } });
  assert.equal(b.extra, 28); // 10 peak + 10 rain + 8 Diwali
  assert.equal(b.reasons.length, 3);
});

await test('llm redact() strips GPS coords & timestamps while preserving safe trip fields', () => {
  const safe = redact({ from: 'Hauz Khas', to: 'Saket', prefer: 'fast', dlText: '6:00 pm', pax: 3, me: [28.5, 77.2], dlAt: 9999999, dev: 'secret' });
  assert.deepEqual(safe, { from: 'Hauz Khas', to: 'Saket', prefer: 'fast', dlText: '6:00 pm', pax: 3 });
});

await test('llm extractJson() strips markdown fences and surrounding text', () => {
  const obj = extractJson('Here is the JSON:\n```json\n{"intent":"route","from":"Saket","to":"Cyber Hub"}\n```');
  assert.equal(obj.intent, 'route');
  assert.equal(obj.to, 'Cyber Hub');
});

console.log('\n=== 2. Unit Tests: Chatbot Parser & Multi-Turn Modifications ===');

await test('paxFrom() parses solo, group, Hinglish, and relative additions', () => {
  assert.equal(paxFrom('with a friend'), 2);
  assert.equal(paxFrom('with 2 friends'), 3);
  assert.equal(paxFrom('we are 4'), 4);
  assert.equal(paxFrom('hum 3 log hain'), 3);
  assert.equal(paxFrom('for 5 people'), 5);
  assert.equal(paxFrom('just me'), 1);
  assert.equal(paxFrom('actually solo'), 1);
  assert.equal(paxFrom('add 1 more person', 2), 3);
  assert.equal(paxFrom('add a friend', 3), 4);
  assert.equal(paxFrom('from Hauz Khas to Saket'), null);
});

await test('parse() strips trailing modifiers and extracts clean place names', () => {
  const p = parse('from Hauz Khas to Noida Sector 18 fastest by 6pm with 2 friends', null);
  assert.equal(p.from, 'Hauz Khas');
  assert.equal(p.to, 'Noida Sector 18');
  assert.equal(p.prefer, 'fast');
  assert.ok(p.dl > 0);
});

await test('parse() supports "to Y from X" and natural conversational prefixes', () => {
  const p1 = parse('can you take me to Cyber Hub from Hauz Khas please', null);
  assert.equal(p1.from, 'Hauz Khas');
  assert.equal(p1.to, 'Cyber Hub');
  const p2 = parse('how do i go from Gurugram Worldmark to Amity University', null);
  assert.equal(p2.from, 'Gurugram Worldmark');
  assert.equal(p2.to, 'Amity University');
});

await test('parse() modifies active trip: preference, deadline, clear deadline, origin, dest, swap', () => {
  const ctx = { from: 'Hauz Khas', to: 'Noida Sector 18', pax: 1, prefer: 'fast' };
  const pCheap = parse('switch to cheapest', ctx);
  assert.equal(pCheap.from, 'Hauz Khas');
  assert.equal(pCheap.to, 'Noida Sector 18');
  assert.equal(pCheap.prefer, 'cheap');

  const pClear = parse('no deadline', ctx);
  assert.equal(pClear.clearDeadline, true);
  assert.equal(pClear.from, 'Hauz Khas');

  const pDest = parse('change destination to Cyber Hub', ctx);
  assert.equal(pDest.from, 'Hauz Khas');
  assert.equal(pDest.to, 'Cyber Hub');

  const pOrig = parse('start from Saket instead', ctx);
  assert.equal(pOrig.from, 'Saket');
  assert.equal(pOrig.to, 'Noida Sector 18');

  const pSwap = parse('swap', ctx);
  assert.equal(pSwap.from, 'Noida Sector 18');
  assert.equal(pSwap.to, 'Hauz Khas');
  assert.equal(pSwap.swapped, true);
});

await test('parseAlarm() parses time, day, title, destination, and lead minutes', () => {
  const a = parseAlarm('alarm for my 9am DBMS class tomorrow at Amity University 20 min before');
  assert.ok(!a.error);
  assert.match(a.title, /DBMS class/i);
  assert.match(a.dest, /Amity University/i);
  assert.equal(a.lead, 20);
  assert.ok(a.at > Date.now());
});

await test('geocode() resolves stations, sec shorthand, curated places, and raw lat,lng', async () => {
  const s1 = await geocode('noida sec 62', null, 'test-dev-1');
  assert.equal(s1.name, 'Noida Sector 62 Metro Station');
  const s2 = await geocode('gurgaon worldmark', null, 'test-dev-1');
  assert.match(s2.name, /Worldmark/i);
  const s3 = await geocode('28.5435, 77.2066', null, 'test-dev-1');
  assert.deepEqual(s3.ll, [28.5435, 77.2066]);
});

console.log('\n=== 3. End-to-End HTTP Tests: Chatbot Multi-Turn Input & Modifications ===');

await test('POST /api/chat: full 10-turn conversation with continuous modifications', async () => {
  let ctx = null;

  // Turn 1: Initial route
  let r = await api('/api/chat', { method: 'POST', body: { text: 'from Gurugram Worldmark to Amity University', ctx } });
  assert.equal(r.status, 200);
  assert.ok(r.json.options.length >= 2);
  assert.match(r.json.originName, /Worldmark/i);
  assert.match(r.json.destName, /Amity/i);
  ctx = r.json.ctx;

  // Turn 2: Modify to fastest
  r = await api('/api/chat', { method: 'POST', body: { text: 'make it fastest', ctx } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ctx.prefer, 'fast');
  assert.equal(r.json.ctx.from, ctx.from);
  assert.equal(r.json.ctx.to, ctx.to);
  assert.match(r.json.reply[0], /Fastest/i);
  ctx = r.json.ctx;

  // Turn 3: Switch BACK to cheapest (was broken before!)
  r = await api('/api/chat', { method: 'POST', body: { text: 'actually show me cheapest', ctx } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ctx.prefer, 'cheap');
  assert.match(r.json.reply[0], /Cheapest/i);
  ctx = r.json.ctx;

  // Turn 4: Add deadline
  r = await api('/api/chat', { method: 'POST', body: { text: 'reach in 90 mins', ctx } });
  assert.equal(r.status, 200);
  assert.ok(r.json.ctx.dlAt > Date.now());
  assert.ok(r.json.ctx.dlText);
  ctx = r.json.ctx;

  // Turn 5: Clear deadline
  r = await api('/api/chat', { method: 'POST', body: { text: 'no deadline', ctx } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ctx.dlAt, null);
  assert.equal(r.json.ctx.dlText, null);
  ctx = r.json.ctx;

  // Turn 6: Modify group size to 3 people (bike taxi must be excluded!)
  r = await api('/api/chat', { method: 'POST', body: { text: 'with 2 friends', ctx } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ctx.pax, 3);
  assert.ok(!r.json.options.some(o => /bike taxi/i.test(o.label)), 'bike taxi must be excluded for groups');
  ctx = r.json.ctx;

  // Turn 7: Relative addition (+1 person -> 4 people)
  r = await api('/api/chat', { method: 'POST', body: { text: 'add 1 more person', ctx } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ctx.pax, 4);
  ctx = r.json.ctx;

  // Turn 8: Back to solo (1 person)
  r = await api('/api/chat', { method: 'POST', body: { text: 'actually just me', ctx } });
  assert.equal(r.status, 200);
  assert.equal(r.json.ctx.pax, 1);
  ctx = r.json.ctx;

  // Turn 9: Change destination only (origin preserved!)
  r = await api('/api/chat', { method: 'POST', body: { text: 'change destination to Cyber Hub', ctx } });
  assert.equal(r.status, 200);
  assert.match(r.json.originName, /Worldmark/i);
  assert.match(r.json.destName, /Cyber Hub/i);
  ctx = r.json.ctx;

  // Turn 10: Change origin only (destination preserved!)
  r = await api('/api/chat', { method: 'POST', body: { text: 'start from Hauz Khas instead', ctx } });
  assert.equal(r.status, 200);
  assert.match(r.json.originName, /Hauz Khas/i);
  assert.match(r.json.destName, /Cyber Hub/i);
  ctx = r.json.ctx;

  // Turn 11: Swap / Return trip
  r = await api('/api/chat', { method: 'POST', body: { text: 'return trip', ctx } });
  assert.equal(r.status, 200);
  assert.match(r.json.originName, /Cyber Hub/i);
  assert.match(r.json.destName, /Hauz Khas/i);
});

await test('POST /api/chat handles greetings, help, weather, empty input, and alarms', async () => {
  let r = await api('/api/chat', { method: 'POST', body: { text: '   ' } });
  assert.equal(r.status, 200);
  assert.ok(r.json.reply.length >= 1);

  r = await api('/api/chat', { method: 'POST', body: { text: 'hello' } });
  assert.equal(r.status, 200);
  assert.match(r.json.reply[0], /Delhi NCR/i);

  r = await api('/api/chat', { method: 'POST', body: { text: 'what is the weather and aqi?' } });
  assert.equal(r.status, 200);
  assert.match(r.json.reply[0], /conditions/i);

  r = await api('/api/chat', { method: 'POST', body: { text: 'alarm for my 9am class tomorrow at Amity University', me: [28.5435, 77.2066] } });
  assert.equal(r.status, 200);
  assert.ok(r.json.alarm && r.json.alarm.id);
});

console.log('\n=== 4. End-to-End HTTP Tests: Places, Alarms, Recurring, Advisories, Privacy ===');

await test('Saved places deduplicate by label and work in geocode & suggest', async () => {
  let r = await api('/api/places', { method: 'POST', body: { label: 'Home', name: 'Hauz Khas', lat: 28.5435, lng: 77.2066 } });
  assert.equal(r.status, 200);
  // Save again with same label (case-insensitive) -> should update, not duplicate
  r = await api('/api/places', { method: 'POST', body: { label: 'home', name: 'Saket', lat: 28.5206, lng: 77.2012 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.updated, true);

  const list = await api('/api/places');
  assert.equal(list.json.length, 1);
  assert.equal(list.json[0].name, 'Saket');

  // Use saved label in chat
  const chat = await api('/api/chat', { method: 'POST', body: { text: 'from Home to Cyber Hub' } });
  assert.equal(chat.status, 200);
  assert.equal(chat.json.originName, 'Saket');
  assert.match(chat.json.destName, /Cyber Hub/i);

  // Suggest returns saved + metro + poi
  const sug = await api('/api/suggest?q=hauz');
  assert.ok(sug.json.list.length >= 1);
});

await test('Alarms lifecycle: create, list, snooze, fired, delete, and recurring', async () => {
  const at = Date.now() + 3600000;
  const created = await api('/api/alarms', { method: 'POST', body: { title: 'Test Meeting', at_ms: at, dest: 'Cyber Hub', me: [28.5435, 77.2066], store_route: true } });
  assert.equal(created.status, 200);
  const id = created.json.id;

  const list = await api('/api/alarms');
  assert.ok(list.json.some(a => a.id === id));

  const sn = await api(`/api/alarms/${id}/snooze`, { method: 'POST', body: { min: 10 } });
  assert.equal(sn.status, 200);

  const fd = await api(`/api/alarms/${id}/fired`, { method: 'POST' });
  assert.equal(fd.status, 200);

  const del = await api(`/api/alarms/${id}`, { method: 'DELETE' });
  assert.equal(del.status, 200);

  const rec = await api('/api/recurring', { method: 'POST', body: { title: 'Morning Standup', days: [1, 2, 3, 4, 5], hour: 9, minute: 30, dest: 'Cyber City' } });
  assert.equal(rec.status, 200);
  assert.ok(rec.json.id);
});

await test('Advisories validation, price reports calibration, health & privacy endpoints', async () => {
  const badAdv = await api('/api/advisory', { method: 'POST', body: { line: 'FakeLine', delay_min: 10 } });
  assert.equal(badAdv.status, 400);

  const goodAdv = await api('/api/advisory', { method: 'POST', body: { line: 'Blue', delay_min: 12, note: 'Signal delay' } });
  assert.equal(goodAdv.status, 200);

  const pr = await api('/api/price-report', { method: 'POST', body: { kind: 'auto', km: 5, mins: 15, delay: 2, price: 110 } });
  assert.equal(pr.status, 200);
  assert.equal(pr.json.ok, true);

  const h = await api('/api/health');
  assert.equal(h.status, 200);

  const my = await api('/api/my-data');
  assert.equal(my.status, 200);
  assert.ok(Array.isArray(my.json.alarms));
  assert.ok(Array.isArray(my.json.saved_places));

  const delAll = await api('/api/my-data', { method: 'DELETE' });
  assert.equal(delAll.status, 200);
  assert.equal(delAll.json.deleted, true);
});

console.log('\n=== 5. Frontend Static Checks: public/index.html ===');

await test('public/index.html inline JS has valid syntax, defines IX & ixReply, and has no duplicate IDs', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('const IX ='), 'IX regex must be defined');
  assert.ok(html.includes('function ixReply('), 'ixReply() must be defined');
  assert.ok(!html.includes('id="rtitle">Alarm Ringing'), 'duplicate rtitle ID must be fixed');
  assert.ok(html.includes('id="ringTitle">Alarm Ringing'), 'ringTitle ID must exist');
  assert.ok(!html.includes('regs[i].unregister()'), 'startup SW kill-script must be removed');
  assert.ok(!html.includes('/^(-?d+(.d+)?),s*(-?d+(.d+)?)$/'), 'broken coord regex must be fixed');

  // Check duplicate IDs across entire HTML
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual(dupes, [], `Duplicate HTML IDs found: ${dupes.join(', ')}`);

  // Compile inline <script> block to catch any SyntaxError
  const scriptMatches = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  assert.ok(scriptMatches.length >= 1, 'inline script should exist');
  for (const m of scriptMatches) {
    new Function(m[1]);
  }
});


await test('POST /api/chat: multi-device isolation & Hinglish/complex modification chains', async () => {
  // Device A sets a saved place "Office" and plans a route
  await api('/api/places', { method: 'POST', headers: { 'x-device': 'dev-A' }, body: { label: 'Office', name: 'Cyber Hub', lat: 28.4950, lng: 77.0890 } });
  let rA = await api('/api/chat', { method: 'POST', headers: { 'x-device': 'dev-A' }, body: { text: 'from Hauz Khas to Office with 2 friends fastest' } });
  assert.equal(rA.status, 200);
  assert.equal(rA.json.ctx.pax, 3);
  assert.equal(rA.json.ctx.prefer, 'fast');
  assert.match(rA.json.destName, /Cyber Hub/i);

  // Device B should NOT see Device A's saved place "Office"
  let rB = await api('/api/chat', { method: 'POST', headers: { 'x-device': 'dev-B' }, body: { text: 'from Hauz Khas to Office' } });
  assert.equal(rB.status, 200);
  assert.ok(!rB.json.options, 'Device B must not resolve Device A saved places');

  // Device A modifies with Hinglish: "hum 4 log hain sasta route"
  let rA2 = await api('/api/chat', { method: 'POST', headers: { 'x-device': 'dev-A' }, body: { text: 'hum 4 log hain sasta route', ctx: rA.json.ctx } });
  assert.equal(rA2.status, 200);
  assert.equal(rA2.json.ctx.pax, 4);
  assert.equal(rA2.json.ctx.prefer, 'cheap');

  // Device A adds relative deadline "in 45 mins" then clears it "anytime"
  let rA3 = await api('/api/chat', { method: 'POST', headers: { 'x-device': 'dev-A' }, body: { text: 'in 45 mins', ctx: rA2.json.ctx } });
  assert.equal(rA3.status, 200);
  assert.ok(rA3.json.ctx.dlAt > Date.now());
  let rA4 = await api('/api/chat', { method: 'POST', headers: { 'x-device': 'dev-A' }, body: { text: 'anytime', ctx: rA3.json.ctx } });
  assert.equal(rA4.status, 200);
  assert.equal(rA4.json.ctx.dlAt, null);

  // Device A handles malformed ctx and overly long input safely
  let rLong = await api('/api/chat', { method: 'POST', headers: { 'x-device': 'dev-A' }, body: { text: 'a'.repeat(2500), ctx: 'not-an-object', me: ['bad', null] } });
  assert.equal(rLong.status, 200);
  assert.ok(Array.isArray(rLong.json.reply));
});

await test('Frontend IX & ixReply handle metro interchanges, direct metro, and direct road routes', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const ixMatch = html.match(/const IX = (\/[^\n]+\/i);/);
  const fnMatch = html.match(/function ixReply\(o\) \{[\s\S]*?\n\}/);
  assert.ok(ixMatch && fnMatch, 'IX and ixReply must be extractable from index.html');
  const runIx = new Function('o', 'q', `const IX = ${ixMatch[1]}; ${fnMatch[0]}; return { matches: IX.test(q), reply: ixReply(o) };`);

  const metroWithXfer = { label: 'Metro, fastest', legs: [{ kind: 'metro', title: 'Yellow Line: Hauz Khas to Rajiv Chowk' }, { kind: 'xfer', title: 'Change trains at Rajiv Chowk', mins: 5 }, { kind: 'metro', title: 'Blue Line: Rajiv Chowk to Noida Sector 18' }] };
  const res1 = runIx(metroWithXfer, 'where do I change trains?');
  assert.equal(res1.matches, true);
  assert.match(res1.reply, /Rajiv Chowk/);

  const directRoad = { label: 'Uber, door to door', legs: [{ kind: 'cab', title: 'Uber to Cyber Hub', mins: 25 }] };
  const res2 = runIx(directRoad, 'any interchanges?');
  assert.equal(res2.matches, true);
  assert.match(res2.reply, /no metro interchanges/i);

  const normalFollowup = runIx(metroWithXfer, 'make it fastest');
  assert.equal(normalFollowup.matches, false);
});

await test('Frontend Navigation HUD & 3-state mobile bottom sheet are cleanly wired', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['navHud', 'navTop', 'navDist', 'navTitle', 'navNext', 'navEta', 'navSimBtn', 'navEndBtn', 'navGmapsBtn', 'mobToggle']) {
    assert.ok(html.includes(`id="${id}"`), `Missing element #${id}`);
  }
  assert.ok(html.includes('height:48dvh'), 'Mobile sheet default height should leave map visible');
  assert.ok(html.includes('function startTrip(') && html.includes('function endTrip(') && html.includes('function toggleSim('));
});

await test('Expanded Delhi NCR Metro lines route across Airport Express, Rapid Metro, Red, Violet, Pink, Green, Grey & Dhaula Kuan skywalk', () => {
  const airport = metro('IGI Airport T3', 'New Delhi', 'fast');
  assert.ok(airport && airport.legs[0].line === 'Orange', 'Airport Express route should work');

  const rapid = metro('Cyber City', 'Hauz Khas', 'fast');
  assert.ok(rapid && rapid.legs.some(l => l.line === 'Rapid') && rapid.legs.some(l => l.line === 'Yellow'), 'Rapid Metro -> Yellow interchange should work');

  const violet = metro('Kashmere Gate', 'Lajpat Nagar', 'fast');
  assert.ok(violet && violet.legs.some(l => l.line === 'Violet'), 'Violet Line route should work');

  const skywalk = metro('IGI Airport T3', 'Sarojini Nagar', 'fast');
  assert.ok(skywalk, 'Orange -> Pink skywalk route should exist');
  const swLeg = skywalk.legs.find(l => l.kind === 'xfer' && l.at === 'Dhaula Kuan' && l.to === 'Durgabai Deshmukh South Campus');
  assert.ok(swLeg && swLeg.mins === 10, 'Dhaula Kuan <-> Durgabai Deshmukh skywalk should be 10 min');

  const grey = metro('Najafgarh', 'Rajiv Chowk', 'fast');
  assert.ok(grey && grey.legs.some(l => l.line === 'Grey') && grey.legs.some(l => l.line === 'Blue'), 'Grey -> Blue route should work');

  const green = metro('Mundka', 'Kashmere Gate', 'fast');
  assert.ok(green && green.legs.some(l => l.line === 'Green'), 'Green Line route should work');
});

await test('POST /api/chat supports safest route, per-person split, Smart Card discount, Women\'s Coach & longWalkways', async () => {
  let r = await api('/api/chat', { method: 'POST', body: { text: 'from IGI Airport T3 to Connaught Place with 2 friends' } });
  assert.equal(r.status, 200);
  const metroOpt = r.json.options.find(o => o.womensCoach);
  assert.ok(metroOpt, 'Metro option should include womensCoach flag');
  assert.equal(metroOpt.pax, 3);
  assert.equal(metroOpt.perPerson, Math.round(metroOpt.cost / 3));
  assert.ok(metroOpt.smartCard && metroOpt.smartCard.perPax < metroOpt.tickets[0].fare, 'Smart Card discount should reduce metro fare');

  // Switch to safest route
  let rSafe = await api('/api/chat', { method: 'POST', body: { text: 'safest route', ctx: r.json.ctx } });
  assert.equal(rSafe.status, 200);
  assert.equal(rSafe.json.ctx.prefer, 'safe');
  assert.ok(rSafe.json.reply.some(x => /Safest/i.test(x)), 'Reply should mention Safest way');

  // Check long walkway metadata on Noida Sec 18 -> Pari Chowk
  let rAqua = await api('/api/chat', { method: 'POST', body: { text: 'from Noida Sector 18 to Pari Chowk' } });
  assert.equal(rAqua.status, 200);
  const aquaOpt = rAqua.json.options.find(o => o.longWalkways && o.longWalkways.length > 0);
  assert.ok(aquaOpt, 'Blue->Aqua route should flag longWalkways');
});

await test('Frontend includes Women\'s Coach, Smart Card, Per-Person Split, Safest chip & Navigation Share ETA', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('id="navShareBtn"'), 'Navigation HUD should include Share ETA button');
  assert.ok(html.includes('data-mod="safest route"'), 'Safest modification chip should exist');
  assert.ok(html.includes('DMRC Smart Card / NCMC'), 'Smart Card discount row should exist in breakdown');
  assert.ok(html.includes('DMRC 155370'), 'Women safety helplines should exist in breakdown');
});

await test('RAG retrieveKnowledge() retrieves accurate Delhi NCR transit chunks', () => {
  const w = retrieveKnowledge('where is the women coach and emergency helpline?');
  assert.ok(w.length >= 1 && w[0].id === 'womens_coach_safety');
  const a = retrieveKnowledge('Airport Express to IGI T3 luggage limit');
  assert.ok(a.some(c => c.id === 'airport_express'));
  const u = retrieveKnowledge('nearest metro to Amity University Noida');
  assert.ok(u.some(c => c.id === 'universities_colleges'));
});

await test('POST /api/chat answers RAG questions & edits previous replies on follow-up ("make it shorter", "bullets")', async () => {
  const r1 = await api('/api/chat', { method: 'POST', body: { text: 'Tell me about the women coach and helplines' } });
  assert.equal(r1.status, 200);
  assert.match(r1.json.reply[0], /155370/);

  const hist = [
    { role: 'user', text: 'Tell me about the women coach and helplines' },
    { role: 'assistant', text: r1.json.reply.join(' ') }
  ];
  const rShort = await api('/api/chat', { method: 'POST', body: { text: 'make that shorter in 1 line', history: hist } });
  assert.equal(rShort.status, 200);
  assert.ok(rShort.json.reply[0].length < r1.json.reply[0].length, 'Follow-up edit should shorten previous reply');

  const rBullets = await api('/api/chat', { method: 'POST', body: { text: 'rewrite as bullet points', history: hist } });
  assert.equal(rBullets.status, 200);
  assert.ok(rBullets.json.reply[0].includes('• '), 'Follow-up edit should format as bullets');
});

await test('Frontend sends multi-turn chatHistory to /api/chat', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('const chatHistory = []') && html.includes('history: chatHistory.slice(-10)'));
});

await test('uberLink() encodes pickup/dropoff coordinates, names, and UBER_CLIENT_ID / UBER_API_KEY', () => {
  const prevCid = process.env.UBER_CLIENT_ID;
  const prevKey = process.env.UBER_API_KEY;
  try {
    process.env.UBER_CLIENT_ID = 'test_uber_key_123';
    const url = uberLink([28.5435, 77.2066], [28.4950, 77.0890], 'Cyber Hub, Gurugram', 'Hauz Khas Metro Station');
    const u = new URL(url);
    assert.equal(u.hostname, 'm.uber.com');
    assert.equal(u.searchParams.get('action'), 'setPickup');
    assert.equal(u.searchParams.get('client_id'), 'test_uber_key_123');
    assert.equal(u.searchParams.get('pickup[latitude]'), '28.5435');
    assert.equal(u.searchParams.get('pickup[longitude]'), '77.2066');
    assert.equal(u.searchParams.get('pickup[nickname]'), 'Hauz Khas Metro Station');
    assert.equal(u.searchParams.get('dropoff[latitude]'), '28.495');
    assert.equal(u.searchParams.get('dropoff[longitude]'), '77.089');
    assert.equal(u.searchParams.get('dropoff[nickname]'), 'Cyber Hub, Gurugram');
  } finally {
    if (prevCid === undefined) delete process.env.UBER_CLIENT_ID; else process.env.UBER_CLIENT_ID = prevCid;
    if (prevKey === undefined) delete process.env.UBER_API_KEY; else process.env.UBER_API_KEY = prevKey;
  }
});

await test('POST /api/chat marks Uber cab option as directUber and UI wires Start Ride in Uber', async () => {
  const r = await api('/api/chat', { method: 'POST', body: { text: 'from Hauz Khas to Cyber Hub' } });
  assert.equal(r.status, 200);
  const uberOpt = r.json.options.find(o => o.directUber === true);
  assert.ok(uberOpt, 'Uber door-to-door option must have directUber: true');
  assert.match(uberOpt.uber, /m\.uber\.com\/ul\/\?action=setPickup/);
  assert.match(uberOpt.uber, /pickup%5Bnickname%5D=/);
  assert.match(uberOpt.uber, /dropoff%5Bnickname%5D=/);

  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(html.includes('data-act="uber"') && html.includes('function openUberRide(o)'));
});

await test('parseGoogleMapsUrl() extracts exact pin coords (!3d/!4d, ?q=, @lat,lng) and place name', () => {
  const u1 = parseGoogleMapsUrl('https://www.google.com/maps/place/DLF+CyberHub/@28.4950,77.0890,17z/data=!3m1!4b1!4m6!3m5!1s0x0!8m2!3d28.495123!4d77.089456');
  assert.deepEqual(u1.ll, [28.495123, 77.089456]);
  assert.equal(u1.name, 'DLF CyberHub');

  const u2 = parseGoogleMapsUrl('https://maps.google.com/?q=28.5442,77.3337');
  assert.deepEqual(u2.ll, [28.5442, 77.3337]);

  const u3 = parseGoogleMapsUrl('https://www.google.com/maps/@28.6315,77.2167,16z');
  assert.deepEqual(u3.ll, [28.6315, 77.2167]);
});

await test('POST /api/chat supports pasted Google Maps URLs, exact fromLL/toLL pins & /api/reverse', async () => {
  // Pasted Google Maps URL as destination
  const rUrl = await api('/api/chat', {
    method: 'POST',
    body: { text: 'from Hauz Khas to https://maps.google.com/?q=28.533963,77.363770' }
  });
  assert.equal(rUrl.status, 200);
  assert.ok(rUrl.json.options && rUrl.json.options.length >= 2);
  assert.deepEqual(rUrl.json.options[0].destLL, [28.533963, 77.36377]);

  // Exact fromLL / toLL from autocomplete or map pin-drop
  const rPin = await api('/api/chat', {
    method: 'POST',
    body: {
      text: 'from Gate 2, Tower B to Exact Building',
      fromLL: [28.5411, 77.2055],
      toLL: [28.5712, 77.3255]
    }
  });
  assert.equal(rPin.status, 200);
  assert.deepEqual(rPin.json.options[0].originLL, [28.5411, 77.2055]);
  assert.deepEqual(rPin.json.options[0].destLL, [28.5712, 77.3255]);

  // Reverse geocode endpoint
  const rev = await api('/api/reverse?lat=28.5435&lng=77.2066');
  assert.equal(rev.status, 200);
  assert.deepEqual(rev.json.ll, [28.5435, 77.2066]);

  const badRev = await api('/api/reverse?lat=999&lng=77');
  assert.equal(badRev.status, 400);
});

await test('Frontend wires Map Pin-Picker, exact autocomplete data-lat/lng, and A/B pins', () => {
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['btnPickFrom', 'btnPickTo', 'pinBanner', 'pinCancel']) {
    assert.ok(html.includes(`id="${id}"`), `Missing element #${id}`);
  }
  assert.ok(html.includes('data-lat=') && html.includes('pickedFromLL') && html.includes('pin-a') && html.includes('pin-b'));
});

server.close();
db.close();

console.log(`\n========================================`);
console.log(`Test Summary: ${passed} passed, ${failed} failed`);
console.log(`========================================\n`);
if (failed > 0) process.exit(1);
