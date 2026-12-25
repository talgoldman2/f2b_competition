import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { openDb } from './db.js';
import { createReader } from './reader.js';

const root = fileURLToPath(new URL('..', import.meta.url));
if (existsSync(join(root, '.env'))) process.loadEnvFile(join(root, '.env'));
if (!process.env.ANTHROPIC_API_KEY) delete process.env.ANTHROPIC_API_KEY; // an empty line in .env means "not set"

const dataDir = process.env.DATA_DIR || join(root, 'data');
const db = openDb(join(dataDir, 'f2b.sqlite'));

function adminPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  const file = join(dataDir, 'admin-password.txt');
  if (!existsSync(file)) writeFileSync(file, `${randomBytes(6).toString('base64url')}\n`, { mode: 0o600 });
  console.log(`Admin password: see ${file}`);
  return readFileSync(file, 'utf8').trim();
}

const port = Number(process.env.PORT) || 3000;
const app = createApp({
  db,
  adminPassword: adminPassword(),
  readPage: createReader(),
  trustProxy: Number(process.env.TRUST_PROXY) || 0,
});
app.listen(port, (err) => {
  if (err) throw err;
  console.log(`F2B scoring is running:\n  This computer: http://localhost:${port}`);
  for (const net of Object.values(networkInterfaces()).flat()) {
    if (net.family === 'IPv4' && !net.internal) console.log(`  Phones on the same Wi-Fi: http://${net.address}:${port}`);
  }
});
