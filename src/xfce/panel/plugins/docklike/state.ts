// xfce4-docklike-plugin 0.5.1, src/State.ipp. GPL-3.0-or-later.
// std::function members become optional callbacks; operator V() is get().

export class State<V> {
	private v!: V;
	private f: (value: V) => void = () => {};
	private readonly equal: (a: V, b: V) => boolean;

	// operator!= of the C++ value type: lists and the shared_ptr colors need
	// their own comparison, a shared_ptr compares by pointer
	constructor(equal: (a: V, b: V) => boolean = Object.is) {
		this.equal = equal;
	}

	setup(value: V, feedback: (value: V) => void): void {
		this.v = value;
		this.f = feedback;
	}

	set(value: V): void {
		const change = !this.equal(this.v, value);
		this.v = value;

		if (change)
			this.f(this.v);
	}

	get(): V { return this.v; }
}

export class LogicalState<V> {
	private v!: V;
	private e: () => V = () => this.v;
	private f: (value: V) => void = () => {};

	setup(value: V, evaluate: () => V, feedback: (value: V) => void): void {
		this.v = value;
		this.e = evaluate;
		this.f = feedback;
	}

	updateState(): void {
		const value = this.e();
		if (this.v !== value) {
			this.v = value;
			this.f(this.v);
		}
	}

	get(): V { return this.v; }
}

// std::list<std::string> operator==
export function listEqual(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((value, i) => value === b[i]);
}
