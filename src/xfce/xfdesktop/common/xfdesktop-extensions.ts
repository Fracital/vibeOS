// xfdesktop common/xfdesktop-extensions.c, 37729c47.
// SPDX-License-Identifier: GPL-2.0-or-later
// Pure. The icon view model keeps its items in a GList and appends with
// these helpers, which also hand back the new link and length so the
// model need not walk the list again.

/** A GList link. */
export interface GList<T> {
	data: T;
	next: GList<T> | null;
	prev: GList<T> | null;
}

// xfdesktop-extensions.c xfdesktop_g_list_last
export function xfdesktopGListLast<T>(list: GList<T> | null): { last: GList<T> | null; length: number } {
	let n = 0;
	if (list != null) {
		++n;
		while (list.next != null) {
			list = list.next;
			++n;
		}
	}
	return { last: list, length: n };
}

// xfdesktop-extensions.c xfdesktop_g_list_append
export function xfdesktopGListAppend<T>(list: GList<T> | null, data: T): { list: GList<T>; newLink: GList<T>; newLength: number } {
	const newList: GList<T> = { data, next: null, prev: null };
	let oldLength = 0;
	if (list != null) {
		const { last, length } = xfdesktopGListLast(list);
		oldLength = length;
		last!.next = newList;
		newList.prev = last;
	} else {
		newList.prev = null;
		list = newList;
	}
	return { list, newLink: newList, newLength: oldLength + 1 };
}
