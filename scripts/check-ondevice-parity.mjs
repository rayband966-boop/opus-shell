#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const aDir = path.join(root, 'ios', 'OpusShell');
const bDir = path.join(root, 'ios', 'phone-src');

const re = /^ondevice-.*\.js$/;
const aFiles = fs.readdirSync(aDir).filter((f) => re.test(f)).sort();
const bFiles = fs.readdirSync(bDir).filter((f) => re.test(f)).sort();

let ok = true;
const all = new Set([...aFiles, ...bFiles]);
for (const f of [...all].sort()) {
  const pa = path.join(aDir, f);
  const pb = path.join(bDir, f);
  if (!fs.existsSync(pa)) { console.error(`MISSING in ios/OpusShell: ${f}`); ok = false; continue; }
  if (!fs.existsSync(pb)) { console.error(`MISSING in ios/phone-src: ${f}`); ok = false; continue; }
  const ha = crypto.createHash('sha256').update(fs.readFileSync(pa)).digest('hex');
  const hb = crypto.createHash('sha256').update(fs.readFileSync(pb)).digest('hex');
  if (ha !== hb) {
    console.error(`DIFFER: ${f}`);
    console.error(`  ios/OpusShell:  ${ha}`);
    console.error(`  ios/phone-src:  ${hb}`);
    ok = false;
  } else {
    console.log(`OK  ${f}  ${ha}`);
  }
}

if (!ok) {
  console.error('On-device parity check FAILED');
  process.exit(1);
}
console.log(`On-device parity check passed (${aFiles.length} files).`);
