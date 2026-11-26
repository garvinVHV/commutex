import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const G = process.env.GEMINI_API_KEY;
const O = process.env.OPENAI_API_KEY;
export const llmName = G ? 'Gemini' : O ? 'OpenAI' : null;

// Load structured Delhi NCR RAG knowledge base (with fallback to knowledge.txt)
let KB_CHUNKS = [];
try {
  const kbJsonPath = path.join(__dirname, 'datasets', 'ncr_transit_kb.json');
  if (fs.existsSync(kbJsonPath)) {
    KB_CHUNKS = JSON.parse(fs.readFileSync(kbJsonPath, 'utf8'));
  }
} catch {}
const RAW_KB = fs.existsSync(path.join(__dirname, 'knowledge.txt'))
  ? fs.readFileSync(path.join(__dirname, 'knowledge.txt'), 'utf8').slice(0, 20000)
  : '';

const STOPWORDS = new Set(['the', 'is', 'at', 'in', 'to', 'for', 'of', 'on', 'a', 'an', 'and', 'or', 'how', 'what', 'where', 'when', 'can', 'i', 'me', 'my', 'do', 'does', 'are', 'from', 'with', 'about', 'please', 'tell', 'give', 'show']);

function tokenize(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u0900-\u0d7f\s-]/g, ' ')
    .split(/\s+/)
    .filter(w => w.length >= 2 && !STOPWORDS.has(w));
}

// Fast local RAG retriever: ranks Delhi NCR transit KB chunks by tag, topic, and keyword overlap
export function retrieveKnowledge(query, ctx = null, topK = 5) {
  if (!KB_CHUNKS.length) return [];
  const qStr = [query, ctx?.from, ctx?.to].filter(Boolean).join(' ');
  const qLower = qStr.toLowerCase();
  const tokens = [...new Set(tokenize(qStr))];
  if (!tokens.length) return KB_CHUNKS.slice(0, Math.min(2, topK));

  const scored = KB_CHUNKS.map(chunk => {
    let score = 0;
    const topicLower = chunk.topic.toLowerCase();
    const textLower = chunk.text.toLowerCase();
    for (const tag of (chunk.tags || [])) {
      const tl = tag.toLowerCase();
      if (qLower.includes(tl)) score += tl.includes(' ') ? 7 : 5;
    }
    for (const tok of tokens) {
      if (topicLower.includes(tok)) score += 3;
      if (textLower.includes(tok)) score += 1.5;
    }
    return { chunk, score };
  }).filter(x => x.score >= 2.5).sort((a, b) => b.score - a.score);

  return scored.slice(0, topK).map(x => x.chunk);
}

export const LANG_SPECS = {
  'en-IN': { name: 'English (Indian)', script: 'Latin' },
  'hi-IN': { name: 'Hindi', script: 'Devanagari' },
  'pa-IN': { name: 'Punjabi', script: 'Gurmukhi' },
  'mr-IN': { name: 'Marathi', script: 'Devanagari' },
  'gu-IN': { name: 'Gujarati', script: 'Gujarati' },
  'bn-IN': { name: 'Bengali', script: 'Bengali' },
  'ta-IN': { name: 'Tamil', script: 'Tamil' },
  'te-IN': { name: 'Telugu', script: 'Telugu' },
  'kn-IN': { name: 'Kannada', script: 'Kannada' },
  'ml-IN': { name: 'Malayalam', script: 'Malayalam' },
  'ur-IN': { name: 'Urdu', script: 'Perso-Arabic' }
};

// Scrub any personal-looking data before sending to the model.
// Keep only place names and trip modifiers – no GPS coords, no device IDs, no raw timestamps.
export function redact(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (['pax', 'from', 'to', 'prefer', 'dlText'].includes(k) && v != null) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function sanitizeHistory(history) {
  if (!Array.isArray(history)) return [];
  return history
    .filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.text === 'string' && m.text.trim())
    .slice(-10)
    .map(m => ({ role: m.role, text: m.text.trim().slice(0, 600) }));
}

