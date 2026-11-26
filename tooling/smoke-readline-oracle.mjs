// Compare the actual patched Dusk line discipline against recorded Bash PTY input.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {patchDuskShell} from './patch-dusk-shell.mjs';
import {patchDuskBackend} from './patch-dusk-backend.mjs';

const fixture = JSON.parse(readFileSync(new URL('./readline/bash-5.2-oracle.json', import.meta.url)));
const src = patchDuskShell(patchDuskBackend(readFileSync(new URL('../node_modules/@nightnetwork/dusk/lib/duskjs.js', import.meta.url), 'utf8')).patched).patched;
const from = src.indexOf('class LineDiscipline {');
const to = src.indexOf('const createPtyManager =', from);
assert.ok(from >= 0 && to > from);
const needle = 'const discipline = new LineDiscipline();';
const ptySource = src.slice(from,to);
assert.equal(ptySource.split(needle).length, 2);
const createPty = new Function('__publicField', ptySource.replace(needle, needle + ' hooks.onDiscipline(discipline);') + '\nreturn createPty;')((obj,key,value)=>{obj[key]=value;});
let stateMatches = 0, byteMatches = 0;
const transcripts=[];
for (const entry of fixture.cases) {
  let discipline, output = '', screens = [];
  const pty = createPty(1, {}, {onDiscipline: d => discipline = d, onSlaveStdin() {}, onSignal() {}});
  pty.onMasterData(b => output += new TextDecoder().decode(b));
  pty.setPrompt('P> ', fixture.history, 1000);
  for (const chunk of entry.chunks) {
    output = '';
    pty.masterWrite(new TextEncoder().encode(chunk));
    if (chunk === '\x1b') await new Promise(resolve => setTimeout(resolve, 120));
    screens.push(output);
  }
  transcripts.push({name:entry.name,reference:entry.screen,actual:screens});
  const actual = [discipline.buffer, discipline.cursor];
  const expected = [entry.line, entry.point];
  const state = JSON.stringify(actual) === JSON.stringify(expected);
  const bytes = JSON.stringify(screens) === JSON.stringify(entry.screen);
  stateMatches += Number(state); byteMatches += Number(bytes);
  if (!state) console.error(entry.name, 'actual', JSON.stringify(actual), 'expected', JSON.stringify(expected));
  if (!bytes) console.error(entry.name, 'PTY byte mismatch');
}
console.log('Bash oracle: final buffer/point ' + stateMatches + '/' + fixture.cases.length + ', exact PTY chunks ' + byteMatches + '/' + fixture.cases.length);
if (process.argv[2]) writeFileSync(process.argv[2],JSON.stringify(transcripts));
assert.equal(stateMatches, fixture.cases.length);
assert.equal(byteMatches, fixture.cases.length);
