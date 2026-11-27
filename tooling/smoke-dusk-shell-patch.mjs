// Exercise the actual patched vendor PTY, not a second editor implementation.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
import vm from 'node:vm';
import {BIND} from './readline/bind.mjs';
import {patchDuskShell} from './patch-dusk-shell.mjs';
import {patchDuskBackend} from './patch-dusk-backend.mjs';
const src = patchDuskShell(patchDuskBackend(readFileSync(new URL('../node_modules/@nightnetwork/dusk/lib/duskjs.js', import.meta.url), 'utf8')).patched).patched;
// Check the staged executable's real interactive loop. A bare command
// must reach runOnce, not the pre-dispatch legacy REPL interception.
const shellMarker = 'const dshBinarySource = ';
const shellStart = src.indexOf(shellMarker) + shellMarker.length;
const shellEnd = src.indexOf(';\n', shellStart);
const shell = vm.runInNewContext(src.slice(shellStart,shellEnd),Object.create(null));
assert.ok(!shell.includes('if(script==="node")'));
assert.ok(!shell.includes('await runNodeRepl(stdout,stderr,readLine)'));
assert.ok(shell.includes('try{exitCode=await runOnce(bash,script,"")}'));
const from = src.indexOf('class LineDiscipline {');
const to = src.indexOf('const createPtyManager =', from);
assert.ok(from >= 0 && to > from);
const createPty = new Function('__publicField', src.slice(from,to).replace('const discipline = new LineDiscipline();','const discipline = new LineDiscipline(); hooks.onDiscipline?.(discipline);') + '\nreturn createPty;')((obj,key,value)=>{obj[key]=value;});
const enc = new TextEncoder(), dec = new TextDecoder();
let lines=[],signals=[],output='',discipline;
const pty=createPty(1,{}, {onDiscipline:d=>discipline=d,onSlaveStdin:b=>lines.push(dec.decode(b)),onSignal:s=>signals.push(s)});
pty.onMasterData(b=>output+=dec.decode(b));
const prompt=(history=[])=>pty.setPrompt('user@vibeos:~$ ',history,1000);
const write=s=>pty.masterWrite(typeof s==='string'?enc.encode(s):s);
const line=(s,want,history=[])=>{prompt(history);write(s);assert.equal(lines.pop(),want+'\n');};
line('echo one\r','echo one');
line('echo two\r','echo two',['echo one']);
prompt(['echo one','echo two']);write('\x1b');write('[A');write('\x1bOA');write('\r');assert.equal(lines.pop(),'echo one\n');
line('draft\x1b[A\x1bOB\r','draft',['echo one']);
line('echo ac\x1b[D'+'b\x1bOC\r','echo abc');
line('ac\x1bOHb\x1bOFd\r','bacd');
line('ab\x1b[H'+'x\x1b[Fy\r','xaby');
line('abc\x01\x0b'+'x\x05y\r','xy');
line('foo bar\x17\x15baz\r','baz');
line('\x12two\r','echo two',['echo one','echo two','echo three']);
const searchHistory=['echo alpha','echo beta alpha','echo gamma'];
prompt(searchHistory);output='';write('draft\x12');
const shown=()=>discipline.displayState.cells.join('');
const highlight=()=>discipline.displayState.cells.filter((_,i)=>discipline.displayState.faces[i]).join('');
assert.equal(shown(),"(reverse-i-search)\x60': draft");
write('alpha');assert.equal(shown(),"(reverse-i-search)\x60alpha': echo beta alpha");assert.equal(highlight(),'alpha');
write('\x12');assert.equal(shown(),"(reverse-i-search)\x60alpha': echo alpha");assert.equal(highlight(),'alpha');
write('\x12');assert.equal(shown(),"(failed reverse-i-search)\x60alpha': echo alpha");assert.equal(highlight(),'');
write('\x13');assert.equal(shown(),"(i-search)\x60alpha': echo alpha");assert.equal(highlight(),'alpha');
write('\x07\r');assert.equal(lines.pop(),'draft\n');
line('\x12beta\x1b[D!\r','echo! beta alpha',searchHistory);
line('\x12alpha\x12\r','echo alpha',searchHistory);
line('\x12alpha\x05!\r','echo beta alpha!',searchHistory);
line('\x12alpha\x12\x12\x7f\r','echo alpha',searchHistory);
line('\x12\x12\r','echo beta alpha',searchHistory);
prompt(searchHistory);write('\x12beta\x1b');
await new Promise(resolve=>setTimeout(resolve,120));
write('!\r');assert.equal(lines.pop(),'echo !beta alpha\n');
line('abc\x1b[D\x1b[3~\r','ab');
prompt(['echo first','echo second']);write('\x10\x10\x0f');
assert.equal(lines.pop(),'echo first\n');
prompt(['echo first','echo second','echo first']);pty.slaveWrite(enc.encode('user@vibeos:~$ '));
write('\r');assert.equal(lines.pop(),'echo second\n');
prompt();write('echo to-edit\x18\x05');assert.equal(lines.pop(),'echo to-edit\n');
assert.equal(pty.takeEditRequest(),'echo to-edit');assert.equal(pty.takeEditRequest(),null);
prompt();const utf=enc.encode('echo caf\u00e9 \u4e16\u754c');for(const byte of utf)write(Uint8Array.of(byte));write('\r');assert.equal(lines.pop(),'echo caf\u00e9 \u4e16\u754c\n');
prompt();write('discard me\x03');assert.equal(lines.pop(),'\n');assert.equal(signals.pop(),'SIGINT');assert.ok(output.includes('^C\r\n'));
prompt();write('\x04');assert.equal(lines.pop(),'');
prompt();write('cat\r');assert.equal(lines.pop(),'cat\n');write('line\r');assert.equal(lines.pop(),'line\n');write('\x04');assert.equal(lines.pop(),'');write('\x03');assert.equal(signals.pop(),'SIGINT');
pty.setRawMode(true);write('\x1b[A');assert.equal(lines.pop(),'\x1b[A');
assert.equal(lines.length,0);
assert.equal(signals.length,0);
console.log('PASS actual patched Dusk PTY: CSI/SS3, split escapes, history, draft, cursor, Ctrl editing/search/signals/EOF, UTF-8 and foreground passthrough');

