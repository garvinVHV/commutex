// Test-only ESM loader that shims `node:sqlite` via Python's real sqlite3 when running tests on Node < 22.
// On Node 22.13+, native `node:sqlite` is used directly without needing this loader.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'node:sqlite') {
    return { url: 'commutex-sqlite-shim://sqlite', shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === 'commutex-sqlite-shim://sqlite') {
    return {
      format: 'module',
      shortCircuit: true,
      source: `
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PY = \`
import json, sqlite3, sys
req = json.loads(sys.stdin.read())
conn = sqlite3.connect(req['path'])
conn.row_factory = sqlite3.Row
cur = conn.cursor()
op = req['op']
if op == 'exec':
    cur.executescript(req['sql'])
    conn.commit()
    out = {'ok': True}
elif op == 'run':
    cur.execute(req['sql'], req['params'])
    conn.commit()
    out = {'lastInsertRowid': cur.lastrowid, 'changes': cur.rowcount}
elif op == 'get':
    row = cur.execute(req['sql'], req['params']).fetchone()
    out = {'row': dict(row) if row is not None else None}
elif op == 'all':
    rows = cur.execute(req['sql'], req['params']).fetchall()
    out = {'rows': [dict(r) for r in rows]}
conn.close()
print(json.dumps(out))
\`;

export class DatabaseSync {
  constructor(dbPath) {
    if (dbPath === ':memory:') {
      this._tmp = true;
      this.dbPath = path.join(os.tmpdir(), 'commutex_test_' + process.pid + '_' + Math.random().toString(36).slice(2) + '.db');
    } else {
      this._tmp = false;
      this.dbPath = dbPath;
    }
  }
  _call(payload) {
    const out = execFileSync('python3', ['-c', PY], {
      input: JSON.stringify({ path: this.dbPath, ...payload }),
      encoding: 'utf8'
    });
    return JSON.parse(out);
  }
  exec(sql) { this._call({ op: 'exec', sql }); }
  prepare(sql) {
    return {
      run: (...params) => this._call({ op: 'run', sql, params }),
      get: (...params) => this._call({ op: 'get', sql, params }).row ?? undefined,
      all: (...params) => this._call({ op: 'all', sql, params }).rows
    };
  }
  close() {
    if (this._tmp && fs.existsSync(this.dbPath)) {
      try { fs.unlinkSync(this.dbPath); } catch {}
    }
  }
}
`
    };
  }
  return nextLoad(url, context);
}
