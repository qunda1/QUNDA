import { readdirSync } from 'node:fs';
import path from 'node:path';

const extractDir = path.resolve('qunda/download/extracted_apk');
function walk(dir) {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.includes('compose-sheet')) {
        console.log('FOUND:', full);
      }
    }
  } catch {}
}
walk(extractDir);
