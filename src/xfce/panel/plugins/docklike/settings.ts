// Docklike 0.5.1 Settings.cpp. The pinned list is a GLib key file
// string-list, not an xfconf property. Keep unrelated keys and groups intact.
export function readPinned(text:string):string[]{
	let section='';
	for(const line of text.split(/\r?\n/)){
		const group=/^\s*\[([^\]]+)\]\s*$/.exec(line);
		if(group){section=group[1];continue;}
		const key=/^\s*pinned\s*=(.*)$/.exec(line);
		if(section!=='user'||!key)continue;
		const ids:string[]=[];let value='';
		for(let i=0;i<key[1].length;i++){
			const c=key[1][i];
			if(c==='\\'&&i+1<key[1].length){
				const next=key[1][++i];value+=({s:' ',n:'\n',r:'\r',t:'\t'} as Record<string,string>)[next]??next;
			}else if(c===';'){if(value)ids.push(value);value='';}else value+=c;
		}
		if(value)ids.push(value);
		return ids.map(id=>id.startsWith('/')&&id.endsWith('.desktop')?id.slice(id.lastIndexOf('/')+1,-8):id);
	}
	return [];
}
export function writePinned(text:string,ids:readonly string[]):string{
	const encoded=ids.map(id=>id.replace(/[\\;\n\r\t]/g,c=>({'\\':'\\\\',';':'\\;','\n':'\\n','\r':'\\r','\t':'\\t'}[c]!))).join(';')+(ids.length?';':'');
	const lines=text.split(/\r?\n/);
	let user=-1,end=lines.length;
	for(let i=0;i<lines.length;i++){
		const group=/^\s*\[([^\]]+)\]\s*$/.exec(lines[i]);
		if(group){if(user>=0){end=i;break;}if(group[1]==='user')user=i;}
	}
	if(user<0)return text+(text&&!text.endsWith('\n')?'\n':'')+'[user]\npinned='+encoded+'\n';
	for(let i=user+1;i<end;i++)if(/^\s*pinned\s*=/.test(lines[i])){lines[i]='pinned='+encoded;return lines.join('\n');}
	lines.splice(user+1,0,'pinned='+encoded);
	return lines.join('\n');
}
