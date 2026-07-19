// scripts/build.js
// Validates every widget definition in widgets/ against the LIVE CP registry
// (cp.padi.io) and builds the publishable catalog in dist/:
//   dist/index.json      — the catalog the Arete Widget app fetches
//   dist/widgets/*.yaml  — the definition files themselves
//
// Any invalid definition FAILS the build (non-zero exit) — an unregistered CP,
// a wrong-direction write, or a bad bind never reaches the published library.
// Run locally with `npm run build`; CI runs it on every PR and on main.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import yaml from 'js-yaml';
import { validateDefinition } from '../lib/widget-spec.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'widgets');
const DIST = path.join(ROOT, 'dist');

const profileCache = new Map();
async function fetchProfile(name) {
  if (profileCache.has(name)) return profileCache.get(name);
  try {
    const res = await fetch('https://cp.padi.io/profiles/' + encodeURIComponent(name), {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    const json = res.ok ? await res.json() : null;
    profileCache.set(name, json);
    return json;
  } catch (e) {
    console.error(`  !! registry fetch failed for "${name}": ${e.message || e}`);
    profileCache.set(name, null);
    return null;
  }
}

const files = fs.readdirSync(SRC).filter((f) => /\.ya?ml$/i.test(f)).sort();
if (!files.length) {
  console.error('No widget definitions found in widgets/.');
  process.exit(1);
}

const widgets = [];
const seen = new Set();
let failed = 0;

for (const file of files) {
  const text = fs.readFileSync(path.join(SRC, file), 'utf8');
  let raw;
  try {
    raw = yaml.load(text);
  } catch (e) {
    console.error(`✗ ${file}: YAML parse error — ${e.message || e}`);
    failed++;
    continue;
  }
  const profiles = {};
  const wanted = new Set(
    (Array.isArray(raw?.capabilities) ? raw.capabilities : [])
      .map((c) => c && c.profile)
      .filter(Boolean)
  );
  for (const name of wanted) profiles[name] = await fetchProfile(name);

  const res = validateDefinition(raw, profiles);
  if (!res.ok) {
    console.error(`✗ ${file}:`);
    for (const err of res.errors) console.error(`    - ${err}`);
    failed++;
    continue;
  }
  if (seen.has(res.model.id)) {
    console.error(`✗ ${file}: duplicate widget id "${res.model.id}".`);
    failed++;
    continue;
  }
  seen.add(res.model.id);
  console.log(`✓ ${file} — ${res.model.id} (${res.model.capabilities.map((c) => `${c.role} of ${c.profile}`).join(', ')})`);
  widgets.push({
    id: res.model.id,
    file: 'widgets/' + file,
    title: res.model.title,
    description: res.model.description,
    capabilities: res.model.capabilities.map((c) => ({ profile: c.profile, role: c.role })),
    hasBehavior: res.model.behavior.rules.length > 0,
    sha256: crypto.createHash('sha256').update(text).digest('hex'),
  });
}

if (failed) {
  console.error(`\n${failed} definition(s) failed validation — refusing to build the catalog.`);
  process.exit(1);
}

fs.rmSync(DIST, { recursive: true, force: true });
fs.mkdirSync(path.join(DIST, 'widgets'), { recursive: true });
for (const file of files) fs.copyFileSync(path.join(SRC, file), path.join(DIST, 'widgets', file));
fs.writeFileSync(
  path.join(DIST, 'index.json'),
  JSON.stringify({ catalog: 'arete-widget-library', version: 1, generated: new Date().toISOString(), widgets }, null, 2)
);
// A tiny human landing page for anyone who opens the catalog URL in a browser.
fs.writeFileSync(
  path.join(DIST, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>Arete Widget Library</title>
<body style="font-family:system-ui;max-width:640px;margin:40px auto;line-height:1.6">
<h1>Arete Widget Library</h1>
<p>This is the machine-readable catalog the
<a href="https://github.com/project-arete/arete-widget">Arete Widget</a> app fetches.
Browse <a href="index.json">index.json</a>, or contribute widgets at
<a href="https://github.com/project-arete/widget-library">project-arete/widget-library</a>.</p>
<ul>${widgets.map((w) => `<li><a href="${w.file}">${w.title}</a> — ${w.description}</li>`).join('\n')}</ul>
</body>`
);
console.log(`\n✅ Catalog built: ${widgets.length} widgets → dist/`);
