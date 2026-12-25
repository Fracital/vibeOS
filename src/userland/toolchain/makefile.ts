import type { ToolchainDriver, ToolchainExecResult } from './driver.ts';

export type VarFlavor = 'recursive' | 'simple' | 'conditional' | 'append';

export interface MakefileRule {
	targets: string[];
	prerequisites: string[];
	orderOnly: string[];
	recipes: string[];
	isPattern: boolean;
}

export interface ParsedMakefile {
	variables: Record<string, { value: string; flavor: VarFlavor }>;
	rules: MakefileRule[];
	phony: Set<string>;
	defaultGoal: string | null;
}

export interface BuildStep {
	target: string;
	prerequisites: string[];
	recipes: string[];
	phony: boolean;
	skipped: boolean;
	reason: string;
}

export interface BuildPlan {
	goals: string[];
	steps: BuildStep[];
}

export interface MakefileBuildResult {
	plan: BuildPlan;
	executed: Array<{
		target: string;
		command: string;
		argv: string[];
		result: ToolchainExecResult;
		silent: boolean;
		ignoredError: boolean;
	}>;
	skippedTargets: string[];
}

export class MakefileError extends Error {
	readonly code:
		| 'MAKEFILE_CYCLE'
		| 'MAKEFILE_MISSING_RULE'
		| 'MAKEFILE_RECIPE_FAILED'
		| 'MAKEFILE_VAR_CYCLE';
	readonly target?: string;

	constructor(
		code: MakefileError['code'],
		message: string,
		target?: string
	) {
		super(message);
		this.name = 'MakefileError';
		this.code = code;
		this.target = target;
	}
}

function joinContinuations(source: string): string[] {
	const rawLines = source.replace(/\r\n/g, '\n').split('\n');
	const logical: string[] = [];
	let i = 0;
	while (i < rawLines.length) {
		let line = rawLines[i];
		while (line.endsWith('\\') && !line.endsWith('\\\\') && i + 1 < rawLines.length) {
			i++;
			line = line.slice(0, -1) + ' ' + rawLines[i].trimStart();
		}
		logical.push(line);
		i++;
	}
	return logical;
}

function stripComment(line: string): string {
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (ch === '\\' && !escaped) {
			escaped = true;
			continue;
		}
		if (ch === '#' && !escaped) {
			return line.slice(0, i);
		}
		escaped = false;
	}
	return line;
}

function splitWords(value: string): string[] {
	const trimmed = value.trim();
	if (!trimmed) return [];
	return trimmed.split(/\s+/);
}

function expandVariables(
	input: string,
	vars: Record<string, { value: string; flavor: VarFlavor }>,
	autoVars: Record<string, string> = {},
	stack: Set<string> = new Set()
): string {
	let out = '';
	for (let i = 0; i < input.length; i++) {
		if (input[i] !== '$') {
			out += input[i];
			continue;
		}
		const next = input[i + 1];
		if (next === undefined) {
			out += '$';
			continue;
		}
		if (next === '$') {
			out += '$';
			i++;
			continue;
		}
		let name = '';
		if (next === '(' || next === '{') {
			const close = next === '(' ? ')' : '}';
			let depth = 1;
			let j = i + 2;
			while (j < input.length && depth > 0) {
				if (input[j] === next) depth++;
				else if (input[j] === close) depth--;
				if (depth > 0) j++;
			}
			if (depth !== 0) {
				out += input[i];
				continue;
			}
			name = expandVariables(input.slice(i + 2, j), vars, autoVars, stack).trim();
			i = j;
		} else {
			name = next;
			i++;
		}

		if (Object.prototype.hasOwnProperty.call(autoVars, name)) {
			out += autoVars[name];
			continue;
		}
		const entry = vars[name];
		if (!entry) continue;
		if (entry.flavor === 'simple') {
			out += entry.value;
			continue;
		}
		if (stack.has(name)) {
			throw new MakefileError(
				'MAKEFILE_VAR_CYCLE',
				`Recursive Makefile variable "${name}" references itself.`
			);
		}
		stack.add(name);
		out += expandVariables(entry.value, vars, autoVars, stack);
		stack.delete(name);
	}
	return out;
}

