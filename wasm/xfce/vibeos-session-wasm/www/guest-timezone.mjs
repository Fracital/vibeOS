// Only guest-local-time=1 may load the opt-in IANA archive. Do not
// infer a fixed offset: the guest needs real TZif transitions and aliases.
export function selectZoneInfo(archive, name) {
	if(typeof name !== 'string' || !/^[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)*$/.test(name) ||
		!Object.hasOwn(archive.zones, name))throw Error('Guest time zone not in pinned IANA database: '+name);
	const text=archive.files[archive.zones[name]];
	if(typeof text !== 'string')throw Error('Invalid TZif entry: '+name);
	const bytes=Uint8Array.from(atob(text), ch=>ch.charCodeAt(0));
	if(bytes.length<54 || new TextDecoder().decode(bytes.subarray(0,4))!=='TZif')throw Error('Invalid TZif file: '+name);
	return {name,bytes};
}

export async function loadGuestTimeZone(fetchArchive=()=>fetch('zoneinfo.json'), name=Intl.DateTimeFormat().resolvedOptions().timeZone) {
	const response=await fetchArchive();
	if(!response.ok)throw Error('Guest zoneinfo: HTTP '+response.status);
	return selectZoneInfo(await response.json(),name);
}

// Append just the selected zone to the packed image. The two filenames
// reference one immutable extent; every existing entry retains its offset.
export function packGuestTimeZone(index, data, timezone) {
	const zonePath='/usr/share/zoneinfo/'+timezone.name;
	const localPath='/etc/localtime';
	const paths=new Set([zonePath,localPath]);
	const dirs=new Map(index.dirs);
	for(const path of [zonePath,localPath]) {
		const segments=path.split('/').filter(Boolean);segments.pop();
		let parent='';
		for(const part of segments) {
			parent+='/'+part;
			if(!dirs.has(parent))dirs.set(parent,0o40555);
		}
	}
	const buffer=new SharedArrayBuffer(data.byteLength+timezone.bytes.byteLength);
	const bytes=new Uint8Array(buffer);
	bytes.set(new Uint8Array(data));bytes.set(timezone.bytes,data.byteLength);
	const files=index.files.filter(([path])=>!paths.has(path));
	for(const path of paths)files.push([path,0o100444,data.byteLength,buffer.byteLength]);
	return {buffer,index:{...index,size:buffer.byteLength,dirs:[...dirs],files,links:index.links.filter(([path])=>!paths.has(path))},
		byPath:new Map(files.map(f=>[f[0],f])),timezone};
}
