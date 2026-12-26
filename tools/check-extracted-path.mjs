import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

function walk(dir) {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name === 'compose-sheet.js') {
        console.log('FOUND AT:', full, createHash('sha256').update(readFileSync(full)).digest('hex'));
      }
    }
  } catch {}
}
walk(path.resolve('qunda/download/extracted_apk_verify'));