export function extractJson(raw) {
  if (!raw || typeof raw !== 'string') throw new Error('empty response from model');
  let clean = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  const fst = clean.indexOf('{'), lst = clean.lastIndexOf('}');
  if (fst !== -1 && lst !== -1 && lst >= fst) clean = clean.slice(fst, lst + 1);
  return JSON.parse(clean);
}

async function ask(sys, text, img, ms = 12000, history = []) {
  if (!G && !O) throw new Error('No AI API key configured');
  const post = async (u, h, b) => {
    const res = await fetch(u, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...h },
      body: JSON.stringify(b),
      signal: AbortSignal.timeout(ms)
    });
    const body = await res.text();
    let parsed;
    try { parsed = JSON.parse(body); } catch {
      throw new Error(`HTTP ${res.status}: non-JSON response`);
    }
    if (!res.ok && !parsed.error) throw new Error(`HTTP ${res.status}`);
    return parsed;
  };

  const cleanHist = sanitizeHistory(history);
  let j, raw;
  if (G) {
    const contents = cleanHist.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.text }]
    }));
    const parts = [{ text }];
    if (img) parts.unshift({ inline_data: { mime_type: img.mime, data: img.b64 } });
    contents.push({ role: 'user', parts });

    const modelsToTry = [...new Set([
      process.env.GEMINI_MODEL,
      'gemini-3.1-flash-lite',
      'gemini-3.5-flash-lite',
      'gemini-3.8-flash',
      'gemini-flash-latest'
    ].filter(Boolean))];
    let lastErr = null;
    for (const m of modelsToTry) {
      try {
        j = await post(
          `https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent`,
          { 'x-goog-api-key': G },
          {
            systemInstruction: { parts: [{ text: sys }] },
            contents,
            generationConfig: { responseMimeType: 'application/json' }
          }
        );
        if (j.error) throw new Error(j.error.message || 'Gemini API error');
        raw = j.candidates?.[0]?.content?.parts?.filter(p => !p.thought).map(p => p.text).join('');
        if (raw) break;
      } catch (err) {
        lastErr = err;
      }
    }
    if (!raw && lastErr) throw lastErr;
  } else {
    const content = img
      ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.b64}` } }]
      : text;
    const messages = [
      { role: 'system', content: sys },
      ...cleanHist.map(m => ({ role: m.role, content: m.text })),
      { role: 'user', content }
    ];
    j = await post(
      'https://api.openai.com/v1/chat/completions',
      { Authorization: `Bearer ${O}` },
      {
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        response_format: { type: 'json_object' },
        messages
      }
    );
    if (j.error) throw new Error(j.error.message || 'OpenAI API error');
    raw = j.choices?.[0]?.message?.content;
  }

  return extractJson(raw);
}

// Shape sent to the model – non-personal trip context + RAG facts + multi-turn follow-up editing rules
const system = (text, ctx, now, live, lang = 'en-IN') => {
  const target = LANG_SPECS[lang] || LANG_SPECS['en-IN'];
  const safeCtx = redact(ctx);
  const prevTrip = safeCtx?.to
    ? JSON.stringify({
        from: safeCtx.from,
        to: safeCtx.to,
        prefer: safeCtx.prefer || 'cheapest',
        deadline: safeCtx.dlText || null
      })
    : 'none';

  const ragHits = retrieveKnowledge(text, safeCtx, 5);
  const groundedFacts = ragHits.length
    ? ragHits.map(c => `[${c.topic}] ${c.text}`).join('\n')
    : RAW_KB.slice(0, 3500);

  return `You are the multilingual transit assistant and parser for CommuteX, a Delhi NCR commute copilot (metro, auto, cab, bike taxi).

CRITICAL MULTILINGUAL INSTRUCTION:
The user has chosen interface language: ${target.name} (${target.script} script).
Generate your conversational "reply" in ${target.name} (${target.script} script) UNLESS the user explicitly asks you to translate or rewrite a response in another specific language (always honor explicit user language/format requests!).
Keep metro station names, sectors, and landmark names recognizable.

