// btop writes complete synchronized updates (DEC mode 2026). Read only
// complete updates, not historic strings in the terminal transcript.
export function completeFrames(ansi) {
    return [...ansi.matchAll(/\x1b\[\?2026h([\s\S]*?)\x1b\[\?2026l/g)].map(m=>m[1]);
}

const strip=s=>s.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
const number='[0-9]+(?:\\.[0-9]+)?';
const size=number+'\\s*(?:[KMGTPEZYB](?:i?B)|Byte|B)';
const graphs='[\\s\\u2580-\\u259f\\u25a0-\\u25ff\\u2800-\\u28ff]*';
const metric=(text,re)=>text.match(re)?.[1]??null;

// The btop draw path emits one absolute position per process row, with a
// second same-row position when the command column is visible. Keep only
// that row, so an N/A target cannot accidentally match a neighbor's data.
function processRow(frame,pid,name) {
    const positions=[...frame.matchAll(/\x1b\[([0-9]+);([0-9]+)[fH]/g)];
    for(let i=0;i<positions.length;i++){
        const start=positions[i].index+positions[i][0].length;
        let j=i+1;
        const first=strip(frame.slice(start,positions[j]?.index??frame.length));
        if(!new RegExp('^\\s*'+pid+'\\s+\\S').test(first))continue;
        if(name&&first.trim().split(/\s+/)[1]!==name)continue;
        while(j<positions.length&&positions[j][1]===positions[i][1])j++;
        return strip(frame.slice(start,positions[j]?.index??frame.length));
    }
    return null;
}
export function processMetrics(frame,pid,name) {
    const row=processRow(frame,pid,name);
    if(!row)return null;
    // Row suffix: MemB, optional graph cells, Cpu%. Accept N/A only so
    // that the caller can explicitly reject it for this measured PID.
    const match=row.match(new RegExp('\\s(N/A|'+number+'(?:[KMGTPEZYB%])?)\\s+'+graphs+'(N/A|[0-9]+(?:\\.[0-9]*)?k?)\\s*$'));
    if(!match)return null;
    return {memory:match[1],cpu:match[2]==='N/A'?null:parseFloat(match[2])*(match[2].endsWith('k')?1000:1),row};
}

export function counterFrame(frame,pid,name) {
    const text=strip(frame);
    const cpu=metric(text,new RegExp('\\bCPU'+graphs+'('+number+')%'));
    const load=text.match(new RegExp('Load avg:\\s*('+number+')\\s+('+number+')\\s+('+number+')'));
    const mem=Object.fromEntries(['Total','Used','Available','Cached','Free'].map(label=>{
        // First occurrence is the memory box, not the network/disk total.
        const i=text.indexOf(label+':');
        return [label,i<0?null:metric(text.slice(i),new RegExp('^'+label+':\\s*('+size+')'))];
    }));
    const net={
        down:metric(text,new RegExp('\\u25bc\\s+('+size+'/s)')),
        up:metric(text,new RegExp('\\u25b2\\s+('+size+'/s)'))
    };
    return {cpu:cpu===null?null:Number(cpu),load:load?load.slice(1,4).map(Number):null,mem,net,process:processMetrics(frame,pid,name)};
}
export const completeCounters=value=>value.cpu!==null&&value.load!==null
    &&Object.values(value.mem).every(v=>v!==null)
    &&Object.values(value.net).every(v=>v!==null)
    &&value.process!==null&&value.process.memory!=='N/A'&&value.process.cpu!==null;

export function parseLoadavg(text) {
    const match=text.match(/^([0-9]+(?:\.[0-9]+)?) +([0-9]+(?:\.[0-9]+)?) +([0-9]+(?:\.[0-9]+)?) +([0-9]+)\/([0-9]+) +([0-9]+)\s*$/);
    if(!match)throw Error('invalid /proc/loadavg: '+JSON.stringify(text));
    const [one,five,fifteen,running,total,lastPid]=match.slice(1).map(Number);
    if(![one,five,fifteen].every(Number.isFinite)||![running,total,lastPid].every(Number.isSafeInteger)||running>total)
        throw Error('invalid /proc/loadavg values: '+JSON.stringify(text));
    return {loads:[one,five,fifteen],running,total,lastPid};
}

export function parsePidStat(text) {
    const i=text.lastIndexOf(')');
    const fields=text.slice(i+2).trim().split(/\s+/);
    const ticks=fields.slice(11,13).map(Number); // fields 14/15; first entry is field 3
    if(i<0||fields.length<22||!ticks.every(v=>Number.isSafeInteger(v)&&v>=0)||ticks.length!==2||!Number.isSafeInteger(Number(fields[21]))||Number(fields[21])<0)
        throw Error('invalid /proc/PID/stat: '+JSON.stringify(text));
    return {state:fields[0],utime:ticks[0],stime:ticks[1],rss:Number(fields[21])};
}
