// Systemwide native Electron/Node module shims for vibeOS.
// Provides functional in-browser/sandbox implementations for common native addons
// used by desktop Electron applications (VS Code, Vesktop, etc.).

class ShimEmitter {
	private _listeners = new Map<string | symbol, Array<{ fn: (...args: unknown[]) => void; once: boolean }>>();

	public on(event: string | symbol, listener: (...args: unknown[]) => void): this {
		return this.addListener(event, listener);
	}

	public addListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		let list = this._listeners.get(event);
		if (!list) {
			list = [];
			this._listeners.set(event, list);
		}
		list.push({ fn: listener, once: false });
		return this;
	}

	public once(event: string | symbol, listener: (...args: unknown[]) => void): this {
		let list = this._listeners.get(event);
		if (!list) {
			list = [];
			this._listeners.set(event, list);
		}
		list.push({ fn: listener, once: true });
		return this;
	}

	public off(event: string | symbol, listener: (...args: unknown[]) => void): this {
		return this.removeListener(event, listener);
	}

	public removeListener(event: string | symbol, listener: (...args: unknown[]) => void): this {
		const list = this._listeners.get(event);
		if (!list) return this;
		const idx = list.findIndex((item) => item.fn === listener);
		if (idx !== -1) list.splice(idx, 1);
		if (list.length === 0) this._listeners.delete(event);
		return this;
	}

	public removeAllListeners(event?: string | symbol): this {
		if (event === undefined) this._listeners.clear();
		else this._listeners.delete(event);
		return this;
	}

	public emit(event: string | symbol, ...args: unknown[]): boolean {
		const list = this._listeners.get(event);
		if (!list || list.length === 0) return false;
		for (const item of [...list]) {
			if (item.once) this.removeListener(event, item.fn);
			item.fn.apply(this, args);
		}
		return true;
	}

	public listenerCount(event: string | symbol): number {
		return this._listeners.get(event)?.length ?? 0;
	}
}

export interface NativeModuleShimsOptions {
	appId?: string;
	openExternal?: (url: string) => Promise<void> | void;
}

// ---------------------------------------------------------------------------
// 1. node-pty (hookable PTY backend so vibeOS can wire real kernel PTYs)
// ---------------------------------------------------------------------------

export interface IPtyExitEvent {
	exitCode: number;
	signal?: number;
}

export interface IPtyDisposable {
	dispose(): void;
}

export interface IPtySpawnOptions {
	name?: string;
	cols?: number;
	rows?: number;
	cwd?: string;
	env?: Record<string, string | undefined>;
	encoding?: string | null;
	handleFlowControl?: boolean;
	useConpty?: boolean;
}

export interface IPty {
	readonly pid: number;
	readonly cols: number;
	readonly rows: number;
	readonly process: string;
	handleFlowControl: boolean;
	onData: (listener: (data: string) => void) => IPtyDisposable;
	onExit: (listener: (e: IPtyExitEvent) => void) => IPtyDisposable;
	write(data: string): void;
	resize(columns: number, rows: number): void;
	clear(): void;
	kill(signal?: string): void;
	pause(): void;
	resume(): void;
	on(event: string, listener: (...args: unknown[]) => void): this;
	removeListener(event: string, listener: (...args: unknown[]) => void): this;
}

export type PtyBackendSpawner = (
	file: string,
	args: string[] | string,
	options: IPtySpawnOptions
) => IPty;

let registeredPtyBackend: PtyBackendSpawner | null = null;
let nextPtyPid = 4000;

export function registerPtyBackend(spawner: PtyBackendSpawner | null): void {
	registeredPtyBackend = spawner;
}

export function getPtyBackend(): PtyBackendSpawner | null {
	return registeredPtyBackend;
}

class DefaultPtyShim extends ShimEmitter implements IPty {
	public readonly pid: number;
	public cols: number;
	public rows: number;
	public process: string;
	public handleFlowControl: boolean;
	private paused = false;
	private closed = false;
	private pendingData: string[] = [];

	public constructor(file: string, _args: string[] | string, options: IPtySpawnOptions = {}) {
		super();
		this.pid = nextPtyPid++;
		this.cols = options.cols ?? 80;
		this.rows = options.rows ?? 24;
		this.process = file || '/bin/sh';
		this.handleFlowControl = Boolean(options.handleFlowControl);
	}

	public onData = (listener: (data: string) => void): IPtyDisposable => {
		const wrapped = (chunk: unknown) => listener(String(chunk));
		this.on('data', wrapped);
		return {
			dispose: () => {
				this.removeListener('data', wrapped);
			},
		};
	};

	public onExit = (listener: (e: IPtyExitEvent) => void): IPtyDisposable => {
		const wrapped = (ev: unknown) => listener(ev as IPtyExitEvent);
		this.on('exit', wrapped);
		return {
			dispose: () => {
				this.removeListener('exit', wrapped);
			},
		};
	};

	public write(data: string): void {
		if (this.closed) return;
		if (this.paused) {
			this.pendingData.push(data);
			return;
		}
		this.emit('data', data);
	}

	public resize(columns: number, rows: number): void {
		if (columns > 0) this.cols = Math.floor(columns);
		if (rows > 0) this.rows = Math.floor(rows);
	}

	public clear(): void {
		if (this.closed) return;
		this.emit('data', '\x1b[2J\x1b[H');
	}

	public pause(): void {
		this.paused = true;
	}

	public resume(): void {
		if (!this.paused) return;
		this.paused = false;
		const queued = this.pendingData.splice(0);
		for (const chunk of queued) {
			this.emit('data', chunk);
		}
	}

	public kill(_signal?: string): void {
		if (this.closed) return;
		this.closed = true;
		queueMicrotask(() => {
			this.emit('exit', { exitCode: 0, signal: 0 });
		});
	}
}

function createNodePtyShim() {
	return {
		spawn: (file: string, args: string[] | string = [], options: IPtySpawnOptions = {}): IPty => {
			if (registeredPtyBackend) {
				return registeredPtyBackend(file, args, options);
			}
			return new DefaultPtyShim(file, args, options);
		},
		registerBackend: registerPtyBackend,
	};
}

// ---------------------------------------------------------------------------
// 2. SQLite3 / @vscode/sqlite3 / better-sqlite3 in-memory + localStorage engine
// ---------------------------------------------------------------------------

type SqlRow = Record<string, unknown>;

interface SqlTable {
	name: string;
	columns: string[];
	primaryKey: string | null;
	rows: SqlRow[];
}

interface SqlDatabaseState {
	tables: Map<string, SqlTable>;
}

const sqliteDatabases = new Map<string, SqlDatabaseState>();