FOLLOW-UP & RESPONSE EDITING (NO HARD BLOCKS):
You receive the recent conversation history. Always allow the user to freely edit, shorten, expand, reformat (bullets, 1-liner, detailed steps), translate, correct, or follow up on ANY previous response or active trip without refusing or resetting context.

Current date and time in India: ${now}. Live conditions: ${live}.
Active trip in this chat: ${prevTrip}.
People travelling so far (including the user): ${safeCtx?.pax ?? 1}.

Reply with JSON only, in this exact shape:
{"intent":"route"|"chat"|"alarm","from":string|null,"to":string|null,"deadline":"HH:MM" (24h IST) or null,"clear_deadline":boolean,"prefer":"cheapest"|"fastest"|"safest"|null,"swap":boolean,"reply":string|null,"title":string|null,"event_time":"YYYY-MM-DDTHH:MM" in IST or null,"dest":string|null,"lead_min":number|null,"passengers":number|null}

Rules:
- intent "route": the user wants to travel OR wants to modify the active trip (change origin, change destination, swap/return trip, change preference to fastest/cheapest/safest, add/change/remove deadline, or change number of passengers).
  - Put places in from/to as short searchable names, e.g. "Gurugram Worldmark", "Skymark One Noida", "Sector 101 Noida". Use "my location" if they start from where they are.
  - When modifying an active trip:
    - If they only change destination, keep "from" from the active trip and update "to".
    - If they only change origin, update "from" and keep "to" from the active trip.
    - If they ask for a return trip / swap / reverse, set "swap": true.
    - If they only add/change a deadline, preference ("fastest"/"cheapest"/"safest"), or passengers, keep from/to from the active trip.
    - If they say "no deadline" / "remove deadline" / "anytime", set "clear_deadline": true and keep from/to from the active trip.
    - Set "prefer" to "fastest", "cheapest", or "safest" ONLY when the user expresses a preference in this message; otherwise null.
- intent "alarm": an alarm or reminder for an event or class. Fill title, event_time (resolve tomorrow or weekdays from the current date), dest (where, if stated) and lead_min only if they gave explicit minutes before.
- passengers: TOTAL people travelling including the user, ONLY when stated/changed ("with a friend"=2, "we are 4"=4, "just me"/"solo"=1). Otherwise null.
- Bike taxis carry one rider, so never suggest a bike taxi for a group.
- intent "chat": use this for conversational requests, NCR transit questions, safety/women's coach/fare-rule questions, or editing/rewriting/translating your previous reply. Ground factual answers in the Delhi NCR Knowledge Base below.

Relevant Delhi NCR Knowledge Base:
${groundedFacts}`;
};

export async function understand(text, ctx, now, live, lang = 'en-IN', history = []) {
  if (!llmName || process.env.NODE_ENV === 'test') return null;
  try {
    return await ask(system(text, ctx, now, live, lang), text, null, 12000, history);
  } catch (e) {
    console.warn('AI call failed, using built-in parser:', e.message);
    return null;
  }
}

export async function localizeBullets(bullets, lang = 'en-IN') {
  if (!bullets || !bullets.length || lang === 'en-IN' || !llmName || process.env.NODE_ENV === 'test') return bullets;
  const target = LANG_SPECS[lang];
  if (!target) return bullets;
  try {
    const sys = `You are the transit advice localizer for CommuteX Delhi NCR.
Translate and adapt the given route summary bullet points into ${target.name} (${target.script} script).
Keep fares in ₹, time durations (e.g. 42 min, 10:15 AM), and station/line names accurate.
Return JSON only: {"bullets": [string]}`;
    const res = await ask(sys, JSON.stringify({ bullets }), null, 7000);
    if (Array.isArray(res?.bullets) && res.bullets.length) return res.bullets;
  } catch (e) {
    console.warn('localizeBullets fallback:', e.message);
  }
  return bullets;
}

export const readTimetable = (b64, mime) => ask(
  'You read class or event timetable images. Return JSON only: {"events":[{"title":string,"day":"Monday" to "Sunday","time":"HH:MM" (24h start time),"place":string|null}]}. Include every distinct weekly slot; skip breaks.',
  'Extract the timetable.',
  { b64, mime },
  45000
);
