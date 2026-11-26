// VTE 0.76.6 pastify.cc. Preserve NUL and HT; turn CRLF/LF into CR.
// SPDX-License-Identifier: LGPL-3.0-or-later
export function pastify(text:string,brackets:boolean,c1=false):string{
	const csi=c1?'\u009b':'\x1b[';let result=brackets?csi+'200~':'';
	for(let i=0;i<text.length;i++){
		const c=text.charCodeAt(i);
		if(c===13||c===10){result+='\r';if(c===13&&text.charCodeAt(i+1)===10)i++;}
		else if(c>=1&&c<=31&&c!==9)result+=String.fromCharCode(0x2400+c);
		else if(c===127)result+='\u2421';
		else if(c>=128&&c<=159)result+='\ufffd';
		else result+=text[i];
	}
	return result+(brackets?csi+'201~':'');
}