export function parseMakefile(
	source: string,
	options: { initialVars?: Record<string, string> } = {}
): ParsedMakefile {
	const variables: Record<string, { value: string; flavor: VarFlavor }> = {};
	for (const [key, value] of Object.entries(options.initialVars ?? {})) {
		variables[key] = { value, flavor: 'simple' };
	}

	const rules: MakefileRule[] = [];
	const phony = new Set<string>();
	let defaultGoal: string | null = null;
	let currentRule: MakefileRule | null = null;

	const lines = joinContinuations(source);
	for (const rawLine of lines) {
		if (rawLine.startsWith('\t') && currentRule) {
			currentRule.recipes.push(rawLine.slice(1));
			continue;
		}

		const uncommented = stripComment(rawLine);
		const trimmed = uncommented.trim();
		if (!trimmed) {
			currentRule = null;
			continue;
		}

		const assignMatch = /^([A-Za-z0-9_.-]+)\s*(::=|\+=|\?=|:=|=)\s*(.*)$/.exec(
			trimmed
		);
		if (assignMatch) {
			const [, name, op, rhs] = assignMatch;
			if (op === ':=') {
				variables[name] = {
					value: expandVariables(rhs, variables),
					flavor: 'simple',
				};
			} else if (op === '::=') {
				variables[name] = {
					value: expandVariables(rhs, variables),
					flavor: 'simple',
				};
			} else if (op === '?=') {
				if (!Object.prototype.hasOwnProperty.call(variables, name)) {
					variables[name] = { value: rhs, flavor: 'recursive' };
				}
			} else if (op === '+=') {
				const prev = variables[name];
				if (!prev) {
					variables[name] = { value: rhs, flavor: 'recursive' };
				} else if (prev.flavor === 'simple') {
					variables[name] = {
						value: `${prev.value} ${expandVariables(rhs, variables)}`.trim(),
						flavor: 'simple',
					};
				} else {
					variables[name] = {
						value: `${prev.value} ${rhs}`.trim(),
						flavor: 'recursive',
					};
				}
			} else {
				variables[name] = { value: rhs, flavor: 'recursive' };
			}
			currentRule = null;
			continue;
		}

		const colonIdx = trimmed.indexOf(':');
		if (colonIdx > 0 && trimmed[colonIdx + 1] !== '=') {
			const lhs = expandVariables(trimmed.slice(0, colonIdx), variables);
			let rest = trimmed.slice(colonIdx + 1);
			let inlineRecipe: string | null = null;
			const semiIdx = rest.indexOf(';');
			if (semiIdx >= 0) {
				inlineRecipe = rest.slice(semiIdx + 1).trim();
				rest = rest.slice(0, semiIdx);
			}

			const expandedRest = expandVariables(rest, variables);
			const pipeIdx = expandedRest.indexOf('|');
			const prereqPart = pipeIdx >= 0 ? expandedRest.slice(0, pipeIdx) : expandedRest;
			const orderOnlyPart = pipeIdx >= 0 ? expandedRest.slice(pipeIdx + 1) : '';

			const targets = splitWords(lhs);
			const prerequisites = splitWords(prereqPart);
			const orderOnly = splitWords(orderOnlyPart);

			if (targets.length === 1 && targets[0] === '.PHONY') {
				for (const p of prerequisites) phony.add(p);
				currentRule = null;
				continue;
			}

			const isPattern = targets.some((t) => t.includes('%'));
			const rule: MakefileRule = {
				targets,
				prerequisites,
				orderOnly,
				recipes: inlineRecipe ? [inlineRecipe] : [],
				isPattern,
			};
			rules.push(rule);
			currentRule = rule;

			if (!defaultGoal && !isPattern) {
				const first = targets.find((t) => !t.startsWith('.'));
				if (first) defaultGoal = first;
			}
		}
	}

	return { variables, rules, phony, defaultGoal };
}

