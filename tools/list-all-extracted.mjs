import { readdirSync } from 'node:fs';
import path from 'node:path';

const extractDir = path.resolve('qunda/download/extracted_apk_verify');
function walk(dir, indent = '') {
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      console.log(indent + (entry.isDirectory() ? '[DIR] ' : '[FILE] ') + entry.name);
      if (entry.isDirectory() && indent.length < 10) walk(full, indent + '  ');
    }
  } catch {}
}
walk(extractDir);
