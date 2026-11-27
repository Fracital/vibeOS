import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){try{return n(s,c);}catch(e){if(s.startsWith('.')&&!s.endsWith('.ts'))return n(s+'.ts',c);throw e;}}});
const {main}=await import('./cal.ts');
const io={now:()=>({year:2026,month:11,day:26})};
const run=args=>main(args,io);
test('cal source-derived reform, leap, column and day number fixtures',()=>{
 const sep=run(['9','1752']);assert.equal(sep.status,0);
 const rows=sep.stdout.split('\n');assert.equal(rows[0].trim(),'September 1752');assert.equal(rows[1],'Su Mo Tu We Th Fr Sa');
 assert.deepEqual(rows.slice(2).join(' ').trim().split(/\s+/).map(Number),[1,2,...Array.from({length:17},(_,i)=>i+14)]);
 for(const [args,count] of [[['2','1900'],28],[['2','2000'],29],[['--reform=julian','2','1900'],29],[['--iso','9','1752'],30]])assert.equal(run(args).stdout.split('\n').slice(2).join(' ').trim().split(/\s+/).length,count);
 assert.equal(run(['-m','2','2024']).stdout.split('\n')[1],'Mo Tu We Th Fr Sa Su');
 assert.equal(run(['-j','3','2024']).stdout.split('\n').slice(2).join(' ').trim().split(/\s+/)[0],'61');
 assert.equal(run(['-3','1','2024']).stdout.split('\n')[0].trim().split(/\s{2,}/).map(s=>s.trim()).join('|'),'December 2023|January 2024|February 2024');
 assert.equal(run(['-v','2','2024']).stdout.split('\n').length,9);
 for(const args of [['0'],['13','2024'],['30','2','2024'],['--reform=bad'],['--week=55'],['-y','-Y'],['--bad']])assert.equal(run(args).status,1);
});
test('cal native byte comparison (explicit oracle)',{skip:!process.env.CAL_ORACLE},()=>{
 for(const args of [['--help'],['--version'],['9','1752'],['--iso','9','1752'],['--reform=julian','2','1900'],['2','2000'],['-m','2','2024'],['-j','3','2024'],['-3','1','2024'],['-n','5','-c','2','1','2024'],['-v','2','2024'],['-w','2','2024'],['-mw','2','2024'],['-v','-w','2','2024'],['2024'],['-Y','2','2024'],['--color=always','14','2','2024'],['30','2','2024'],['--reform=bad'],['--week=55'],['-y','-Y'],['--bad']]){
  const r=spawnSync(process.env.CAL_ORACLE,args,{env:{LC_ALL:'C',PATH:'/usr/bin:/bin'},encoding:'utf8',argv0:'cal'});assert.deepEqual(run(args),{stdout:r.stdout,stderr:r.stderr,status:r.status},args.join(' '));
 }
});