function matchPattern(
	target: string,
	pattern: string
): string | null {
	const pct = pattern.indexOf('%');
	if (pct < 0) return null;
	const prefix = pattern.slice(0, pct);
	const suffix = pattern.slice(pct + 1);
	if (
		target.length >= prefix.length + suffix.length &&
		target.startsWith(prefix) &&
		target.endsWith(suffix)
	) {
		return target.slice(prefix.length, target.length - suffix.length);
	}
	return null;
}

function findRuleForTarget(
	makefile: ParsedMakefile,
	target: string
): { rule: MakefileRule; prerequisites: string[]; stem: string } | null {
	for (const rule of makefile.rules) {
		if (!rule.isPattern && rule.targets.includes(target)) {
			return {
				rule,
				prerequisites: [...rule.prerequisites],
				stem: '',
			};
		}
	}
	for (const rule of makefile.rules) {
		if (!rule.isPattern) continue;
		for (const pattern of rule.targets) {
			const stem = matchPattern(target, pattern);
			if (stem !== null) {
				const prerequisites = rule.prerequisites.map((p) =>
					p.replace('%', stem)
				);
				return { rule, prerequisites, stem };
			}
		}
	}
	return null;
}

export function planBuild(
	makefile: ParsedMakefile,
	goals?: string[],
	options: {
		vars?: Record<string, string>;
		existingFiles?: Record<string, number>;
		alwaysMake?: boolean;
	} = {}
): BuildPlan {
	const requestedGoals =
		goals && goals.length > 0
			? [...goals]
			: makefile.defaultGoal
				? [makefile.defaultGoal]
				: [];

	const vars: Record<string, { value: string; flavor: VarFlavor }> = {
		...makefile.variables,
	};
	for (const [key, value] of Object.entries(options.vars ?? {})) {
		vars[key] = { value, flavor: 'simple' };
	}

	const existing = options.existingFiles;
	const visiting = new Set<string>();
	const visited = new Set<string>();
	const rebuilt = new Set<string>();
	const steps: BuildStep[] = [];

	function visit(target: string, isGoal: boolean): void {
		if (visited.has(target)) return;
		if (visiting.has(target)) {
			throw new MakefileError(
				'MAKEFILE_CYCLE',
				`Circular dependency detected involving target "${target}".`,
				target
			);
		}

		const isPhony = makefile.phony.has(target);
		const found = findRuleForTarget(makefile, target);
		if (!found) {
			if (!isGoal && existing && Object.prototype.hasOwnProperty.call(existing, target)) {
				visited.add(target);
				return;
			}
			throw new MakefileError(
				'MAKEFILE_MISSING_RULE',
				`No rule to make target "${target}".`,
				target
			);
		}

		visiting.add(target);
		for (const prereq of found.prerequisites) {
			const prereqHasRule = findRuleForTarget(makefile, prereq) !== null;
			if (prereqHasRule) {
				visit(prereq, false);
			} else if (existing && !Object.prototype.hasOwnProperty.call(existing, prereq)) {
				throw new MakefileError(
					'MAKEFILE_MISSING_RULE',
					`No rule to make target "${prereq}", needed by "${target}".`,
					prereq
				);
			}
		}
		visiting.delete(target);
		visited.add(target);

		const uniquePrereqs = [...new Set(found.prerequisites)];
		let outOfDatePrereqs = uniquePrereqs;
		let skipped = false;
		let reason = isPhony ? 'phony target' : 'forced rebuild';

		if (!isPhony && !options.alwaysMake && existing) {
			const targetMtime = existing[target];
			if (targetMtime !== undefined) {
				outOfDatePrereqs = uniquePrereqs.filter((p) => {
					if (rebuilt.has(p)) return true;
					const pm = existing[p];
					return pm === undefined || pm > targetMtime;
				});
				if (outOfDatePrereqs.length === 0) {
					skipped = true;
					reason = 'up to date';
				} else {
					reason = `newer prerequisite(s): ${outOfDatePrereqs.join(', ')}`;
				}
			} else {
				reason = 'target missing';
			}
		}

		const autoVars: Record<string, string> = {
			'@': target,
			'<': found.prerequisites[0] ?? '',
			'^': uniquePrereqs.join(' '),
			'+': found.prerequisites.join(' '),
			'?': outOfDatePrereqs.join(' '),
			'*': found.stem,
		};

		const recipes = found.rule.recipes.map((line) =>
			expandVariables(line, vars, autoVars)
		);

		steps.push({
			target,
			prerequisites: uniquePrereqs,
			recipes,
			phony: isPhony,
			skipped,
			reason,
		});
		if (!skipped) rebuilt.add(target);
	}

	for (const goal of requestedGoals) {
		visit(goal, true);
	}

	return { goals: requestedGoals, steps };
}

