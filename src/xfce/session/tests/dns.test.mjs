import test from 'node:test';
import assert from 'node:assert/strict';
import {queryHostname,checkForDns,dnsCheck,broadwayResolver,askDnsRetry} from '../xfsm-dns.ts';
test('queryhostname returns readable fallback and truncates to buffer',()=>{
	const resolver={gethostname:()=>null};
	assert.equal(queryHostname(resolver,false),null);
	assert.equal(queryHostname(resolver,true),'(Unknown)');
	assert.equal(queryHostname({gethostname:()=> 'a'.repeat(300)},false).length,255);
});
test('check_for_dns uses guest getaddrinfo status, not physical DNS',async()=>{
	assert.equal(await checkForDns(broadwayResolver),true);
	assert.equal(await checkForDns({gethostname:()=>null,getaddrinfo:assert.fail}),false);
	assert.equal(await checkForDns({gethostname:()=> 'name',getaddrinfo:async name=>{assert.equal(name,'name');return -2;}}),false);
});
test('xfsm_dns_check repeats same warning until resolution or continue',async()=>{
	let checks=0;
	const warnings=[];
	await dnsCheck({gethostname:()=> 'vibeos',getaddrinfo:async()=>++checks===3?0:-2},async message=>{warnings.push(message);return true;});
	assert.equal(warnings.length,2);assert.equal(warnings[0],warnings[1]);assert.match(warnings[0],/adding\nvibeos to the file \/etc\/hosts/);
	await dnsCheck({gethostname:()=>null,getaddrinfo:assert.fail},async message=>{assert.match(message,/\(Unknown\)/);return false;});
});
test('DNS boot modal retries, then closes the same receiver',async()=>{
	const messages=[];
	const result=await askDnsRetry({openBootModal:async(_options,receiver)=>{receiver.receive({type:'ready'});receiver.receive({type:'dns-retry'});return {close:async()=>messages.push('closed')};}},{send:(...args)=>messages.push(args)},'warning');
	assert.equal(result,true);assert.deepEqual(messages,[['dns-model','warning'],'closed']);
});
