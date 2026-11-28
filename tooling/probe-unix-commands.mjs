// Probe which Unix command names resolve on a vibeOS URL, in the native
// session's dsh, the shell the dock terminal runs. .handoff/unix-commands.md
// asks for this probe after each release so the missing list shrinks.
//   node tooling/probe-unix-commands.mjs https://vibeos.fracit.al/ [names...]
// Prints one line per name ("FOUND name path" or "MISSING name"), then the
// missing names on one line. DEBUG_PORT picks the private CDP port.
import assert from 'node:assert/strict';
import {launchBrowser,openPage,pause} from './cdp-browser.mjs';

const url=process.argv[2]||'https://vibeos.fracit.al/';
const port=Number(process.env.DEBUG_PORT||9871);
assert.ok(port!==9357&&port!==4321);
// The brief's list (missing and present on 2026-11-27), then the
// registered userland names and the BusyBox applets the brief names.
const defaults=`free uptime top htop killall pkill pidof watch nohup lsof who w last nproc lscpu dmesg sysctl vmstat iostat sync
df mount umount lsblk dd ip ifconfig ping nc dig nslookup host traceroute netstat ss rsync zip unzip xz bzip2
less more man cmp patch fmt shuf factor numfmt mktemp install truncate sha512sum hexdump realpath whereis locate
sudo su chown chgrp nano vim vi tmux make gcc bc dc cal yes tty reset neofetch cowsay figlet sl fortune xdg-open xdg-mime
ps kill pgrep curl wget ssh tar gzip gunzip zcat file diff awk jq time timeout tree hostname groups history git python3 node
sha1sum base64 comm column fold join nl paste rev split tac
lsmem lslocks runcon chcon chroot unshare nsenter setpriv users pinky hostid blkid fdisk sfdisk losetup script uuidgen renice
logger scriptreplay stty tsort sha224sum sha384sum b2sum cksum nice stdbuf mkfifo mknod shred fastfetch btop`.split(/\s+/);
const names=process.argv.length>3?process.argv.slice(3):defaults;
assert.ok(names.every(n=>/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(n)));
const frame='document.querySelector("iframe.vo-native-session-frame")?.contentWindow';
const browser=await launchBrowser(port,'unix-probe');
let tab;
try{
 tab=await openPage(browser.endpoint);
 await tab.goto(url);
 await tab.waitFor('document.querySelector("#vibeos-root")?.dataset.nativeShell === "native" && !document.getElementById("vo-loader")','desktop ready',180000);
 await tab.eval('document.querySelector(".vo-welcome .vo-welcome-button.vo-welcome-primary")?.click()');
 await tab.waitFor('!!('+frame+'?.vibeosSession?.kernel)','session ready',90000);
 // The userland publishes after the session; give its first resolve time.
 await pause(3000);
 const script='for c in '+names.join(' ')+'; do p=$(which $c 2>/dev/null); if test -n "$p"; then echo "FOUND $c $p"; else echo "MISSING $c"; fi; done';
 const result=await tab.eval('(async()=>{const s='+frame+'.vibeosSession;return await s.run(["dsh","-c",'+JSON.stringify(script)+'],{cwd:"/home/user"});})()');
 const text=String(result?.stdout??'').replace(/\r/g,'');
 process.stdout.write(text);
 if(result?.stderr)process.stderr.write(String(result.stderr));
 const missing=text.split('\n').filter(l=>l.startsWith('MISSING ')).map(l=>l.slice(8));
 console.log('MISSING_LIST '+missing.join(' '));
 console.log('STATUS '+result?.code);
}catch(e){console.error(e);if(tab)console.log('ERRORS',tab.errors.slice(-10));process.exitCode=1;}
finally{await tab?.close();await browser.close();}