export function tokenizeCommand(line: string): string[] {
	const tokens: string[] = [];
	let current = '';
	let quote: "'" | '"' | null = null;
	let inToken = false;

	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (quote === "'") {
			if (ch === "'") quote = null;
			else current += ch;
			continue;
		}
		if (ch === '\\' && i + 1 < line.length) {
			current += line[++i];
			inToken = true;
			continue;
		}
		if (quote === '"') {
			if (ch === '"') quote = null;
			else current += ch;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			inToken = true;
			continue;
		}
		if (/\s/.test(ch)) {
			if (inToken) {
				tokens.push(current);
				current = '';
				inToken = false;
			}
			continue;
		}
		current += ch;
		inToken = true;
	}
	if (inToken) tokens.push(current);
	return tokens;
}

export async function runMakefile(
	makefileOrSource: string | ParsedMakefile,
	driver: ToolchainDriver,
	options: {
		goals?: string[];
		vars?: Record<string, string>;
		cwd?: string;
		env?: Record<string, string>;
		dryRun?: boolean;
		keepGoing?: boolean;
		existingFiles?: Record<string, number>;
		alwaysMake?: boolean;
		onCommand?: (target: string, line: string) => void;
	} = {}
): Promise<MakefileBuildResult> {
	const parsed =
		typeof makefileOrSource === 'string'
			? parseMakefile(makefileOrSource, { initialVars: options.vars })
			: makefileOrSource;

	const plan = planBuild(parsed, options.goals, {
		vars: options.vars,
		existingFiles: options.existingFiles,
		alwaysMake: options.alwaysMake,
	});

	const executed: MakefileBuildResult['executed'] = [];
	const skippedTargets: string[] = [];

	for (const step of plan.steps) {
		if (step.skipped) {
			skippedTargets.push(step.target);
			continue;
		}
		for (const rawRecipe of step.recipes) {
			let recipe = rawRecipe.trimStart();
			let silent = false;
			let ignoredError = false;
			while (recipe.length > 0 && (recipe[0] === '@' || recipe[0] === '-' || recipe[0] === '+')) {
				if (recipe[0] === '@') silent = true;
				if (recipe[0] === '-') ignoredError = true;
				recipe = recipe.slice(1).trimStart();
			}
			if (!recipe) continue;
			if (options.onCommand && !silent) {
				options.onCommand(step.target, recipe);
			}
			const argv = tokenizeCommand(recipe);
			if (argv.length === 0) continue;
			if (options.dryRun) continue;

			const [tool, ...args] = argv;
			const result = await driver.run(tool, args, {
				cwd: options.cwd,
				env: options.env,
				allowNonZero: ignoredError || options.keepGoing,
			});
			executed.push({
				target: step.target,
				command: recipe,
				argv,
				result,
				silent,
				ignoredError,
			});
		}
	}

	return { plan, executed, skippedTargets };
}
