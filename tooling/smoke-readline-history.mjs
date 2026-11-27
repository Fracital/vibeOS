// Compare event and word expansion with the installed GNU Bash history library.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {HISTORY_TOKENIZE, HISTORY_EXPAND} from './readline/histexpand.mjs';
const expand=new Function(HISTORY_TOKENIZE+HISTORY_EXPAND+'return history_expand')();
const history=['echo alpha beta','cat /tmp/a.txt','echo "quoted word" one two'];
const cases=['!!','!^','!$','!*','!1','!-2','!cat','!?alpha?','!?alpha?:%','!1:1-2','!1:1*','!1:0-','!cat:$:h','!cat:$:t','!cat:$:r','!cat:$:e','!cat:s/a/b/','!cat:gs/a/b/','!1:p','!1:q','!1:x','^one^three^','echo "!1:$"',"echo '!1:$'",'echo \\!','echo !','echo !#','!missing','!1:99','!cat:s/xyz/b/'];
let matches=0;
for(const event of cases){
 const result=spawnSync('bash',['--noprofile','--norc','-c','history -c; history -s "$1"; history -s "$2"; history -s "$3"; history -p "$4"','bash',...history,event],{encoding:'utf8'});
 let actual, failed=false;
 try {actual=expand(event,history).line+'\n';}catch(e){failed=true;actual=e.message;}
 const pass=result.status===0?!failed&&actual===result.stdout:failed;
 if(pass)matches++;else console.error(JSON.stringify({event,expected:result.stdout,stderr:result.stderr,actual}));
}
console.log('Bash history expansion '+matches+'/'+cases.length);
assert.equal(matches,cases.length);