function normalizeTableName(raw: string): string {
	return raw.trim().replace(/^["'`\[]|["'`\]]$/g, '');
}

function splitTopLevelCommas(str: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let quote: string | null = null;
	let current = '';
	for (let i = 0; i < str.length; i++) {
		const ch = str[i];
		if (quote) {
			current += ch;
			if (ch === quote && str[i + 1] === quote) {
				current += str[++i];
			} else if (ch === quote) {
				quote = null;
			}
		} else if (ch === "'" || ch === '"') {
			quote = ch;
			current += ch;
		} else if (ch === '(') {
			depth++;
			current += ch;
		} else if (ch === ')') {
			depth = Math.max(0, depth - 1);
			current += ch;
		} else if (ch === ',' && depth === 0) {
			parts.push(current.trim());
			current = '';
		} else {
			current += ch;
		}
	}
	if (current.trim().length > 0) {
		parts.push(current.trim());
	}
	return parts;
}

function parseSqlLiteral(token: string, params: unknown[], paramIdx: { i: number }, namedParams: Record<string, unknown> | null): unknown {
	const t = token.trim();
	if (t === '?') {
		return params[paramIdx.i++];
	}
	if (/^\$\d+$/.test(t)) {
		const idx = parseInt(t.slice(1), 10) - 1;
		return params[idx];
	}
	if (/^[:@$][a-zA-Z_]\w*$/.test(t)) {
		if (namedParams) {
			if (t in namedParams) return namedParams[t];
			const bare = t.slice(1);
			if (bare in namedParams) return namedParams[bare];
		}
		return params[paramIdx.i++];
	}
	if (/^null$/i.test(t)) return null;
	if (/^true$/i.test(t)) return 1;
	if (/^false$/i.test(t)) return 0;
	if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
		const q = t[0];
		return t.slice(1, -1).replace(new RegExp(q + q, 'g'), q);
	}
	if (/^[+-]?\d+(\.\d+)?$/.test(t)) {
		return Number(t);
	}
	return t;
}

function matchLikePattern(value: string, pattern: string): boolean {
	const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const regexStr = '^' + escaped.replace(/%/g, '.*').replace(/_/g, '.') + '$';
	return new RegExp(regexStr, 'i').test(value);
}

function evaluateWhereClause(
	row: SqlRow,
	whereClause: string | undefined,
	params: unknown[],
	paramIdx: { i: number },
	namedParams: Record<string, unknown> | null
): boolean {
	if (!whereClause || !whereClause.trim()) return true;
	const clauses = whereClause.split(/\s+AND\s+/i);
	for (const rawClause of clauses) {
		const clause = rawClause.trim().replace(/^\((.*)\)$/, '$1').trim();
		const inMatch = clause.match(/^["'`]?(\w+)["'`]?\s+IN\s*\(([^)]*)\)$/i);
		if (inMatch) {
			const col = inMatch[1];
			const listTokens = splitTopLevelCommas(inMatch[2]);
			const listValues = listTokens.map((tok) => parseSqlLiteral(tok, params, paramIdx, namedParams));
			if (!listValues.some((v) => v === row[col])) return false;
			continue;
		}
		const likeMatch = clause.match(/^["'`]?(\w+)["'`]?\s+LIKE\s+(.+)$/i);
		if (likeMatch) {
			const col = likeMatch[1];
			const pat = String(parseSqlLiteral(likeMatch[2], params, paramIdx, namedParams) ?? '');
			if (!matchLikePattern(String(row[col] ?? ''), pat)) return false;
			continue;
		}
		const isNullMatch = clause.match(/^["'`]?(\w+)["'`]?\s+IS\s+(NOT\s+)?NULL$/i);
		if (isNullMatch) {
			const col = isNullMatch[1];
			const isNot = Boolean(isNullMatch[2]);
			const isNull = row[col] === null || row[col] === undefined;
			if (isNot ? isNull : !isNull) return false;
			continue;
		}
		const cmpMatch = clause.match(/^["'`]?(\w+)["'`]?\s*(=|!=|<>|<=|>=|<|>)\s*(.+)$/);
		if (cmpMatch) {
			const col = cmpMatch[1];
			const op = cmpMatch[2];
			const rhs = parseSqlLiteral(cmpMatch[3], params, paramIdx, namedParams);
			const lhs = row[col];
			if (op === '=' && lhs !== rhs) return false;
			if ((op === '!=' || op === '<>') && lhs === rhs) return false;
			if (op === '<' && !(Number(lhs) < Number(rhs))) return false;
			if (op === '>' && !(Number(lhs) > Number(rhs))) return false;
			if (op === '<=' && !(Number(lhs) <= Number(rhs))) return false;
			if (op === '>=' && !(Number(lhs) >= Number(rhs))) return false;
			continue;
		}
	}
	return true;
}

class SqliteEngine {
	private readonly dbKey: string;
	private readonly persistent: boolean;
	private readonly state: SqlDatabaseState;
	private readonly storageKey: string;

	public constructor(filename: string, appId = 'default') {
		this.dbKey = !filename || filename === ':memory:' ? `:memory:${Math.random().toString(36).slice(2)}` : filename;
		this.persistent = Boolean(filename && filename !== ':memory:');
		this.storageKey = `vibeos:sqlite:${appId}:${this.dbKey}`;

		let existing = sqliteDatabases.get(this.dbKey);
		if (!existing) {
			existing = { tables: new Map<string, SqlTable>() };
			if (this.persistent) {
				this.hydrate(existing);
			}
			sqliteDatabases.set(this.dbKey, existing);
		}
		this.state = existing;
	}

	private hydrate(state: SqlDatabaseState): void {
		try {
			if (typeof localStorage === 'undefined') return;
			const raw = localStorage.getItem(this.storageKey);
			if (!raw) return;
			const parsed = JSON.parse(raw) as Array<{
				name: string;
				columns: string[];
				primaryKey: string | null;
				rows: SqlRow[];
			}>;
			if (!Array.isArray(parsed)) return;
			for (const tbl of parsed) {
				if (tbl && typeof tbl.name === 'string') {
					state.tables.set(tbl.name.toLowerCase(), {
						name: tbl.name,
						columns: Array.isArray(tbl.columns) ? tbl.columns : ['key', 'value'],
						primaryKey: tbl.primaryKey ?? null,
						rows: Array.isArray(tbl.rows) ? tbl.rows : [],
					});
				}
			}
		} catch {
			// Ignore localStorage read/parse errors.
		}
	}

	private persist(): void {
		if (!this.persistent) return;
		try {
			if (typeof localStorage === 'undefined') return;
			const serialized = [...this.state.tables.values()].map((t) => ({
				name: t.name,
				columns: t.columns,
				primaryKey: t.primaryKey,
				rows: t.rows,
			}));
			const json = JSON.stringify(serialized);
			if (json.length <= 2 * 1024 * 1024) {
				localStorage.setItem(this.storageKey, json);
			}
		} catch {
			// Ignore localStorage quota/security errors.
		}
	}

	private normalizeParams(rawParams: unknown[]): { positional: unknown[]; named: Record<string, unknown> | null } {
		if (
			rawParams.length === 1 &&
			rawParams[0] &&
			typeof rawParams[0] === 'object' &&
			!Array.isArray(rawParams[0]) &&
			!(rawParams[0] instanceof Uint8Array)
		) {
			return { positional: [], named: rawParams[0] as Record<string, unknown> };
		}
		if (rawParams.length === 1 && Array.isArray(rawParams[0])) {
			return { positional: rawParams[0] as unknown[], named: null };
		}
		return { positional: rawParams, named: null };
	}

	private getOrCreateTable(name: string): SqlTable {
		const lower = name.toLowerCase();
		let tbl = this.state.tables.get(lower);
		if (!tbl) {
			tbl = { name, columns: ['key', 'value'], primaryKey: 'key', rows: [] };
			this.state.tables.set(lower, tbl);
		}
		return tbl;
	}

	public executeSingle(
		rawSql: string,
		rawParams: unknown[] = []
	): { rows: SqlRow[]; changes: number; lastID: number } {
		const sql = rawSql.trim().replace(/;+$/, '').trim();
		if (!sql) return { rows: [], changes: 0, lastID: 0 };

		const { positional, named } = this.normalizeParams(rawParams);

		// Transactions & maintenance no-ops
		if (/^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE|VACUUM|ANALYZE|CREATE\s+(?:UNIQUE\s+)?INDEX|DROP\s+INDEX)\b/i.test(sql)) {
			return { rows: [], changes: 0, lastID: 0 };
		}

		// PRAGMA
		const pragmaMatch = sql.match(/^PRAGMA\s+([a-zA-Z_]\w*)(?:\s*=\s*(.+))?$/i);
		if (pragmaMatch) {
			const key = pragmaMatch[1].toLowerCase();
			if (key === 'journal_mode') return { rows: [{ journal_mode: 'wal' }], changes: 0, lastID: 0 };
			if (key === 'user_version') return { rows: [{ user_version: 1 }], changes: 0, lastID: 0 };
			if (key === 'integrity_check' || key === 'quick_check') {
				return { rows: [{ [key]: 'ok' }], changes: 0, lastID: 0 };
			}
			return { rows: [], changes: 0, lastID: 0 };
		}

		// CREATE TABLE
		const createMatch = sql.match(/^CREATE\s+(?:TEMP\s+|TEMPORARY\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([^\s(]+)\s*\(([\s\S]+)\)$/i);
		if (createMatch) {
			const tableName = normalizeTableName(createMatch[1]);
			const lower = tableName.toLowerCase();
			if (!this.state.tables.has(lower)) {
				const defs = splitTopLevelCommas(createMatch[2]);
				const columns: string[] = [];
				let primaryKey: string | null = null;
				for (const def of defs) {
					const pkConstraint = def.match(/^PRIMARY\s+KEY\s*\(\s*["'`]?(\w+)["'`]?/i);
					if (pkConstraint) {
						primaryKey = pkConstraint[1];
						continue;
					}
					if (/^(CONSTRAINT|UNIQUE|FOREIGN|CHECK)\b/i.test(def)) continue;
					const colMatch = def.match(/^["'`\[]?(\w+)["'`\]]?/);
					if (colMatch) {
						const col = colMatch[1];
						columns.push(col);
						if (/PRIMARY\s+KEY/i.test(def)) {
							primaryKey = col;
						}
					}
				}
				this.state.tables.set(lower, {
					name: tableName,
					columns: columns.length > 0 ? columns : ['key', 'value'],
					primaryKey: primaryKey ?? (columns.includes('key') ? 'key' : columns[0] ?? null),
					rows: [],
				});
				this.persist();
			}
			return { rows: [], changes: 0, lastID: 0 };
		}

		// DROP TABLE
		const dropMatch = sql.match(/^DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([^\s;]+)/i);
		if (dropMatch) {
			const tableName = normalizeTableName(dropMatch[1]);
			this.state.tables.delete(tableName.toLowerCase());
			this.persist();
			return { rows: [], changes: 0, lastID: 0 };
		}

		// INSERT [OR REPLACE | OR IGNORE] INTO
		const insertMatch = sql.match(
			/^INSERT\s+(?:OR\s+(REPLACE|IGNORE)\s+)?INTO\s+([^\s(]+)\s*(?:\(([^)]*)\))?\s*VALUES\s*([\s\S]+)$/i
		);
		if (insertMatch) {
			const conflictMode = (insertMatch[1] || '').toUpperCase();
			const tableName = normalizeTableName(insertMatch[2]);
			const tbl = this.getOrCreateTable(tableName);
			const cols = insertMatch[3]
				? splitTopLevelCommas(insertMatch[3]).map(normalizeTableName)
				: tbl.columns;

			const paramIdx = { i: 0 };
			const valuesPart = insertMatch[4].trim();
			// Support multiple value tuples: (a, b), (c, d)
			const tuples: string[] = [];
			let depth = 0;
			let quote: string | null = null;
			let start = -1;
			for (let i = 0; i < valuesPart.length; i++) {
				const ch = valuesPart[i];
				if (quote) {
					if (ch === quote && valuesPart[i + 1] === quote) {
						i++;
					} else if (ch === quote) {
						quote = null;
					}
				} else if (ch === "'" || ch === '"') {
					quote = ch;
				} else if (ch === '(') {
					if (depth === 0) start = i + 1;
					depth++;
				} else if (ch === ')') {
					depth--;
					if (depth === 0 && start !== -1) {
						tuples.push(valuesPart.slice(start, i));
						start = -1;
					}
				}
			}

			let changes = 0;
			for (const tuple of tuples) {
				const rawVals = splitTopLevelCommas(tuple);
				const row: SqlRow = {};
				for (let c = 0; c < cols.length; c++) {
					row[cols[c]] =
						c < rawVals.length ? parseSqlLiteral(rawVals[c], positional, paramIdx, named) : null;
				}
				const pk = tbl.primaryKey;
				if (pk && pk in row) {
					const existingIdx = tbl.rows.findIndex((r) => r[pk] === row[pk]);
					if (existingIdx !== -1) {
						if (conflictMode === 'IGNORE') continue;
						tbl.rows[existingIdx] = { ...tbl.rows[existingIdx], ...row };
						changes++;
						continue;
					}
				}
				tbl.rows.push(row);
				changes++;
			}
			this.persist();
			return { rows: [], changes, lastID: tbl.rows.length };
		}

		// UPDATE
		const updateMatch = sql.match(/^UPDATE\s+([^\s]+)\s+SET\s+([\s\S]+?)(?:\s+WHERE\s+([\s\S]+))?$/i);
		if (updateMatch) {
			const tableName = normalizeTableName(updateMatch[1]);
			const tbl = this.state.tables.get(tableName.toLowerCase());
			if (!tbl) return { rows: [], changes: 0, lastID: 0 };
			const assignments = splitTopLevelCommas(updateMatch[2]);
			const whereClause = updateMatch[3];
			const paramIdx = { i: 0 };
			const setPairs: Array<{ col: string; value: unknown }> = [];
			for (const assign of assignments) {
				const eqIdx = assign.indexOf('=');
				if (eqIdx === -1) continue;
				const col = normalizeTableName(assign.slice(0, eqIdx));
				const val = parseSqlLiteral(assign.slice(eqIdx + 1), positional, paramIdx, named);
				setPairs.push({ col, value: val });
			}
			const whereParamStart = paramIdx.i;
			let changes = 0;
			for (const row of tbl.rows) {
				const rowIdx = { i: whereParamStart };
				if (evaluateWhereClause(row, whereClause, positional, rowIdx, named)) {
					for (const pair of setPairs) {
						row[pair.col] = pair.value;
					}
					changes++;
				}
			}
			this.persist();
			return { rows: [], changes, lastID: 0 };
		}

		// DELETE
		const deleteMatch = sql.match(/^DELETE\s+FROM\s+([^\s]+)(?:\s+WHERE\s+([\s\S]+))?$/i);
		if (deleteMatch) {
			const tableName = normalizeTableName(deleteMatch[1]);
			const tbl = this.state.tables.get(tableName.toLowerCase());
			if (!tbl) return { rows: [], changes: 0, lastID: 0 };
			const whereClause = deleteMatch[2];
			const before = tbl.rows.length;
			tbl.rows = tbl.rows.filter((row) => !evaluateWhereClause(row, whereClause, positional, { i: 0 }, named));
			const changes = before - tbl.rows.length;
			if (changes > 0) this.persist();
			return { rows: [], changes, lastID: 0 };
		}

		// SELECT
		const selectMatch = sql.match(
			/^SELECT\s+([\s\S]+?)\s+FROM\s+([^\s]+)(?:\s+WHERE\s+([\s\S]+?))?(?:\s+ORDER\s+BY\s+([\s\S]+?))?(?:\s+LIMIT\s+(\d+))?$/i
		);
		if (selectMatch) {
			const selectList = selectMatch[1].trim();
			const tableName = normalizeTableName(selectMatch[2]);
			const whereClause = selectMatch[3];
			const orderClause = selectMatch[4];
			const limit = selectMatch[5] ? parseInt(selectMatch[5], 10) : undefined;

			if (tableName.toLowerCase() === 'sqlite_master') {
				const masterRows = [...this.state.tables.values()].map((t) => ({
					type: 'table',
					name: t.name,
					tbl_name: t.name,
					sql: `CREATE TABLE ${t.name} (${t.columns.join(', ')})`,
				}));
				const filtered = masterRows.filter((r) => evaluateWhereClause(r, whereClause, positional, { i: 0 }, named));
				return { rows: limit !== undefined ? filtered.slice(0, limit) : filtered, changes: 0, lastID: 0 };
			}

			const tbl = this.state.tables.get(tableName.toLowerCase());
			if (!tbl) return { rows: [], changes: 0, lastID: 0 };

			let matched = tbl.rows.filter((row) => evaluateWhereClause(row, whereClause, positional, { i: 0 }, named));

			if (/^COUNT\s*\(\s*\*\s*\)/i.test(selectList)) {
				const aliasMatch = selectList.match(/\s+AS\s+["'`]?(\w+)["'`]?$/i);
				const colName = aliasMatch ? aliasMatch[1] : 'COUNT(*)';
				return { rows: [{ [colName]: matched.length }], changes: 0, lastID: 0 };
			}

			if (orderClause) {
				const orderMatch = orderClause.trim().match(/^["'`]?(\w+)["'`]?(?:\s+(ASC|DESC))?/i);
				if (orderMatch) {
					const col = orderMatch[1];
					const desc = orderMatch[2]?.toUpperCase() === 'DESC';
					matched = [...matched].sort((a, b) => {
						const av = String(a[col] ?? '');
						const bv = String(b[col] ?? '');
						return desc ? bv.localeCompare(av) : av.localeCompare(bv);
					});
				}
			}

			if (limit !== undefined) {
				matched = matched.slice(0, limit);
			}

			if (selectList === '*') {
				return { rows: matched.map((r) => ({ ...r })), changes: 0, lastID: 0 };
			}

			const projections = splitTopLevelCommas(selectList).map((item) => {
				const alias = item.match(/^["'`]?(\w+)["'`]?\s+AS\s+["'`]?(\w+)["'`]?$/i);
				if (alias) return { src: alias[1], dst: alias[2] };
				const col = normalizeTableName(item);
				return { src: col, dst: col };
			});

			const projected = matched.map((r) => {
				const out: SqlRow = {};
				for (const p of projections) {
					out[p.dst] = r[p.src];
				}
				return out;
			});
			return { rows: projected, changes: 0, lastID: 0 };
		}

		return { rows: [], changes: 0, lastID: 0 };
	}

	public execScript(script: string): void {
		const statements = script.split(';');
		for (const stmt of statements) {
			if (stmt.trim()) {
				this.executeSingle(stmt);
			}
		}
	}
}

function splitSqliteArgs(args: unknown[]): { params: unknown[]; cb?: (...cbArgs: unknown[]) => void } {
	if (args.length === 0) return { params: [] };
	const last = args[args.length - 1];
	if (typeof last === 'function') {
		return {
			params: args.slice(0, -1),
			cb: last as (...cbArgs: unknown[]) => void,
		};
	}
	return { params: args };
}

function createSqlite3Module(appId = 'default') {
	class StatementShim extends ShimEmitter {
		private readonly engine: SqliteEngine;
		private readonly sql: string;
		private boundParams: unknown[] = [];

		public constructor(engine: SqliteEngine, sql: string, params: unknown[] = []) {
			super();
			this.engine = engine;
			this.sql = sql;
			this.boundParams = params;
		}

		public bind(...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			this.boundParams = params;
			if (cb) queueMicrotask(() => cb(null));
			return this;
		}

		public reset(cb?: (err: Error | null) => void): this {
			if (cb) queueMicrotask(() => cb(null));
			return this;
		}

		public finalize(cb?: (err: Error | null) => void): this {
			if (cb) queueMicrotask(() => cb(null));
			return this;
		}

		public run(...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			const effective = params.length > 0 ? params : this.boundParams;
			try {
				const res = this.engine.executeSingle(this.sql, effective);
				if (cb) {
					queueMicrotask(() => cb.call({ lastID: res.lastID, changes: res.changes }, null));
				}
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err));
			}
			return this;
		}

		public get(...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			const effective = params.length > 0 ? params : this.boundParams;
			try {
				const res = this.engine.executeSingle(this.sql, effective);
				if (cb) queueMicrotask(() => cb(null, res.rows[0]));
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err));
			}
			return this;
		}

		public all(...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			const effective = params.length > 0 ? params : this.boundParams;
			try {
				const res = this.engine.executeSingle(this.sql, effective);
				if (cb) queueMicrotask(() => cb(null, res.rows));
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err));
			}
			return this;
		}

		public each(...args: unknown[]): this {
			let completeCb: ((err: Error | null, count: number) => void) | undefined;
			let rowCb: ((err: Error | null, row: SqlRow) => void) | undefined;
			const rest = [...args];
			if (rest.length >= 2 && typeof rest[rest.length - 1] === 'function' && typeof rest[rest.length - 2] === 'function') {
				completeCb = rest.pop() as (err: Error | null, count: number) => void;
				rowCb = rest.pop() as (err: Error | null, row: SqlRow) => void;
			} else if (rest.length >= 1 && typeof rest[rest.length - 1] === 'function') {
				rowCb = rest.pop() as (err: Error | null, row: SqlRow) => void;
			}
			const effective = rest.length > 0 ? rest : this.boundParams;
			try {
				const res = this.engine.executeSingle(this.sql, effective);
				queueMicrotask(() => {
					for (const row of res.rows) {
						rowCb?.(null, row);
					}
					completeCb?.(null, res.rows.length);
				});
			} catch (err) {
				queueMicrotask(() => {
					rowCb?.(err as Error, {});
					completeCb?.(err as Error, 0);
				});
			}
			return this;
		}
	}

	class DatabaseShim extends ShimEmitter {
		private readonly engine: SqliteEngine;
		public open = true;

		public constructor(filename: string, modeOrCb?: number | ((err: Error | null) => void), cb?: (err: Error | null) => void) {
			super();
			this.engine = new SqliteEngine(filename, appId);
			const callback = typeof modeOrCb === 'function' ? modeOrCb : cb;
			queueMicrotask(() => {
				this.emit('open');
				callback?.(null);
			});
		}

		public run(sql: string, ...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			try {
				const res = this.engine.executeSingle(sql, params);
				if (cb) {
					queueMicrotask(() => cb.call({ lastID: res.lastID, changes: res.changes }, null));
				}
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err));
			}
			return this;
		}

		public get(sql: string, ...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			try {
				const res = this.engine.executeSingle(sql, params);
				if (cb) queueMicrotask(() => cb(null, res.rows[0]));
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err));
			}
			return this;
		}

		public all(sql: string, ...args: unknown[]): this {
			const { params, cb } = splitSqliteArgs(args);
			try {
				const res = this.engine.executeSingle(sql, params);
				if (cb) queueMicrotask(() => cb(null, res.rows));
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err));
			}
			return this;
		}

		public each(sql: string, ...args: unknown[]): this {
			const stmt = new StatementShim(this.engine, sql);
			stmt.each(...args);
			return this;
		}

		public exec(sql: string, cb?: (err: Error | null) => void): this {
			try {
				this.engine.execScript(sql);
				if (cb) queueMicrotask(() => cb(null));
			} catch (err) {
				if (cb) queueMicrotask(() => cb(err as Error));
			}
			return this;
		}

		public prepare(sql: string, ...args: unknown[]): StatementShim {
			const { params, cb } = splitSqliteArgs(args);
			const stmt = new StatementShim(this.engine, sql, params);
			if (cb) queueMicrotask(() => cb(null));
			return stmt;
		}

		public serialize(cb?: () => void): this {
			if (cb) cb();
			return this;
		}

		public parallelize(cb?: () => void): this {
			if (cb) cb();
			return this;
		}

		public configure(_option: string, _value: unknown): this {
			return this;
		}

		public close(cb?: (err: Error | null) => void): this {
			this.open = false;
			queueMicrotask(() => {
				this.emit('close');
				cb?.(null);
			});
			return this;
		}
	}

	const mod = {
		Database: DatabaseShim,
		Statement: StatementShim,
		OPEN_READONLY: 1,
		OPEN_READWRITE: 2,
		OPEN_CREATE: 4,
		OPEN_FULLMUTEX: 0x10000,
		OPEN_URI: 0x00040,
		OPEN_SHAREDCACHE: 0x20000,
		OPEN_PRIVATECACHE: 0x40000,
		cached: {
			Database: DatabaseShim,
		},
		verbose: () => mod,
	};
	return { ...mod, default: mod };
}

function createBetterSqlite3Module(appId = 'default') {
	class BetterSqlite3Database {
		private readonly engine: SqliteEngine;
		public open = true;
		public readonly inTransaction = false;
		public readonly memory: boolean;
		public readonly name: string;

		public constructor(filename: string, _options?: Record<string, unknown>) {
			this.name = filename;
			this.memory = !filename || filename === ':memory:';
			this.engine = new SqliteEngine(filename, appId);
		}

		public prepare(sql: string) {
			const engine = this.engine;
			let pluckMode = false;
			const stmt = {
				source: sql,
				pluck: (toggle = true) => {
					pluckMode = toggle;
					return stmt;
				},
				raw: () => stmt,
				expand: () => stmt,
				bind: () => stmt,
				run: (...params: unknown[]) => {
					const res = engine.executeSingle(sql, params);
					return { changes: res.changes, lastInsertRowid: res.lastID };
				},
				get: (...params: unknown[]) => {
					const res = engine.executeSingle(sql, params);
					const row = res.rows[0];
					if (row === undefined) return undefined;
					return pluckMode ? Object.values(row)[0] : row;
				},
				all: (...params: unknown[]) => {
					const res = engine.executeSingle(sql, params);
					return pluckMode ? res.rows.map((r) => Object.values(r)[0]) : res.rows;
				},
				iterate: function* (...params: unknown[]) {
					const res = engine.executeSingle(sql, params);
					for (const row of res.rows) {
						yield pluckMode ? Object.values(row)[0] : row;
					}
				},
			};
			return stmt;
		}

		public exec(sql: string): this {
			this.engine.execScript(sql);
			return this;
		}

		public pragma(str: string, options?: { simple?: boolean }): unknown {
			const res = this.engine.executeSingle(`PRAGMA ${str}`);
			if (options?.simple) {
				const first = res.rows[0];
				return first ? Object.values(first)[0] : undefined;
			}
			return res.rows;
		}

		public transaction<T extends (...args: unknown[]) => unknown>(fn: T): T {
			return ((...args: unknown[]) => fn(...args)) as T;
		}

		public close(): this {
			this.open = false;
			return this;
		}
	}

	return Object.assign(BetterSqlite3Database, { default: BetterSqlite3Database });
}

// ---------------------------------------------------------------------------
// 3. @vscode/spdlog
// ---------------------------------------------------------------------------

function createSpdlogModule() {
	let globalLevel = 2;

	class SpdlogLogger {
		public readonly name: string;
		public readonly filePath: string;
		private level = globalLevel;

		public constructor(name = 'vscode', filePath = '', _maxFileSize = 0, _maxFiles = 0) {
			this.name = name;
			this.filePath = filePath;
		}

		public trace(_msg: string): void {}
		public debug(_msg: string): void {}
		public info(_msg: string): void {}
		public warn(_msg: string): void {}
		public error(_msg: string): void {}
		public critical(_msg: string): void {}
		public setLevel(level: number): void {
			this.level = level;
		}
		public getLevel(): number {
			return this.level;
		}
		public setPattern(_pattern: string): void {}
		public clearFormatters(): void {}
		public flush(): void {}
		public drop(): void {}
	}

	const mod = {
		version: '0.15.8',
		Logger: SpdlogLogger,
		RotatingLogger: SpdlogLogger,
		createRotatingLogger: async (name: string, filePath: string, maxFileSize: number, maxFiles: number) =>
			new SpdlogLogger(name, filePath, maxFileSize, maxFiles),
		createAsyncRotatingLogger: async (name: string, filePath: string, maxFileSize: number, maxFiles: number) =>
			new SpdlogLogger(name, filePath, maxFileSize, maxFiles),
		setFlushOn: (_level: number) => undefined,
		setLevel: (level: number) => {
			globalLevel = level;
		},
	};
	return { ...mod, default: mod };
}

// ---------------------------------------------------------------------------
// 4. @parcel/watcher, chokidar, fsevents
// ---------------------------------------------------------------------------

function createParcelWatcherModule() {
	const mod = {
		subscribe: async (_dir: string, _callback: unknown, _options?: unknown) => ({
			unsubscribe: async () => undefined,
		}),
		unsubscribe: async (_dir: string, _callback: unknown, _options?: unknown) => undefined,
		getEventsSince: async (_dir: string, _snapshotPath: string, _options?: unknown) => [] as unknown[],
		writeSnapshot: async (_dir: string, snapshotPath: string, _options?: unknown) => snapshotPath,
	};
	return { ...mod, default: mod };
}

function createChokidarModule() {
	class FSWatcherShim extends ShimEmitter {
		private watched = new Set<string>();

		public constructor(paths?: string | string[]) {
			super();
			if (typeof paths === 'string') this.watched.add(paths);
			else if (Array.isArray(paths)) {
				for (const p of paths) this.watched.add(p);
			}
			queueMicrotask(() => this.emit('ready'));
		}

		public add(paths: string | string[]): this {
			if (typeof paths === 'string') this.watched.add(paths);
			else if (Array.isArray(paths)) {
				for (const p of paths) this.watched.add(p);
			}
			return this;
		}

		public unwatch(paths: string | string[]): this {
			if (typeof paths === 'string') this.watched.delete(paths);
			else if (Array.isArray(paths)) {
				for (const p of paths) this.watched.delete(p);
			}
			return this;
		}

		public getWatched(): Record<string, string[]> {
			const out: Record<string, string[]> = {};
			for (const p of this.watched) out[p] = [];
			return out;
		}

		public async close(): Promise<void> {
			this.watched.clear();
			this.removeAllListeners();
		}
	}

	const mod = {
		FSWatcher: FSWatcherShim,
		watch: (paths: string | string[], _options?: unknown) => new FSWatcherShim(paths),
	};
	return { ...mod, default: mod };
}

function createFsEventsModule() {
	const mod = {
		watch: (_path: string, _handler: unknown) => async () => undefined,
		getInfo: (path: string, flags: number) => ({
			event: 'unknown',
			path,
			type: 'file',
			changes: { inode: false, finder: false, access: false, xattrs: false },
			flags,
		}),
	};
	return { ...mod, default: mod };
}

// ---------------------------------------------------------------------------
// 5. native-keymap
// ---------------------------------------------------------------------------

function createNativeKeymapModule() {
	const layout = {
		name: 'us',
		id: 'us',
		text: 'US',
		model: 'pc105',
		layout: 'us',
		variant: '',
		options: '',
		rules: 'evdev',
	};
	const keyMap: Record<string, { value: string; withShift: string; withAltGr: string; withShiftAltGr: string }> = {};
	for (let i = 0; i < 26; i++) {
		const lower = String.fromCharCode(97 + i);
		const upper = String.fromCharCode(65 + i);
		keyMap[`Key${upper}`] = { value: lower, withShift: upper, withAltGr: '', withShiftAltGr: '' };
	}
	const digits = [')', '!', '@', '#', '$', '%', '^', '&', '*', '('];
	for (let d = 0; d < 10; d++) {
		keyMap[`Digit${d}`] = { value: String(d), withShift: digits[d], withAltGr: '', withShiftAltGr: '' };
	}
	Object.assign(keyMap, {
		Minus: { value: '-', withShift: '_', withAltGr: '', withShiftAltGr: '' },
		Equal: { value: '=', withShift: '+', withAltGr: '', withShiftAltGr: '' },
		BracketLeft: { value: '[', withShift: '{', withAltGr: '', withShiftAltGr: '' },
		BracketRight: { value: ']', withShift: '}', withAltGr: '', withShiftAltGr: '' },
		Backslash: { value: '\\', withShift: '|', withAltGr: '', withShiftAltGr: '' },
		Semicolon: { value: ';', withShift: ':', withAltGr: '', withShiftAltGr: '' },
		Quote: { value: "'", withShift: '"', withAltGr: '', withShiftAltGr: '' },
		Backquote: { value: '`', withShift: '~', withAltGr: '', withShiftAltGr: '' },
		Comma: { value: ',', withShift: '<', withAltGr: '', withShiftAltGr: '' },
		Period: { value: '.', withShift: '>', withAltGr: '', withShiftAltGr: '' },
		Slash: { value: '/', withShift: '?', withAltGr: '', withShiftAltGr: '' },
	});

	const mod = {
		getCurrentKeyboardLayout: () => ({ ...layout }),
		getKeyMap: () => ({ ...keyMap }),
		onDidChangeKeyboardLayout: (_callback: () => void) => undefined,
		isISOKeyboard: () => false,
	};
	return { ...mod, default: mod };
}

// ---------------------------------------------------------------------------
// 6. @vscode/deviceid
// ---------------------------------------------------------------------------

let cachedDeviceId: string | null = null;

function generateUuid(): string {
	if (typeof globalThis.crypto?.randomUUID === 'function') {
		return globalThis.crypto.randomUUID();
	}
	return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
		const r = (Math.random() * 16) | 0;
		const v = ch === 'x' ? r : (r & 0x3) | 0x8;
		return v.toString(16);
	});
}

function createDeviceIdModule() {
	const key = 'vibeos:vscode:deviceid';
	const getDeviceId = async (): Promise<string> => {
		if (cachedDeviceId) return cachedDeviceId;
		try {
			if (typeof localStorage !== 'undefined') {
				const existing = localStorage.getItem(key);
				if (existing) {
					cachedDeviceId = existing;
					return existing;
				}
			}
		} catch {
			// Ignore localStorage access errors.
		}
		const id = generateUuid();
		cachedDeviceId = id;
		try {
			if (typeof localStorage !== 'undefined') {
				localStorage.setItem(key, id);
			}
		} catch {
			// Ignore localStorage write errors.
		}
		return id;
	};
	return { getDeviceId, default: { getDeviceId } };
}

// ---------------------------------------------------------------------------
// 7. keytar (in-memory + localStorage credential store)
// ---------------------------------------------------------------------------

function createKeytarModule(appId = 'default') {
	const storageKey = `vibeos:keytar:${appId}`;
	const creds = new Map<string, Map<string, string>>();

	const hydrate = () => {
		try {
			if (typeof localStorage === 'undefined') return;
			const raw = localStorage.getItem(storageKey);
			if (!raw) return;
			const parsed = JSON.parse(raw) as Record<string, Record<string, string>>;
			for (const [service, accounts] of Object.entries(parsed)) {
				const map = new Map<string, string>();
				for (const [account, password] of Object.entries(accounts)) {
					map.set(account, password);
				}
				creds.set(service, map);
			}
		} catch {
			// Ignore localStorage parse errors.
		}
	};

	const persist = () => {
		try {
			if (typeof localStorage === 'undefined') return;
			const out: Record<string, Record<string, string>> = {};
			for (const [service, map] of creds.entries()) {
				out[service] = Object.fromEntries(map.entries());
			}
			localStorage.setItem(storageKey, JSON.stringify(out));
		} catch {
			// Ignore localStorage write errors.
		}
	};

	hydrate();

	const mod = {
		getPassword: async (service: string, account: string): Promise<string | null> => {
			return creds.get(service)?.get(account) ?? null;
		},
		setPassword: async (service: string, account: string, password: string): Promise<void> => {
			let map = creds.get(service);
			if (!map) {
				map = new Map();
				creds.set(service, map);
			}
			map.set(account, password);
			persist();
		},
		deletePassword: async (service: string, account: string): Promise<boolean> => {
			const map = creds.get(service);
			if (!map) return false;
			const deleted = map.delete(account);
			if (map.size === 0) creds.delete(service);
			if (deleted) persist();
			return deleted;
		},
		findCredentials: async (service: string): Promise<Array<{ account: string; password: string }>> => {
			const map = creds.get(service);
			if (!map) return [];
			return [...map.entries()].map(([account, password]) => ({ account, password }));
		},
		findPassword: async (service: string): Promise<string | null> => {
			const map = creds.get(service);
			if (!map) return null;
			for (const password of map.values()) return password;
			return null;
		},
	};
	return { ...mod, default: mod };
}

// ---------------------------------------------------------------------------
// 8. electron-store (in-memory + localStorage JSON store)
// ---------------------------------------------------------------------------

function createElectronStoreModule(appId = 'default') {
	class ElectronStoreShim {
		public readonly path: string;
		private readonly storageKey: string;
		private data: Record<string, unknown>;
		private readonly listeners = new Map<string, Set<(newVal: unknown, oldVal: unknown) => void>>();
		private readonly anyListeners = new Set<(newVal: unknown, oldVal: unknown) => void>();

		public constructor(options: { name?: string; defaults?: Record<string, unknown>; cwd?: string } = {}) {
			const name = options.name || 'config';
			this.path = `${options.cwd || `/home/user/.config/${appId}`}/${name}.json`;
			this.storageKey = `vibeos:electron-store:${appId}:${name}`;
			this.data = { ...(options.defaults ?? {}) };
			try {
				if (typeof localStorage !== 'undefined') {
					const raw = localStorage.getItem(this.storageKey);
					if (raw) {
						Object.assign(this.data, JSON.parse(raw) as Record<string, unknown>);
					}
				}
			} catch {
				// Ignore localStorage parse errors.
			}
		}

		private persist(): void {
			try {
				if (typeof localStorage !== 'undefined') {
					localStorage.setItem(this.storageKey, JSON.stringify(this.data));
				}
			} catch {
				// Ignore localStorage write errors.
			}
		}

		public get(key: string, defaultValue?: unknown): unknown {
			const parts = key.split('.');
			let cur: unknown = this.data;
			for (const part of parts) {
				if (cur === null || cur === undefined || typeof cur !== 'object') return defaultValue;
				cur = (cur as Record<string, unknown>)[part];
			}
			return cur === undefined ? defaultValue : cur;
		}

		public set(keyOrObj: string | Record<string, unknown>, value?: unknown): void {
			const prevStore = { ...this.data };
			if (typeof keyOrObj === 'object' && keyOrObj !== null) {
				Object.assign(this.data, keyOrObj);
			} else {
				const oldVal = this.get(keyOrObj);
				const parts = keyOrObj.split('.');
				let cur: Record<string, unknown> = this.data;
				for (let i = 0; i < parts.length - 1; i++) {
					const p = parts[i];
					if (!cur[p] || typeof cur[p] !== 'object') cur[p] = {};
					cur = cur[p] as Record<string, unknown>;
				}
				cur[parts[parts.length - 1]] = value;
				this.listeners.get(keyOrObj)?.forEach((fn) => fn(value, oldVal));
			}
			this.persist();
			this.anyListeners.forEach((fn) => fn({ ...this.data }, prevStore));
		}

		public has(key: string): boolean {
			return this.get(key) !== undefined;
		}

		public delete(key: string): void {
			const oldVal = this.get(key);
			const parts = key.split('.');
			let cur: Record<string, unknown> = this.data;
			for (let i = 0; i < parts.length - 1; i++) {
				const p = parts[i];
				if (!cur[p] || typeof cur[p] !== 'object') return;
				cur = cur[p] as Record<string, unknown>;
			}
			delete cur[parts[parts.length - 1]];
			this.persist();
			this.listeners.get(key)?.forEach((fn) => fn(undefined, oldVal));
		}

		public clear(): void {
			this.data = {};
			this.persist();
		}

		public get store(): Record<string, unknown> {
			return { ...this.data };
		}

		public set store(val: Record<string, unknown>) {
			this.data = { ...val };
			this.persist();
		}

		public get size(): number {
			return Object.keys(this.data).length;
		}

		public onDidChange(key: string, cb: (newVal: unknown, oldVal: unknown) => void): () => void {
			let set = this.listeners.get(key);
			if (!set) {
				set = new Set();
				this.listeners.set(key, set);
			}
			set.add(cb);
			return () => {
				set?.delete(cb);
			};
		}

		public onDidAnyChange(cb: (newVal: unknown, oldVal: unknown) => void): () => void {
			this.anyListeners.add(cb);
			return () => {
				this.anyListeners.delete(cb);
			};
		}
	}

	return Object.assign(ElectronStoreShim, { default: ElectronStoreShim });
}

// ---------------------------------------------------------------------------
// 9. Remaining native & Electron ecosystem shims
// ---------------------------------------------------------------------------

class ProxyAgentShim {
	public readonly proxy: string;
	public constructor(proxy: string | URL = '') {
		this.proxy = String(proxy);
	}
}

class VsdaSignerShim {
	public sign(arg: string): string {
		return `vsda-sig:${arg}`;
	}
}

class VsdaValidatorShim {
	public createNewMessage(arg: string): string {
		return arg;
	}
	public validate(_arg: string): string {
		return 'ok';
	}
}

class YauzlZipFileShim extends ShimEmitter {
	public entryCount = 0;
	public readEntry(): void {
		queueMicrotask(() => this.emit('end'));
	}
	public openReadStream(_entry: unknown, cb: (err: Error | null, stream?: ShimEmitter) => void): void {
		const stream = new ShimEmitter();
		queueMicrotask(() => {
			cb(null, stream);
			stream.emit('end');
		});
	}
	public close(): void {
		this.emit('close');
	}
}

class YazlZipFileShim {
	public readonly outputStream = new ShimEmitter();
	public addFile(_realPath: string, _metadataPath: string): void {}
	public addBuffer(_buffer: Uint8Array, _metadataPath: string): void {}
	public addReadStream(_readStream: unknown, _metadataPath: string): void {}
	public addEmptyDirectory(_metadataPath: string): void {}
	public end(_opts?: unknown, cb?: () => void): void {
		queueMicrotask(() => {
			this.outputStream.emit('data', new Uint8Array(0));
			this.outputStream.emit('end');
			cb?.();
		});
	}
}

export function createNativeModuleShims(options: NativeModuleShimsOptions = {}): Record<string, unknown> {
	const appId = options.appId ?? 'electron-app';
	const nodePty = createNodePtyShim();
	const sqlite3 = createSqlite3Module(appId);
	const betterSqlite3 = createBetterSqlite3Module(appId);
	const spdlog = createSpdlogModule();
	const parcelWatcher = createParcelWatcherModule();
	const chokidar = createChokidarModule();
	const fsevents = createFsEventsModule();
	const nativeKeymap = createNativeKeymapModule();
	const deviceId = createDeviceIdModule();
	const keytar = createKeytarModule(appId);
	const electronStore = createElectronStoreModule(appId);

	const policyWatcher = {
		createWatcher: (_productName: string, _policyDefs: unknown, _cb: unknown) => ({
			dispose: () => undefined,
		}),
	};

	const osProxyResolver = {
		getProxySettings: async () => null,
		resolveProxy: async (_url: string) => 'DIRECT',
	};

	const proxyAgent = {
		createProxyResolver: () => async () => 'DIRECT',
		resolveProxyURL: async () => undefined,
		loadSystemCertificates: async () => [] as string[],
		createTlsPatch: () => undefined,
		createHttpPatch: () => undefined,
		createNetPatch: () => undefined,
		window: undefined,
	};

	const httpProxyAgent = { HttpProxyAgent: ProxyAgentShim, default: ProxyAgentShim };
	const httpsProxyAgent = { HttpsProxyAgent: ProxyAgentShim, default: ProxyAgentShim };

	const ripgrep = {
		rgPath: '/usr/bin/rg',
		rgDiskPath: '/usr/bin/rg',
	};

	const sudoPrompt = {
		exec: (_cmd: string, optsOrCb: unknown, cb?: (err?: Error, stdout?: string, stderr?: string) => void) => {
			const done = (typeof optsOrCb === 'function' ? optsOrCb : cb) as
				| ((err?: Error, stdout?: string, stderr?: string) => void)
				| undefined;
			if (done) {
				queueMicrotask(() => done(new Error('sudo-prompt is not supported in browser sandbox')));
			}
		},
	};

	const nativeIsElevated = Object.assign(() => false, { default: () => false });

	const nativeWatchdog = {
		start: (_pid: number) => undefined,
		exit: (_code?: number) => undefined,
	};

	const kerberos = {
		GSS_C_DELEG_FLAG: 1,
		GSS_C_MUTUAL_FLAG: 2,
		GSS_C_REPLAY_FLAG: 4,
		GSS_C_SEQUENCE_FLAG: 8,
		GSS_C_CONF_FLAG: 16,
		GSS_C_INTEG_FLAG: 32,
		initializeClient: async () => ({
			step: async () => '',
			wrap: async (msg: string) => msg,
			unwrap: async (msg: string) => msg,
		}),
		initializeServer: async () => ({
			step: async () => '',
		}),
		principalDetails: async () => '',
	};

	const vsda = {
		signer: VsdaSignerShim,
		validator: VsdaValidatorShim,
	};

	const openFn = async (target: string, _opts?: unknown) => {
		if (options.openExternal) {
			await options.openExternal(target);
		} else if (typeof globalThis.window?.open === 'function' && /^https?:\/\//i.test(target)) {
			globalThis.window.open(target, '_blank', 'noopener,noreferrer');
		}
		return new ShimEmitter();
	};
	const openMod = Object.assign(openFn, {
		default: openFn,
		openApp: async (_name: string, _opts?: unknown) => new ShimEmitter(),
		apps: { chrome: 'chrome', firefox: 'firefox', edge: 'edge' },
	});

	const windowsForegroundLove = {
		allowSetForegroundWindow: (_pid?: number) => true,
	};

	const windowsMutex = {
		isActive: (_name: string) => false,
		Mutex: class MutexShim {
			public isActive(): boolean {
				return false;
			}
			public release(): void {}
		},
	};

	const windowsProcessTree = {
		getProcessTree: (pid: number, cb: (tree: unknown) => void) => {
			queueMicrotask(() => cb({ pid, name: 'vibeos', memory: 0, commandLine: '', children: [] }));
		},
		getProcessList: (pid: number, cb: (list: unknown[]) => void) => {
			queueMicrotask(() => cb([{ pid, name: 'vibeos', ppid: 0 }]));
		},
		getProcessCpuUsage: (tree: unknown, cb: (tree: unknown) => void) => {
			queueMicrotask(() => cb(tree));
		},
	};

	const windowsRegistry = {
		GetStringRegKey: () => undefined,
	};

	const yauzl = {
		open: (_path: string, optsOrCb: unknown, cb?: (err: Error | null, zipfile?: YauzlZipFileShim) => void) => {
			const done = (typeof optsOrCb === 'function' ? optsOrCb : cb) as
				| ((err: Error | null, zipfile?: YauzlZipFileShim) => void)
				| undefined;
			if (done) queueMicrotask(() => done(null, new YauzlZipFileShim()));
		},
		fromBuffer: (_buf: Uint8Array, optsOrCb: unknown, cb?: (err: Error | null, zipfile?: YauzlZipFileShim) => void) => {
			const done = (typeof optsOrCb === 'function' ? optsOrCb : cb) as
				| ((err: Error | null, zipfile?: YauzlZipFileShim) => void)
				| undefined;
			if (done) queueMicrotask(() => done(null, new YauzlZipFileShim()));
		},
		fromFd: (_fd: number, optsOrCb: unknown, cb?: (err: Error | null, zipfile?: YauzlZipFileShim) => void) => {
			const done = (typeof optsOrCb === 'function' ? optsOrCb : cb) as
				| ((err: Error | null, zipfile?: YauzlZipFileShim) => void)
				| undefined;
			if (done) queueMicrotask(() => done(null, new YauzlZipFileShim()));
		},
		ZipFile: YauzlZipFileShim,
	};

	const yazl = {
		ZipFile: YazlZipFileShim,
	};

	const updaterEmitter = Object.assign(new ShimEmitter(), {
		autoDownload: false,
		autoInstallOnAppQuit: false,
		logger: console,
		setFeedURL: () => undefined,
		checkForUpdates: async () => null,
		checkForUpdatesAndNotify: async () => null,
		downloadUpdate: async () => [] as string[],
		quitAndInstall: () => undefined,
	});
	const electronUpdater = {
		autoUpdater: updaterEmitter,
		default: { autoUpdater: updaterEmitter },
	};

	const uiohookEmitter = Object.assign(new ShimEmitter(), {
		start: () => undefined,
		stop: () => undefined,
		keyTap: () => undefined,
		keyToggle: () => undefined,
	});
	const uiohookNapi = {
		uIOhook: uiohookEmitter,
		UiohookKey: {},
		default: { uIOhook: uiohookEmitter, UiohookKey: {} },
	};

	const venmic = {
		PatchBay: class PatchBayShim {
			public list(): unknown[] {
				return [];
			}
			public link(): boolean {
				return false;
			}
			public unlink(): boolean {
				return false;
			}
			public stop(): void {}
		},
	};

	const appKit = {
		NSWorkspace: { sharedWorkspace: () => ({}) },
		NSApplication: { sharedApplication: () => ({}) },
	};

	const coreGraphics = {
		CGWindowListCopyWindowInfo: () => [],
		CGMainDisplayID: () => 0,
	};

	class XDPGlobalShortcuts {
		on(): this {
			return this;
		}
		off(): this {
			return this;
		}
		register(): void {
			// No-op in browser sandbox.
		}
		unregister(): void {
			// No-op in browser sandbox.
		}
		close(): void {
			// No-op in browser sandbox.
		}
	}

	const libvesktop = {
		registerHostApp: (_appId?: string) => true,
		requestBackground: (_autostart?: boolean, _cmd?: unknown) => false,
		isStatusNotifierHostRegistered: () => true,
		openGnomeAppSettings: (_appId?: string) => false,
		XDPGlobalShortcuts,
	};

	return {
		'node-pty': { ...nodePty, default: nodePty },
		'@vscode/sqlite3': sqlite3,
		sqlite3,
		'better-sqlite3': betterSqlite3,
		'@vscode/spdlog': spdlog,
		'@parcel/watcher': parcelWatcher,
		chokidar,
		fsevents,
		'native-keymap': nativeKeymap,
		'@vscode/deviceid': deviceId,
		'@vscode/policy-watcher': { ...policyWatcher, default: policyWatcher },
		'@vscode/os-proxy-resolver': { ...osProxyResolver, default: osProxyResolver },
		'@vscode/proxy-agent': { ...proxyAgent, default: proxyAgent },
		'http-proxy-agent': httpProxyAgent,
		'https-proxy-agent': httpsProxyAgent,
		'@vscode/ripgrep': { ...ripgrep, default: ripgrep },
		'@vscode/ripgrep-universal': { ...ripgrep, default: ripgrep },
		'@vscode/sudo-prompt': { ...sudoPrompt, default: sudoPrompt },
		'native-is-elevated': nativeIsElevated,
		'native-watchdog': { ...nativeWatchdog, default: nativeWatchdog },
		'@vscode/native-watchdog': { ...nativeWatchdog, default: nativeWatchdog },
		kerberos: { ...kerberos, default: kerberos },
		keytar,
		vsda: { ...vsda, default: vsda },
		open: openMod,
		'windows-foreground-love': { ...windowsForegroundLove, default: windowsForegroundLove },
		'@vscode/windows-mutex': { ...windowsMutex, default: windowsMutex },
		'@vscode/windows-process-tree': { ...windowsProcessTree, default: windowsProcessTree },
		'@vscode/windows-registry': { ...windowsRegistry, default: windowsRegistry },
		yauzl: { ...yauzl, default: yauzl },
		yazl: { ...yazl, default: yazl },
		'electron-updater': electronUpdater,
		'electron-store': electronStore,
		'uiohook-napi': uiohookNapi,
		venmic: { ...venmic, default: venmic },
		'@vencord/venmic': { ...venmic, default: venmic },
		libvesktop: { ...libvesktop, default: libvesktop },
		'libvesktop-x64.node': { ...libvesktop, default: libvesktop },
		'libvesktop-arm64.node': { ...libvesktop, default: libvesktop },
		AppKit: { ...appKit, default: appKit },
		CoreGraphics: { ...coreGraphics, default: coreGraphics },
	};
}
