import fs from 'node:fs';

// Load .env using Node 22+'s built-in process.loadEnvFile, with a lightweight fallback for older Node versions.
if (typeof process.loadEnvFile === 'function') {
  try { process.loadEnvFile(); } catch {}
} else if (fs.existsSync('.env')) {
  try {
    const raw = fs.readFileSync('.env', 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!(key in process.env)) process.env[key] = val;
    }
  } catch {}
}