// Compile the real lookup module for Node without browser or guest imports.
// normalizePath is the same exported guest implementation (no FS fixture
// beyond the actual readdir/stat interface).
const normalizeSource=readFileSync(new URL('../src/dom/guestFs.ts',import.meta.url),'utf8');
const normalization=normalizeSource.slice(normalizeSource.indexOf('export const normalizePath'),normalizeSource.indexOf('const parentOf'));
const compiled=ts.transpileModule(readFileSync(new URL('../src/dom/shellCompletion.ts',import.meta.url),'utf8').replace("import { normalizePath } from './guestFs';",normalization),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ES2022}}).outputText;
const {completeShell}=await import('data:text/javascript;base64,'+Buffer.from(compiled).toString('base64'));
const files=new Map([
 ['/home/user',['tabprobe-alpha','tabprobe-beta','tabprobe-directory','tabspace name','.hidden']],
 ['/home/user/tabprobe-directory',['child']],
 ['/usr/bin',['new-launcher','not-executable']],
 ['/bin',['echo','cat']],
 ['/custom',['custom-command']],
]);
const fixture={
 async readdir(path,caller){assert.equal(caller.pid,1);if(!files.has(path))throw Error('ENOENT');return files.get(path)},
 async stat(path,caller){assert.equal(caller.pid,1);return {isDirectory:files.has(path),mode:path.endsWith('not-executable')?0o644:0o755}},
};
const env={cwd:'/home/user',home:'/home/user',path:'/usr/bin:/bin:/custom',builtins:['echo','example-alias'],commands:['grep']};
const lookup=prefix=>completeShell(prefix,env,fixture,['/bin/host-app','/usr/bin/later-launcher','bare-host'],1);
const settle=()=>new Promise(resolve=>setTimeout(resolve,20));
pty.setRawMode(false);
const setup=()=>pty.setPrompt('user@vibeos:~$ ',[],1000,lookup);
const tabLine=async(input,want)=>{setup();write(input);await settle();assert.equal(lines.pop(),want+'\n');};
await tabLine('ech\tcompletion\r','echo completion');
await tabLine('new-l\t\r','new-launcher ');
await tabLine('later-l\t\r','later-launcher ');
await tabLine('host-a\t\r','host-app ');
await tabLine('example-a\t\r','example-alias ');
await tabLine('custom-c\t\r','custom-command ');
await tabLine('echo tabprobe-d\t\r','echo tabprobe-directory/');
await tabLine("echo 'tabsp\t\r","echo 'tabspace name' ");
await tabLine('echo tabsp\t\r','echo tabspace\\ name ');
await tabLine('echo ~/tabprobe-d\t\r','echo ~/tabprobe-directory/');
setup();output='';write('echo tabp\t\t\r');await settle();
assert.equal(lines.pop(),'echo tabprobe-\n');assert.match(output,/tabprobe-alpha/);assert.match(output,/tabprobe-beta/);
setup();write('echo .hi\t\r');await settle();assert.equal(lines.pop(),'echo .hidden \n');
setup();write('cat\r');assert.equal(lines.pop(),'cat\n');write('x\ty\r');assert.equal(lines.pop(),'x\ty\n');
assert.deepEqual((await lookup('not-exec')).matches,[]);
assert.deepEqual((await completeShell('host-a',{...env,path:'/custom'},fixture,['/bin/host-app'],1)).matches,[]);
files.set('/home/user',Array.from({length:101},(_,i)=>'many'+String(i).padStart(3,'0')));
setup();output='';write('echo many\t\t');await settle();assert.match(output,/Display all 101 possibilities\?/);
write('n\r');assert.equal(lines.pop(),'echo many\n');assert.doesNotMatch(output,/many100/);
assert.equal(lines.length,0);
console.log('PASS Dusk Tab: guest PATH and live registry, builtins/aliases, cwd and home, quotes, common prefix/listing, confirmation, foreground input');

