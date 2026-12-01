// Mousepad 0.7.0 e9b6bebf, mousepad/mousepad-history.c lines 986-1237:
// the search and replace histories.
// SPDX-License-Identifier: GPL-2.0-or-later
// The GHashTable of key to index is an array in index order; it equals the
// state.search.search-history and replace-history settings, which every
// change writes back. A history is null while history-size is 0.

export type SearchHistory=string[]|null;

// mousepad_history_search_init_hash_table. A duplicate in the stored strv
// keeps the index of its last copy, as g_hash_table_insert replaces values.
export function mousepadHistorySearchInit(stored:readonly string[]):string[]{
	const index=new Map<string,number>();
	stored.forEach((text,n)=>index.set(text,n));
	return [...index.entries()].sort((a,b)=>a[1]-b[1]).map(([text])=>text);
}

// mousepad_history_search_resize: the strv to store, or null when the
// history already fits (no settings write)
export function mousepadHistorySearchResize(history:string[],size:number):string[]|null{
	if(size>=history.length)return null;
	history.length=size;
	return history.slice();
}

// mousepad_history_search_insert_text: returns the combo box row to remove
// after the text is prepended (0 for none) and the strv to store, if any
export function mousepadHistorySearchInsertText(text:string|null,history:SearchHistory,size:number):{index:number;stored:string[]|null}{
	// history disabled, empty entry, or the same pattern searched again
	if(history===null||!text)return {index:0,stored:null};
	const at=history.indexOf(text);
	if(at===0)return {index:0,stored:null};
	let index:number;
	if(at>0){
		history.splice(at,1);history.unshift(text);
		index=at+1;
	}else{
		// remove the last index if needed, increment the others
		if(history.length>=size)history.length=Math.max(0,size-1);
		history.unshift(text);
		index=history.length;
	}
	return {index,stored:history.slice()};
}
