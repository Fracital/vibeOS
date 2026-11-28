// xfce4-docklike-plugin 0.5.1, src/Store.ipp. GPL-3.0-or-later.
// Keys compare with ===: the C++ keys are pointers (shared_ptr<AppInfo>,
// XfwWindow*) or strings, so object identity is the same comparison.
// AutoPtr (unique_ptr with a deleter) has no counterpart: the garbage
// collector frees what it frees.

export class KeyStore<K, V> {
	readonly mList: [K, V][] = [];

	push(k: K, v: V): void { this.mList.unshift([k, v]); }

	// std::next (begin ()) on an empty list is end (), so an empty store
	// takes the pair as its only element
	pushSecond(k: K, v: V): void { this.mList.splice(Math.min(1, this.mList.length), 0, [k, v]); }

	pop(k: K): V | null {
		const i = this.mList.findIndex(o => o[0] === k);

		if (i >= 0) {
			const v = this.mList[i][1];
			this.mList.splice(i, 1);
			return v;
		}

		return null;
	}

	get(k: K): V | null {
		return this.mList.find(o => o[0] === k)?.[1] ?? null;
	}

	moveToStart(k: K): V | null {
		const v = this.pop(k);
		this.mList.unshift([k, v as V]);

		return v;
	}

	findIf(pred: (pair: [K, V]) => boolean): V | null {
		return this.mList.find(pred)?.[1] ?? null;
	}

	forEach(funct: (pair: [K, V]) => void): void {
		for (const pair of [...this.mList]) funct(pair);
	}

	clear(): [K, V][] { return this.mList.splice(0); }

	size(): number { return this.mList.length; }

	first(): V { return this.mList[0][1]; }
}

export class StoreMap<K, V> {
	private readonly mMap = new Map<K, V>();

	set(k: K, v: V): void { this.mMap.set(k, v); }

	get(k: K): V | null { return this.mMap.get(k) ?? null; }

	remove(k: K): void { this.mMap.delete(k); }

	clear(): void { this.mMap.clear(); }
}

export class StoreList<V> {
	private readonly mList: V[] = [];

	push(v: V): void { this.mList.push(v); }

	// std::list::remove erases every element equal to v
	pop(v: V): void {
		for (let i = this.mList.length - 1; i >= 0; i--) if (this.mList[i] === v) this.mList.splice(i, 1);
	}

	get(index: number): V { return this.mList[index]; }

	// std::distance to end () when v is missing: the size
	getIndex(v: V): number {
		const i = this.mList.indexOf(v);
		return i < 0 ? this.mList.length : i;
	}

	findIf(pred: (v: V) => boolean): V | null {
		return this.mList.find(pred) ?? null;
	}

	forEach(funct: (v: V) => void): void { for (const v of [...this.mList]) funct(v); }

	size(): number { return this.mList.length; }

	toArray(): readonly V[] { return this.mList; }
}
