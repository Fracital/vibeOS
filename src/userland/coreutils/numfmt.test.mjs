import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {registerHooks} from 'node:module';
registerHooks({resolve(s,c,n){return s==='./common'?n(s+'.ts',c):n(s,c);}});
const {main}=await import('./numfmt.ts');
test('numfmt native scale, rounding, field, format and diagnostic comparisons',async t=>{
 const cases=[];
 for(const to of ['none','si','iec','iec-i'])for(const round of ['up','down','from-zero','towards-zero','nearest'])cases.push([['--to='+to,'--round='+round,'--','0','0.1','-0.1','1','9.9','10','999','1000','1023','1024','9999','10001','-999.9','-1024.5','1000000'],'']);
 for(const from of ['none','si','iec','iec-i','auto'])cases.push([['--from='+from,'--invalid=fail','--','1','1.2K','1Ki','-2M','1k','2ki','1Z','1Q','1R','1X','1KiB','1.','.5','+1','1e3','-0.0'],'']);
 for(const args of [['--from-unit=2Ki','--to-unit=3'],['--suffix=B','--from=auto','--to=iec-i'],['--padding=10'],['--padding=-10'],['--format=%010.2f'],['--format=foo%10.3fbar'],['--format=x%% %08.2f %%y'],['--format=%.2f','--to=si'],['--grouping'],['--debug'],['--field=2-3','--to=si'],['--field=-','--to=si','--invalid=warn']])cases.push([args,'1000  2000\t3000\n  1234  2500  3456\n']);
 for(const inv of ['abort','fail','warn','ignore'])cases.push([['--invalid='+inv,'--field=-','--to=iec'],'1000 bad  2000\n3000\n']);
 cases.push([['--header=2','--field=2-','--delimiter=,','--to=si'],'header,number\nheader,number\nname,1000,10000\n'],[['-z','--to=si'],'1000\0'+'1024\0'+'3000'],[['--to=si'],'1234'],[['--help'],''],[['--version'],'']);
 for(const args of [['--bad'],['-x'],['--to=bad'],['--field=0'],['--field=3-1'],['--padding=0'],['--header=0'],['--from-unit=0'],['-d','ab'],['--format=foo'],['--format=%g'],['--format=%f%f'],['--format=%.-1f'],['--format=%'],['--grouping','--to=si'],['--grouping','--format=%f']])cases.push([args,'']);
 for(let i=0;i<cases.length;i++)await t.test(String(i),async()=>{
  const [args,input]=cases[i],b=Buffer.from(input);let pos=0,stdout='';const env={LC_ALL:'C'};
  const native=spawnSync('/usr/bin/numfmt',args,{env,argv0:'numfmt',input});
  const r=await main(args,{read:async n=>{const v=b.subarray(pos,pos+Math.min(n,7));pos+=v.length;return v;},write:async s=>{stdout+=s;}},env);
  assert.deepEqual({...r,stdout:stdout+r.stdout},{stdout:native.stdout.toString(),stderr:native.stderr.toString(),status:native.status});
 });
});
