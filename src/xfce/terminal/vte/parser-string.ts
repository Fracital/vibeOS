/*
 * Copyright (C) 2018 Christian Persch
 *
 * This library is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published
 * by the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * This library is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with this library.  If not, see <https://www.gnu.org/licenses/>.
 */

// VTE 0.76.6 src/parser-string.hh.
// Skipped: free (managed storage); init is the field initialization.
export const DEFAULT_CAPACITY = 1 << 7;
export const MAX_CAPACITY = 1 << 12;

export class SeqString {
	capacity = DEFAULT_CAPACITY;
	len = 0;
	buf = new Uint32Array(this.capacity);

	ensureCapacity(): boolean {
		if (this.len < this.capacity)
			return true;
		if (this.capacity >= MAX_CAPACITY)
			return false;
		this.capacity *= 2;
		const next = new Uint32Array(this.capacity);
		next.set(this.buf);
		this.buf = next;
		return true;
	}

	push(c: number): boolean {
		if (!this.ensureCapacity())
			return false;
		this.buf[this.len++] = c;
		return true;
	}

	finish(): void {}

	reset(): void {
		this.len = 0;
	}

	get(): Uint32Array {
		return this.buf.subarray(0, this.len);
	}
}
