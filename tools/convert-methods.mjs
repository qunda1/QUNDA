import { readFileSync, writeFileSync } from 'node:fs';

const filePath = 'qunda/app/ui/compose-sheet.js';
let code = readFileSync(filePath, 'utf8');

code = code.replace(/\bthis\.#/g, 'this.');
code = code.replace(/\basync\s+#([a-zA-Z0-9_]+)\s*\(/g, (match, name) => `async ${name}(`);
code = code.replace(/^([ \t]*)#([a-zA-Z0-9_]+)\s*\(/gm, (match, indent, name) => `${indent}${name}(`);

writeFileSync(filePath, code);
console.log('Converted private methods to public methods successfully.');
