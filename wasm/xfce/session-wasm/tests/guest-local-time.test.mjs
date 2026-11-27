import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {selectZoneInfo,loadGuestTimeZone,packGuestTimeZone} from '../../vibeos-session-wasm/www/guest-timezone.mjs';
import {rootImagePage} from '../www/kernel-fs.mjs';

const archive=JSON.parse(readFileSync(new URL('../../vibeos-session-wasm/tzdata/zoneinfo.json',import.meta.url)));
test('pinned archive contains all 598 IANA names and real TZif files',()=>{
	assert.equal(archive.version,'2026f');
	assert.equal(Object.keys(archive.zones).length,598);
	assert.equal(archive.files.length,436);
	for(const name of Object.keys(archive.zones))assert.equal(selectZoneInfo(archive,name).name,name);
	assert.deepEqual(selectZoneInfo(archive,'US/Eastern').bytes,selectZoneInfo(archive,'America/New_York').bytes);
	assert.deepEqual(selectZoneInfo(archive,'Asia/Calcutta').bytes,selectZoneInfo(archive,'Asia/Kolkata').bytes);
	for(const bad of ['../etc/localtime','/UTC','America/../UTC','unknown','constructor','__proto__',''])assert.throws(()=>selectZoneInfo(archive,bad),/not in pinned/);
});
test('selects exactly the resolved IANA zone; invalid or unavailable archive fails explicitly',async()=>{
	const fetchArchive=async()=>({ok:true,json:async()=>archive});
	const zone=await loadGuestTimeZone(fetchArchive,'Asia/Kathmandu');
	assert.equal(zone.name,'Asia/Kathmandu');
	assert.deepEqual(zone.bytes,selectZoneInfo(archive,'Asia/Kathmandu').bytes);
	assert.equal((await loadGuestTimeZone(fetchArchive)).name,Intl.DateTimeFormat().resolvedOptions().timeZone);
	await assert.rejects(loadGuestTimeZone(async()=>({ok:false,status:404}),'UTC'),/HTTP 404/);
	await assert.rejects(loadGuestTimeZone(fetchArchive,'missing'),/not in pinned/);
});
test('same TZif extent for localtime and named zone, old root entries preserved',async()=>{
	const timezone=selectZoneInfo(archive,'America/Argentina/Buenos_Aires');
	const data=new Uint8Array([1,2,3]);
	const index={size:3,dirs:[['/etc',0o40755],['/usr',0o40755],['/usr/share',0o40755]],files:[['/etc/old',0o100644,0,2],['/etc/localtime',0o100644,2,3]],links:[['/etc/localtime','/bad'],['/etc/link','old']]};
	const root=packGuestTimeZone(index,data,timezone);
	assert.deepEqual([...new Uint8Array(root.buffer).subarray(0,3)],[1,2,3]);
	assert.equal(root.index.size,3+timezone.bytes.length);
	assert.equal(index.size,3);
	assert.deepEqual(root.byPath.get('/etc/old'),index.files[0]);
	assert.deepEqual(root.index.links,[['/etc/link','old']]);
	const named='/usr/share/zoneinfo/'+timezone.name;
	for(const path of ['/etc/localtime',named])assert.deepEqual(root.byPath.get(path),[path,0o100444,3,root.buffer.byteLength]);
	const page=rootImagePage(root,()=>{throw Error('unexpected backing access')});
	for(const path of ['/etc/localtime',named]){
		assert.deepEqual(await page('read',path),timezone.bytes);
		assert.equal((await page('stat',path)).mode,0o100444);
	}
	assert.deepEqual(await page('list','/usr/share/zoneinfo/America/Argentina'),['Buenos_Aires']);
});
test('session imports the zone helper only on the exact explicit flag',()=>{
	const source=readFileSync(new URL('../../vibeos-session-wasm/www/vibeos-session.mjs',import.meta.url),'utf8');
	assert.match(source,/const zones=query\.get\('guest-local-time'\)==='1' \? await import\('\.\/guest-timezone\.mjs'\) : null;/);
	assert.match(source,/zones \? zones\.loadGuestTimeZone\(\) : null/);
	assert.match(source,/if\(timezone\) \{\s*sessionEnv\.TZ=timezone\.name;/);
});
