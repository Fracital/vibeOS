// Reproducible standalone guestSource. Run from this repository with rolldown.
import {rolldown} from 'rolldown';
import {writeFileSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
const file=name=>fileURLToPath(new URL(name,import.meta.url));
const build=await rolldown({input:file('guest-main.ts'),platform:'neutral'});
try{
	const result=await build.generate({format:'iife',minify:false,inlineDynamicImports:true});
	if(result.output.length!==1||result.output[0].type!=='chunk')throw Error('top must be one standalone guest source');
	const text='// Generated from guest-main.ts by bundle-guest.mjs. Do not edit.\n'+result.output[0].code;
	if(process.argv.includes('--check')){if(readFileSync(file('top.guest.js'),'utf8')!==text)throw Error('Stale top guestSource');}
	else writeFileSync(file('top.guest.js'),text);
}finally{await build.close();}
