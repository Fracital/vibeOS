import test from 'node:test';
import assert from 'node:assert/strict';
import {completeFrames,counterFrame,processMetrics,completeCounters,parseLoadavg,parsePidStat,matchesHeapPages,matchesMemoryBox} from '../counter-frame.mjs';

const pos=(y,x)=>'\x1b['+y+';'+x+'f';
const color='\x1b[38;2;1;2;3m',reset='\x1b[0m';
const wrap=s=>'\x1b[?2026h'+s+'\x1b[?2026l';
// Representative btop draw commands: CPU meter, memory rows, net rates,
// two process rows with a same-row command-column cursor jump and graph.
const frame=(unknown=false)=>pos(2,4)+color+'CPU '+(unknown?'N/A':'\u25a0\u25a0 4%')+reset+
    pos(3,4)+'Load avg: '+(unknown?'N/A':'0.13 0.02 0.00')+
    ['Total','Used','Available','Cached','Free'].map((n,i)=>pos(10+i,2)+n+':'+pos(10+i,18)+(unknown?'N/A':i===3?'0 Byte':'1.00 GiB')).join('')+
    (unknown?pos(23,2)+'N/A':pos(23,2)+'\u25bc 0 Byte/s'+pos(24,2)+'\u25b2 1.2 KiB/s')+
    pos(12,54)+'      21 btop   /bin/btop '+pos(12,85)+'user    '+(unknown?'N/A       N/A':'64.0M \u2800\u28ff  0.0')+
    pos(13,54)+'      22 busybox  sh -c ... '+pos(13,85)+'user    1.0M \u28ff  35.1  '+reset+
    pos(14,54)+'                      ';
test('fresh complete frames only; incomplete and clock-only not counted',()=>{
    const input='old'+wrap(frame())+wrap(pos(1,1)+'clock')+'\x1b[?2026h'+frame(true);
    const updates=completeFrames(input);
    assert.equal(updates.length,2);
    assert.ok(completeCounters(counterFrame(updates[0],21,'btop')));
    assert.equal(completeCounters(counterFrame(updates[1],21,'btop')),false);
});
test('all scoped fields numeric, real zero is not missing',()=>{
    const v=counterFrame(frame(),21,'btop');
    assert.equal(v.cpu,4);
    assert.deepEqual(v.load,[0.13,0.02,0]);
    assert.equal(v.mem.Cached,'0 Byte');
    assert.equal(v.net.down,'0 Byte/s');
    assert.equal(v.net.up,'1.2 KiB/s');
    assert.equal(v.process.cpu,0);
    assert.equal(v.process.memory,'64.0M');
    assert.equal(processMetrics(frame(),22,'busybox').cpu,35.1);
    assert.equal(processMetrics(frame(),22,'btop'),null);
});
test('N/A target cannot be replaced with numeric neighbor or net total',()=>{
    const v=counterFrame(frame(true)+pos(25,2)+'Total: 5 GiB',21,'btop');
    assert.equal(v.cpu,null);assert.equal(v.load,null);
    assert.equal(v.mem.Total,null);assert.equal(v.mem.Cached,null);
    assert.equal(v.process.memory,'N/A');assert.equal(v.process.cpu,null);
    assert.equal(completeCounters(v),false);
    assert.equal(processMetrics(frame(true),22,'busybox').cpu,35.1);
});
test('standard loadavg and PID stat fields; malformed rejected',()=>{
    assert.deepEqual(parseLoadavg('0.13 0.02 0.00 2/11 21\n'),
        {loads:[0.13,0.02,0],running:2,total:11,lastPid:21});
    for(const s of ['0.1 0.1 0.1','NaN 0 0 2/11 21','0 0 0 12/11 21'])
        assert.throws(()=>parseLoadavg(s));
    assert.deepEqual(parsePidStat('21 (btop name) R 19 21 21 34817 -1 0 0 0 0 0 8 4 0 0 20 0 5 0 3602 2147483648 1024 0'),
        {state:'R',utime:8,stime:4,rss:1024});
    assert.throws(()=>parsePidStat('21 (btop) R'));
});

test('optional unmeasured cache is N/A, not a fabricated numeric zero',()=>{
    const value=counterFrame(frame(),21,'btop');
    assert.ok(completeCounters(value,true));
    assert.equal(completeCounters(value,false),false);
    value.mem.Cached=null;
    assert.equal(completeCounters(value,false),false);
    value.cacheUnavailable=true;
    assert.ok(completeCounters(value,false));
    assert.equal(completeCounters(value,true),false);
});
test('MemB is scaled by 64KiB WASM pages, not 4KiB Linux pages',()=>{
    assert.ok(matchesHeapPages('64M',1024));
    assert.ok(matchesHeapPages('64.0M',1024));
    assert.ok(matchesHeapPages('16M',256));
    assert.ok(matchesHeapPages('1.5M',24));
    assert.ok(matchesHeapPages('0B',0));
    assert.equal(matchesHeapPages('4M',1024),false);
    assert.equal(matchesHeapPages('N/A',1024),false);
    assert.equal(matchesHeapPages('0B',1),false);
});
test('guest aggregate label is distinct from a physical CPU meter',()=>{
    const value=counterFrame(frame().replace('4%','4% guest').replace('\u25a0\u25a0 ',''),21,'btop');
    assert.equal(value.cpu,4);
    assert.equal(value.guestCpu,true);
    assert.equal(counterFrame(frame(),21,'btop').guestCpu,false);
    assert.equal(counterFrame(frame(true),21,'btop').guestCpu,false);
});

test('memory box must match the real configured ceiling and live allocation',()=>{
    const text='MemTotal: 18874368 kB\nMemFree: 17498112 kB\nMemAvailable: 17498112 kB\nVibeosWasmHeapAllocated: 1376256 kB\n';
    assert.ok(matchesMemoryBox({Total:'18.0 GiB',Used:'1.31GiB',Available:'16.6GiB',Free:'16.6GiB'},text));
    assert.equal(matchesMemoryBox({Total:'1.31 GiB',Used:'1.31GiB',Available:'0Byte',Free:'0Byte'},text),false);
    assert.equal(matchesMemoryBox({Total:'18.0 GiB',Used:'1.31GiB',Available:'N/A',Free:'N/A'},text),false);
    assert.equal(matchesMemoryBox({Total:'18.0 GiB',Used:'1.31GiB',Available:'16.6GiB',Free:'16.6GiB'},text.replace(/MemTotal:.*\n/,'')),false);
});