const {rl_new_config,rl_parse_and_bind,rl_read_init_file}=new Function(BIND+'return {rl_new_config,rl_parse_and_bind,rl_read_init_file}')();
const config=rl_new_config();
assert.ok(rl_parse_and_bind(config, String.raw`"\C-xq": "echo macro"`));
assert.ok(rl_parse_and_bind(config, String.raw`"jj": beginning-of-line`));
assert.ok(rl_read_init_file(config,'/etc/inputrc',()=>String.raw`$if Bash
set bell-style none
$else
set bell-style audible
$endif
"\C-xz": end-of-line
`,{application:'Bash'}));
assert.equal(config.variables['bell-style'],'none');
pty.setPrompt('P> ',[],1000,undefined,config);write('\x18q\r');assert.equal(lines.pop(),'echo macro\n');
pty.setPrompt('P> ',[],1000,undefined,config);write('abcjjX\r');assert.equal(lines.pop(),'Xabc\n');
assert.ok(rl_parse_and_bind(config,'set editing-mode vi'));
pty.setPrompt('P> ',[],1000,undefined,config);write('echo ac\x1bhli\x1bA!\r');assert.equal(lines.pop(),'echo ac!\n');
pty.setPrompt('P> ',[],1000,undefined,config);write('abc def\x1b0dwA!\r');assert.equal(lines.pop(),'def!\n');
console.log('PASS inputrc conditionals, custom macro and multikey binding, initial vi command-mode editing');
