'use strict';

// Enkel lint uten avhengigheter: syntakssjekk av all JavaScript, gyldig JSON,
// like nøkler i språkfilene, og at app.json er i takt med generatoren.

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..');
const SKIP = new Set(['node_modules', '.git', '.homeybuild', 'private']);
const problems = [];

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const files = walk(root);
for (const file of files.filter((f) => f.endsWith('.js'))) {
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (err) {
    problems.push(`${path.relative(root, file)}: ${String(err.stderr).split('\n').slice(0, 4).join(' ')}`);
  }
}
for (const file of files.filter((f) => f.endsWith('.json'))) {
  try {
    JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    problems.push(`${path.relative(root, file)}: ${err.message}`);
  }
}

function keys(obj, prefix = '') {
  return Object.entries(obj).flatMap(([k, v]) => (v && typeof v === 'object' ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}`]));
}
const en = keys(JSON.parse(fs.readFileSync(path.join(root, 'locales/en.json'), 'utf8')));
const no = keys(JSON.parse(fs.readFileSync(path.join(root, 'locales/no.json'), 'utf8')));
for (const key of en) if (!no.includes(key)) problems.push(`locales/no.json mangler ${key}`);
for (const key of no) if (!en.includes(key)) problems.push(`locales/en.json mangler ${key}`);

// Alle nøkler som brukes i visningene og koden, må finnes.
const used = new Set();
for (const file of files.filter((f) => /\.(js|html)$/.test(f) && !f.includes(`${path.sep}tools${path.sep}`) && !f.includes(`${path.sep}test${path.sep}`))) {
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/(?:__\(\s*|\btr\(\s*|\blookup\(\s*|data-i18n(?:-[a-z]+)?=)["']([a-z0-9_.]+)["']/g)) used.add(match[1]);
}
for (const key of used) {
  // Nøkler som ender på punktum eller understrek er en forstavelse til et oppslag som bygges ved kjøring.
  if (/[._]$/.test(key)) {
    if (!en.some((k) => k.startsWith(key))) problems.push(`Ingen oversettelser begynner med: ${key}`);
  } else if (!en.includes(key)) problems.push(`Oversettelse mangler: ${key}`);
}

const before = fs.readFileSync(path.join(root, 'app.json'), 'utf8');
execFileSync(process.execPath, [path.join(__dirname, 'build-manifest.js')], { stdio: 'pipe' });
if (fs.readFileSync(path.join(root, 'app.json'), 'utf8') !== before) problems.push('app.json var ikke i takt med tools/build-manifest.js (nå regenerert)');

// Tankestrek skal ikke forekomme i tekst som vises til brukere.
for (const file of ['app.json', 'locales/en.json', 'locales/no.json']) {
  if (/[\u2013\u2014]/.test(fs.readFileSync(path.join(root, file), 'utf8'))) problems.push(`${file}: inneholder tankestrek`);
}

if (problems.length > 0) {
  console.error(problems.join('\n'));
  process.exit(1);
}
console.log(`Lint OK (${files.filter((f) => f.endsWith('.js')).length} JS, ${en.length} translation keys, ${used.size} in use)`);
