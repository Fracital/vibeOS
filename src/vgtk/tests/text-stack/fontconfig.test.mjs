import assert from 'node:assert/strict';
import {readFileSync,openSync,readSync,closeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
const [compiled,root]=process.argv.slice(2),load=n=>import(pathToFileURL(resolve(compiled,n)).href);
const {FcFontSet}=await load('fontconfig/fontSet.js'),{parseFontDescription}=await load('fontDescription.js');
const expected=JSON.parse(readFileSync(new URL('./expected.json',import.meta.url)));
const detail=JSON.parse(readFileSync(new URL('./expected.details.json',import.meta.url)));
const manifest=readFileSync(resolve(root,'rootfs.json')),sha=x=>createHash('sha256').update(x).digest('hex');assert.equal(sha(manifest),expected.provenance.rootfsManifestSha256);
const fonts=[],configs=[],fd=openSync(resolve(root,'rootfs.data'),'r');
try{for(const [file,,start,end] of JSON.parse(manifest).files){if(!file.endsWith('.ttf')&&!(file.startsWith('/etc/fonts/')&&file.endsWith('.conf')))continue;const bytes=Buffer.alloc(end-start);assert.equal(readSync(fd,bytes,0,bytes.length,start),bytes.length);assert.equal(sha(bytes),expected.provenance.fontTree.find(r=>r.path===file).sha256);if(file.endsWith('.ttf'))fonts.push({file,bytes});else configs.push({file,xml:bytes.toString('utf8')});}}finally{closeSync(fd);}
const fc=new FcFontSet(fonts,configs);let tested=0,failed=0,skipped=0;
for(const {id,details:d} of detail){const {input}=expected.records[id];if(!d)continue;const desc=parseFontDescription(input.font.description),utf8=Buffer.from(input.value);
for(const line of d.lines)for(const run of line.runs){if(input.layout.markup||run.flags&7||input.value.includes('\t')||/[\u0590-\u08ff]/u.test(input.value)){skipped++;continue;}
const chars=[...utf8.subarray(run.start,run.start+run.length).toString('utf8')].map(c=>c.codePointAt(0));const resolved=fc.match(chars.length&&chars.every(cp=>/\p{Emoji_Presentation}/u.test(String.fromCodePoint(cp)))?{...desc,families:["emoji"]}:desc,chars);tested++;
if(resolved.font.file!==run.file){if(failed++<15)console.log('FAIL',id,desc.families,chars,resolved.font.file,run.file);}
}}
console.log({tested,failed,skipped});assert.equal(failed,0);
