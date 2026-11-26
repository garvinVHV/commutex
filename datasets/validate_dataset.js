import fs from 'node:fs';
import assert from 'node:assert/strict';

const kb = JSON.parse(fs.readFileSync(new URL('./ncr_transit_kb.json', import.meta.url), 'utf8'));
assert.ok(Array.isArray(kb) && kb.length >= 10, 'KB should contain at least 10 structured chunks');
for (const c of kb) {
  assert.ok(c.id && c.topic && Array.isArray(c.tags) && c.text.length > 40, `Invalid KB chunk: ${c.id}`);
}

const lines = fs.readFileSync(new URL('./commutex_finetune.jsonl', import.meta.url), 'utf8').trim().split(/\r?\n/);
assert.ok(lines.length >= 100, `Expected >= 100 training examples, got ${lines.length}`);

const intents = { route: 0, chat: 0, alarm: 0 };
let multiTurn = 0;

for (let i = 0; i < lines.length; i++) {
  const row = JSON.parse(lines[i]);
  assert.ok(Array.isArray(row.messages) && row.messages.length >= 3, `Line ${i + 1}: invalid messages array`);
  assert.equal(row.messages[0].role, 'system', `Line ${i + 1}: must start with system message`);
  const last = row.messages[row.messages.length - 1];
  assert.equal(last.role, 'assistant', `Line ${i + 1}: must end with assistant message`);
  const parsed = JSON.parse(last.content);
  assert.ok(['route', 'chat', 'alarm'].includes(parsed.intent), `Line ${i + 1}: invalid intent ${parsed.intent}`);
  intents[parsed.intent]++;
  if (row.messages.length > 3) multiTurn++;
}

console.log(`Dataset OK: ${kb.length} RAG KB chunks, ${lines.length} JSONL examples (route=${intents.route}, chat=${intents.chat}, alarm=${intents.alarm}, multi-turn=${multiTurn})`);
