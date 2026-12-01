// GNU findutils 4.10.0, find/tree.c: builds the expression tree from the
// command line and optimises its evaluation order.
// Copyright (C) 1990-2024 Free Software Foundation, Inc.
// GPL-3.0-or-later; see COPYING in this directory.
import type { Bytes } from './system';
import { error, Exit, type Stream } from './lib';
import { cprintf } from './format';
import { fnmatch, FNM_CASEFOLD } from './fnmatch';
import {
	type Find, type ParserTable, type Predicate, type PredFunc,
	NO_TYPE, PRIMARY_TYPE, UNI_OP, BI_OP, OPEN_PAREN, CLOSE_PAREN,
	NO_PREC, COMMA_PREC, OR_PREC, AND_PREC, NEGATE_PREC, MAX_PREC,
	NeedsNothing, NeedsInodeNumber, NeedsType, NeedsStatInfo, NeedsLinkName, NeedsAccessInfo, NeedsSyncDiskHit,
	NeedsEventualExec, NeedsImmediateExec, NeedsUserInteraction, NeedsUnknown, NumEvaluationCosts,
	ARG_OPTION, ARG_POSITIONAL_OPTION, DebugExpressionTree, DebugTreeOpt,
} from './defs';
import {
	pred_amin, pred_and, pred_anewer, pred_atime, pred_closeparen, pred_cmin, pred_cnewer, pred_comma, pred_context,
	pred_ctime, pred_delete, pred_empty, pred_exec, pred_execdir, pred_executable, pred_false, pred_fprint,
	pred_fprint0, pred_fprintf, pred_fstype, pred_gid, pred_group, pred_ilname, pred_iname, pred_inum, pred_ipath,
	pred_links, pred_lname, pred_ls, pred_fls, pred_mmin, pred_mtime, pred_name, pred_negate, pred_newer,
	pred_newerXY, pred_nogroup, pred_nouser, pred_ok, pred_okdir, pred_openparen, pred_or, pred_path, pred_perm,
	pred_print, pred_print0, pred_prune, pred_quit, pred_readable, pred_regex, pred_samefile, pred_size,
	pred_true, pred_type, pred_uid, pred_used, pred_user, pred_writable, pred_xtype, predicate_uses_exec,
	pred_sanity_check, print_list, print_optlist,
} from './pred';
import { find_parser, lookup_parser, flush_parser_warnings, parse_openparen, parse_closeparen, parse_print, parse_begin_user_args, parse_end_user_args, check_option_combinations } from './parser';
import { default_prints, looks_like_expression } from './util';

const fround = Math.fround;

// Return true if the indicated path name is a start point, or "." when
// there are none.
export function matches_start_point(f: Find, glob: Bytes, foldcase: boolean): boolean {
	const flags = foldcase ? FNM_CASEFOLD : 0;
	if (f.num_start_points) {
		for (let i = 0; i < f.num_start_points; i++)
			if (fnmatch(glob, f.start_points[i], flags) === 0) return true;
		return false;
	}
	return fnmatch(glob, '.', flags) === 0;
}

// The expression before the next non-unary operator in INPUT.
async function get_expr(f: Find, input: { p: Predicate | null }, prev_prec: number, prev_pred: Predicate | null): Promise<Predicate> {
	let next: Predicate | null = null;
	const this_pred = input.p;
	if (this_pred === null) await error(f.proc, 1, 0, 'invalid expression');
	const cur = this_pred!;
	switch (cur.p_type) {
	case NO_TYPE:
		await error(f.proc, 1, 0, 'invalid expression');
		break;
	case BI_OP:
		// e.g. "find . -a"
		await error(f.proc, 1, 0, "invalid expression; you have used a binary operator '" + cur.p_name + "' with nothing before it.");
		break;
	case CLOSE_PAREN:
		if (prev_pred === null) {
			// Happens with e.g. "find -files0-from - ')' -print"
			await error(f.proc, 1, 0, "invalid expression: expected expression before closing parentheses '" + cur.p_name + "'.");
		}
		if ((UNI_OP === prev_pred!.p_type || BI_OP === prev_pred!.p_type) && !cur.artificial) {
			// e.g. "find \( -not \)" or "find \( -true -a \)"
			await error(f.proc, 1, 0, "expected an expression between '" + prev_pred!.p_name + "' and ')'");
		} else if (cur.artificial) {
			// e.g. "find . -true -a"
			await error(f.proc, 1, 0, "expected an expression after '" + prev_pred!.p_name + "'");
		} else {
			await error(f.proc, 1, 0, "invalid expression; you have too many ')'");
		}
		break;
	case PRIMARY_TYPE:
		next = cur;
		input.p = cur.pred_next;
		break;
	case UNI_OP:
		next = cur;
		input.p = cur.pred_next;
		next.pred_right = await get_expr(f, input, NEGATE_PREC, next);
		break;
	case OPEN_PAREN: {
		if (cur.pred_next === null || cur.pred_next.artificial) {
			// "find . (": the ) here is the artificial one we added.
			await error(f.proc, 1, 0, "invalid expression; expected to find a ')' but didn't see one. Perhaps you need an extra predicate after '" + cur.p_name + "'");
		}
		const pp = cur;
		input.p = cur.pred_next;
		if (input.p!.p_type === CLOSE_PAREN) {
			if (pp.artificial)
				await error(f.proc, 1, 0, "invalid expression: expected expression before closing parentheses '" + input.p!.p_name + "'.");
			await error(f.proc, 1, 0, 'invalid expression; empty parentheses are not allowed.');
		}
		next = await get_expr(f, input, NO_PREC, pp);
		if (input.p === null || input.p.p_type !== CLOSE_PAREN)
			await error(f.proc, 1, 0, "invalid expression; I was expecting to find a ')' somewhere but did not see one.");
		input.p = input.p!.pred_next; // move over close
		break;
	}
	default:
		await error(f.proc, 1, 0, 'oops -- invalid expression type!');
	}
	// Positioned at the next operator: continue while it binds tighter.
	if (input.p === null) return next!;
	if (input.p.p_prec > prev_prec) {
		next = await scan_rest(f, input, next!, prev_prec);
		if (next === null) await error(f.proc, 1, 0, 'invalid expression');
	}
	return next!;
}

// Build the rest of the expression tree after HEAD, up to the first close
// parenthesis or the end of the input list.
async function scan_rest(f: Find, input: { p: Predicate | null }, head: Predicate, prev_prec: number): Promise<Predicate | null> {
	if (input.p === null || input.p.p_type === CLOSE_PAREN) return null;
	let tree = head;
	while (input.p !== null && input.p.p_prec > prev_prec) {
		switch (input.p.p_type) {
		case NO_TYPE:
		case PRIMARY_TYPE:
		case UNI_OP:
		case OPEN_PAREN:
			await error(f.proc, 1, 0, 'invalid expression');
			break;
		case BI_OP: {
			const prev = input.p;
			input.p.pred_left = tree;
			tree = input.p;
			input.p = input.p.pred_next;
			tree.pred_right = await get_expr(f, input, tree.p_prec, prev);
			break;
		}
		case CLOSE_PAREN:
			return tree;
		default:
			await error(f.proc, 1, 0, 'oops -- invalid expression type (' + input.p.p_type + ')!');
		}
	}
	return tree;
}

// Returns true if the specified predicate is reorderable.
function predicate_is_cost_free(f: Find, p: Predicate): boolean {
	if (p.pred_func === pred_name || p.pred_func === pred_path || p.pred_func === pred_iname || p.pred_func === pred_ipath)
		return true;
	if (f.options.optimisation_level > 0) {
		if (p.pred_func === pred_and || p.pred_func === pred_negate || p.pred_func === pred_comma || p.pred_func === pred_or)
			return false;
		return NeedsNothing === p.p_cost;
	}
	return false;
}

export function print_predicate(p: Predicate): Bytes {
	return p.arg_text !== null ? p.p_name + ' ' + p.arg_text : String(p.p_name);
}

interface PredList { head: Predicate | null; tail: Predicate | null }
// A pointer to a Predicate field: the C code passes struct predicate **.
interface Ref { get(): Predicate | null; set(p: Predicate | null): void }
const refOf = (obj: Predicate, key: 'pred_left' | 'pred_right'): Ref => ({ get: () => obj[key], set: p => { obj[key] = p; } });

function predlist_insert(list: PredList, curr: Predicate, pprev: Ref): void {
	pprev.set(curr.pred_left);
	curr.pred_left = list.head;
	list.head = curr;
	if (list.tail === null) list.tail = list.head;
}

function pred_cost_compare(p1: Predicate, p2: Predicate, wantfailure: boolean): number {
	if (p1.p_cost === p2.p_cost) {
		if (p1.est_success_rate === p2.est_success_rate) return 0;
		if (wantfailure) return p1.est_success_rate < p2.est_success_rate ? -1 : 1;
		return p1.est_success_rate < p2.est_success_rate ? 1 : -1;
	}
	return p1.p_cost < p2.p_cost ? -1 : 1;
}

async function predlist_merge_sort(f: Find, list: PredList, last: Ref): Promise<void> {
	if (list.head === null) return;
	if (f.options.debug_options & DebugTreeOpt) {
		await f.proc.stderr.put('predlist before merge sort:\n');
		await print_tree(f, f.proc.stderr, list.head, 2);
	}
	calculate_derived_rates(list.head);
	const new_list: PredList = { head: null, tail: null };
	while (list.head) {
		// remove head of source list
		const q: Predicate = list.head;
		list.head = list.head.pred_left;
		q.pred_left = null;
		// insert it into the new list
		let p: Predicate | null;
		for (p = new_list.head; p; p = p.pred_left) {
			// OR: try likely successes first; AND: likely failures first.
			const wantfailure = OR_PREC !== p.p_prec;
			if (pred_cost_compare(p.pred_right!, q.pred_right!, wantfailure) >= 0) break;
		}
		if (p) {
			q.pred_left = p.pred_left;
			if (q.pred_left === null) new_list.tail = q;
			p.pred_left = q;
		} else {
			q.pred_left = new_list.head; // prepend
			new_list.head = q;
			if (new_list.tail === null) new_list.tail = q;
		}
	}
	if (f.options.debug_options & DebugTreeOpt) {
		await f.proc.stderr.put('predlist after merge sort:\n');
		await print_tree(f, f.proc.stderr, new_list.head, 2);
	}
	calculate_derived_rates(new_list.head!);
	merge_pred(new_list.head!, new_list.tail!, last);
	list.head = list.tail = null;
}

async function merge_lists(f: Find, lists: PredList[], name_list: PredList, regex_list: PredList, last: Ref): Promise<void> {
	await predlist_merge_sort(f, name_list, last);
	await predlist_merge_sort(f, regex_list, last);
	for (const l of lists) await predlist_merge_sort(f, l, last);
}

function subtree_has_side_effects(p: Predicate | null): boolean {
	if (p) return p.side_effects || subtree_has_side_effects(p.pred_left) || subtree_has_side_effects(p.pred_right);
	return false;
}

function worst_cost(p: Predicate | null): number {
	if (p) {
		const cost_l = worst_cost(p.pred_left);
		const cost_r = worst_cost(p.pred_right);
		let worst = cost_l > cost_r ? cost_l : cost_r;
		if (worst < p.p_cost) worst = p.p_cost;
		return worst;
	}
	return 0;
}

function perform_arm_swap(p: Predicate): void {
	const tmp = p.pred_left!.pred_right;
	p.pred_left!.pred_right = p.pred_right;
	p.pred_right = tmp;
}

// Consider swapping p->pred_left->pred_right with p->pred_right, if that
// yields a faster evaluation.
async function consider_arm_swap(f: Find, p: Predicate): Promise<boolean> {
	let left_cost = 0, right_cost = 0;
	let reason: string | null = null;
	let pl: Predicate | null = null, pr: Predicate | null = null;
	if (BI_OP !== p.p_type) reason = 'Not a binary operation';
	if (!reason && (p.pred_left === null || p.pred_right === null)) reason = "Doesn't have two arms";
	if (!reason) {
		if (p.pred_left!.pred_right === null) reason = 'Left arm has no child on RHS';
		else { pr = p.pred_right; pl = p.pred_left!.pred_right; }
	}
	if (!reason && subtree_has_side_effects(pl)) reason = 'Left subtree has side-effects';
	if (!reason && subtree_has_side_effects(pr)) reason = 'Right subtree has side-effects';
	if (!reason) {
		left_cost = worst_cost(pl);
		right_cost = worst_cost(pr);
		if (left_cost < right_cost) reason = 'efficient as-is';
	}
	if (!reason) {
		let want_swap: boolean;
		if (left_cost === right_cost) {
			const succ_rate_l = pl!.est_success_rate;
			const succ_rate_r = pr!.est_success_rate;
			if (f.options.debug_options & DebugTreeOpt)
				await f.proc.stderr.put('Success rates: l=' + cprintf('%f', succ_rate_l) + ', r=' + cprintf('%f', succ_rate_r) + '\n');
			if (p.pred_func === pred_or) {
				want_swap = succ_rate_r < succ_rate_l;
				if (!want_swap) reason = 'Operation is OR; right success rate >= left';
			} else if (p.pred_func === pred_and) {
				want_swap = succ_rate_r > succ_rate_l;
				if (!want_swap) reason = 'Operation is AND; right success rate <= left';
			} else {
				want_swap = false;
				reason = "Not 'AND' or 'OR'";
			}
		} else want_swap = true;
		if (want_swap) {
			if (f.options.debug_options & DebugTreeOpt) {
				await f.proc.stderr.put('Performing arm swap on:\n');
				await print_tree(f, f.proc.stderr, p, 0);
			}
			perform_arm_swap(p);
			return true;
		}
	}
	if (f.options.debug_options & DebugTreeOpt) {
		await f.proc.stderr.put('Not an arm swap candidate (' + reason + '):\n');
		await print_tree(f, f.proc.stderr, p, 0);
	}
	return false;
}

async function do_arm_swaps(f: Find, p: Predicate | null): Promise<boolean> {
	if (p) {
		let swapped: boolean;
		do {
			swapped = false;
			if (await consider_arm_swap(f, p) || await do_arm_swaps(f, p.pred_left) || await do_arm_swaps(f, p.pred_right))
				swapped = true;
		} while (swapped);
		return swapped;
	}
	return false;
}

// Rearrange the tree at EVAL_TREEP so each group of side-effect-free
// predicates runs its cheap tests first; normalise it into a left-linked
// list of AND, OR or COMMA nodes. Return true if it has side effects.
async function opt_expr(f: Find, eval_treep: Ref): Promise<boolean> {
	const regex_list: PredList = { head: null, tail: null }, name_list: PredList = { head: null, tail: null };
	const cbo_list: PredList[] = [];
	let has_side_effects = false;
	if (eval_treep.get() === null) return false;
	for (let i = 0; i < NumEvaluationCosts; i++) cbo_list.push({ head: null, tail: null });

	// Normalise: find the leftmost node and its parent's precedence.
	let prevp = eval_treep;
	let prev_prec = AND_PREC;
	let curr = prevp.get()!;
	while (curr.pred_left !== null) {
		prevp = refOf(curr, 'pred_left');
		prev_prec = curr.p_prec; // must be a BI_OP
		curr = curr.pred_left;
	}
	// Link in the appropriate BI_OP for the last expression, if needed.
	if (curr.p_type !== BI_OP) set_new_parent(curr, prev_prec, prevp);

	if (f.options.debug_options & (DebugExpressionTree | DebugTreeOpt)) {
		await f.proc.stderr.put('Normalized Eval Tree:\n');
		await print_tree(f, f.proc.stderr, eval_treep.get(), 0);
	}

	// Rearrange the predicates.
	prevp = eval_treep;
	let biop_prec = NO_PREC; // not COMMA_PREC
	if (prevp.get() && prevp.get()!.p_type === BI_OP) biop_prec = prevp.get()!.p_prec;
	let c: Predicate | null;
	while ((c = prevp.get()) !== null) {
		curr = c;
		// A BI_OP of a different precedence gets a new parent of the
		// original precedence, keeping the precedence when reordering.
		if (curr.p_type === BI_OP && curr.p_prec !== biop_prec) curr = set_new_parent(curr, biop_prec, prevp);
		const p_type = curr.pred_right!.p_type;
		const pred_func = curr.pred_right!.pred_func;
		let moved = false;
		switch (p_type) {
		case NO_TYPE:
		case PRIMARY_TYPE:
			// Don't rearrange the arguments of the comma operator.
			if (biop_prec === COMMA_PREC) break;
			if (!curr.pred_right!.side_effects) {
				if (predicate_is_cost_free(f, curr.pred_right!)) {
					if (f.options.debug_options & DebugTreeOpt)
						await f.proc.stderr.put('-O' + f.options.optimisation_level + ': promoting cheap predicate ' + print_predicate(curr.pred_right!) + ' into name_list\n');
					predlist_insert(name_list, curr, prevp);
					moved = true;
					break;
				}
				if (pred_func === pred_regex) {
					predlist_insert(regex_list, curr, prevp);
					moved = true;
					break;
				}
				const reorder = ((f.options.optimisation_level > 1)
					&& (NeedsType === curr.pred_right!.p_cost || NeedsInodeNumber === curr.pred_right!.p_cost)
					&& !curr.pred_right!.need_stat) || (f.options.optimisation_level > 2);
				if (reorder) {
					if (f.options.debug_options & DebugTreeOpt)
						await f.proc.stderr.put('-O' + f.options.optimisation_level + ': categorising predicate ' + print_predicate(curr.pred_right!) + ' by cost (' + cost_name(curr.pred_right!.p_cost) + ')\n');
					predlist_insert(cbo_list[curr.pred_right!.p_cost], curr, prevp);
					moved = true;
					break;
				}
			}
			break;
		case UNI_OP:
			// For NOT, check the expression trees below the NOT.
			curr.pred_right!.side_effects = await opt_expr(f, refOf(curr.pred_right!, 'pred_right'));
			break;
		case BI_OP:
			// Nested AND or OR: recurse, then continue at this level.
			curr.pred_right!.side_effects = await opt_expr(f, refOf(curr, 'pred_right'));
			break;
		default:
			await error(f.proc, 1, 0, 'oops -- invalid expression type!');
		}
		if (moved) continue;
		if (curr.pred_right!.side_effects === true) {
			// Incorporate lists and reset list pointers for this group.
			await merge_lists(f, cbo_list, name_list, regex_list, prevp);
			has_side_effects = true;
		}
		prevp = refOf(curr, 'pred_left');
	}
	// Do final list merges.
	await merge_lists(f, cbo_list, name_list, regex_list, prevp);
	return has_side_effects;
}

function constrain_rate(rate: number): number {
	if (rate > 1) return 1;
	if (rate < 0) return 0;
	return rate;
}

// Link in a new parent BI_OP node for CURR, at *PREVP, with precedence
// HIGH_PREC.
function set_new_parent(curr: Predicate, high_prec: number, prevp: Ref): Predicate {
	const new_parent = newPredicate();
	new_parent.p_type = BI_OP;
	new_parent.p_prec = high_prec;
	new_parent.p_cost = NeedsNothing;
	new_parent.need_stat = new_parent.need_type = false;
	switch (high_prec) {
	case COMMA_PREC:
		new_parent.pred_func = pred_comma;
		new_parent.p_name = ',';
		new_parent.est_success_rate = 1;
		break;
	case OR_PREC:
		new_parent.pred_func = pred_or;
		new_parent.p_name = '-o';
		new_parent.est_success_rate = fround(constrain_rate(curr.est_success_rate));
		break;
	case AND_PREC:
		new_parent.pred_func = pred_and;
		new_parent.p_name = '-a';
		new_parent.est_success_rate = fround(constrain_rate(curr.est_success_rate));
		break;
	}
	// Pushes rest of left branch down 1 level to new_parent->pred_right.
	new_parent.pred_right = curr;
	prevp.set(new_parent);
	return new_parent;
}

// Merge the predicate list BEG_LIST..END_LIST into the tree at LAST_P.
function merge_pred(beg_list: Predicate, end_list: Predicate, last_p: Ref): void {
	end_list.pred_left = last_p.get();
	last_p.set(beg_list);
}

let costlookup: Map<PredFunc, number> | null = null;
function costTable(): Map<PredFunc, number> {
	costlookup ??= new Map<PredFunc, number>([
		[pred_amin, NeedsStatInfo], [pred_and, NeedsNothing], [pred_anewer, NeedsStatInfo], [pred_atime, NeedsStatInfo],
		[pred_closeparen, NeedsNothing], [pred_cmin, NeedsStatInfo], [pred_cnewer, NeedsStatInfo], [pred_comma, NeedsNothing],
		[pred_context, NeedsAccessInfo], [pred_ctime, NeedsStatInfo], [pred_delete, NeedsSyncDiskHit], [pred_empty, NeedsStatInfo],
		[pred_exec, NeedsEventualExec], [pred_execdir, NeedsEventualExec], [pred_executable, NeedsAccessInfo],
		[pred_false, NeedsNothing], [pred_fprint, NeedsNothing], [pred_fprint0, NeedsNothing], [pred_fprintf, NeedsNothing],
		[pred_fstype, NeedsStatInfo], [pred_gid, NeedsStatInfo], [pred_group, NeedsStatInfo], [pred_ilname, NeedsLinkName],
		[pred_iname, NeedsNothing], [pred_inum, NeedsInodeNumber], [pred_ipath, NeedsNothing], [pred_links, NeedsStatInfo],
		[pred_lname, NeedsLinkName], [pred_ls, NeedsStatInfo], [pred_fls, NeedsStatInfo], [pred_mmin, NeedsStatInfo],
		[pred_mtime, NeedsStatInfo], [pred_name, NeedsNothing], [pred_negate, NeedsNothing], [pred_newer, NeedsStatInfo],
		[pred_newerXY, NeedsStatInfo], [pred_nogroup, NeedsStatInfo], [pred_nouser, NeedsStatInfo],
		[pred_ok, NeedsUserInteraction], [pred_okdir, NeedsUserInteraction], [pred_openparen, NeedsNothing],
		[pred_or, NeedsNothing], [pred_path, NeedsNothing], [pred_perm, NeedsStatInfo], [pred_print, NeedsNothing],
		[pred_print0, NeedsNothing], [pred_prune, NeedsNothing], [pred_quit, NeedsNothing], [pred_readable, NeedsAccessInfo],
		[pred_regex, NeedsNothing], [pred_samefile, NeedsStatInfo], [pred_size, NeedsStatInfo], [pred_true, NeedsNothing],
		[pred_type, NeedsType], [pred_uid, NeedsStatInfo], [pred_used, NeedsStatInfo], [pred_user, NeedsStatInfo],
		[pred_writable, NeedsAccessInfo], [pred_xtype, NeedsType],
	]);
	return costlookup;
}

async function get_pred_cost(f: Find, p: Predicate): Promise<number> {
	let data_requirement_cost: number;
	let inherent_cost = NeedsUnknown;
	if (p.need_stat) data_requirement_cost = NeedsStatInfo;
	else if (p.need_inum) data_requirement_cost = NeedsInodeNumber;
	else if (p.need_type) data_requirement_cost = NeedsType;
	else data_requirement_cost = NeedsNothing;
	if (predicate_uses_exec(p)) {
		inherent_cost = p.args.exec_vec!.multiple ? NeedsEventualExec : NeedsImmediateExec;
	} else if (p.pred_func === pred_fprintf) {
		// the parser calculated the cost for us.
		inherent_cost = p.p_cost;
	} else {
		const cost = p.pred_func ? costTable().get(p.pred_func) : undefined;
		if (cost !== undefined) inherent_cost = cost;
		else {
			await error(f.proc, 0, 0, 'warning: there is no entry in the predicate evaluation cost table for predicate ' + p.p_name + '; please report this as a bug');
			inherent_cost = NeedsUnknown;
		}
	}
	return inherent_cost > data_requirement_cost ? inherent_cost : data_requirement_cost;
}

async function estimate_costs(f: Find, tree: Predicate | null): Promise<void> {
	if (tree) {
		await estimate_costs(f, tree.pred_right);
		await estimate_costs(f, tree.pred_left);
		tree.p_cost = await get_pred_cost(f, tree);
	}
}

export function get_eval_tree(f: Find): Predicate | null {
	return f.eval_tree;
}

const getrate = (p: Predicate | null) => (p ? p.est_success_rate : 1);

export function calculate_derived_rates(p: Predicate): number {
	if (p.pred_right) calculate_derived_rates(p.pred_right);
	if (p.pred_left) calculate_derived_rates(p.pred_left);
	switch (p.p_type) {
	case NO_TYPE:
	case PRIMARY_TYPE:
		return p.est_success_rate;
	case UNI_OP:
		// Unary operators must have exactly one operand.
		p.est_success_rate = fround(1.0 - p.pred_right!.est_success_rate);
		return p.est_success_rate;
	case BI_OP: {
		let rate: number;
		if (p.pred_func === pred_and) rate = fround(getrate(p.pred_right) * getrate(p.pred_left));
		else if (p.pred_func === pred_comma) rate = 1;
		else rate = fround(getrate(p.pred_right) + getrate(p.pred_left));
		p.est_success_rate = fround(constrain_rate(rate));
		return p.est_success_rate;
	}
	default:
		p.est_success_rate = 1;
		return p.est_success_rate;
	}
}

export async function build_expression_tree(f: Find, argv: Bytes[], end_of_leading_options: number): Promise<Predicate> {
	const argc = argv.length;
	f.predicates = null;
	// Skip the start points; count them.
	f.start_points = argv.slice(end_of_leading_options);
	let i: number;
	for (i = end_of_leading_options; i < argc && !looks_like_expression(argv[i], true); i++) ++f.num_start_points;

	// Enclose the expression in `( ... )' so a default -print applies to
	// the whole expression.
	const entry_open = find_parser(f, '(')!;
	const entry_close = find_parser(f, ')')!;
	const entry_print = find_parser(f, 'print')!;
	const end = { i: argc };
	await parse_openparen(f, entry_open, argv, end);
	f.last_pred!.p_name = '(';
	f.predicates!.artificial = true;
	parse_begin_user_args(f);
	pred_sanity_check(f.last_pred);

	// Build the input order list.
	while (i < argc) {
		f.state.already_issued_stat_error_msg = false;
		if (!looks_like_expression(argv[i], false)) {
			await error(f.proc, 0, 0, 'paths must precede expression: `' + argv[i] + "'");
			let exists = false;
			try { await f.sys.access(argv[i], 0); exists = true; } catch { /* no hint */ }
			if (exists) await error(f.proc, 0, 0, "possible unquoted pattern after predicate `" + f.last_pred!.p_name + "'?");
			throw new Exit(1);
		}
		const predicate_name = argv[i];
		const parse_entry = find_parser(f, predicate_name);
		await flush_parser_warnings(f);
		if (parse_entry === null) {
			// Command line option not recognized
			await error(f.proc, 1, 0, 'unknown predicate `' + predicate_name + "'");
		}
		const entry = parse_entry!;
		// Eat the test name, unless it is a predicate like -newerXY.
		if (entry.type !== 4 /* ARG_SPECIAL_PARSE */) i++;
		const oldi = i;
		const ptr = { i };
		const ok = await entry.parser_func!(f, entry, argv, ptr);
		i = ptr.i;
		if (!ok) {
			if (i < argc) {
				if (entry.type === 4 && i === oldi) {
					// The special parse function spat out the predicate.
					await error(f.proc, 1, 0, 'invalid predicate `' + predicate_name + "'");
				} else {
					await error(f.proc, 1, 0, 'invalid argument `' + argv[i] + "' to `" + predicate_name + "'");
				}
			} else {
				// Command line option requires an argument
				await error(f.proc, 1, 0, 'missing argument to `' + predicate_name + "'");
			}
		} else {
			f.last_pred!.p_name = predicate_name;
			// If the parser consumed an argument, save it.
			f.last_pred!.arg_text = i !== oldi ? argv[oldi] : null;
		}
		pred_sanity_check(f.last_pred);
		pred_sanity_check(f.predicates);
	}
	parse_end_user_args(f);
	if (f.predicates!.pred_next === null) {
		// Only global options were given: drop the `(' and add `-print'.
		f.predicates = f.last_pred = f.predicates!.pred_next;
		await parse_print(f, entry_print, argv, end);
		f.last_pred!.p_name = '-print';
		pred_sanity_check(f.last_pred);
		pred_sanity_check(f.predicates);
	} else if (!default_prints(f.predicates!.pred_next)) {
		// Predicates that produce output were given: drop the `('.
		f.predicates = f.predicates!.pred_next;
		pred_sanity_check(f.predicates);
	} else {
		// `( user-supplied-expression ) -print'.
		await parse_closeparen(f, entry_close, argv, end);
		f.last_pred!.p_name = ')';
		f.last_pred!.artificial = true;
		pred_sanity_check(f.last_pred);
		await parse_print(f, entry_print, argv, end);
		f.last_pred!.p_name = '-print';
		f.last_pred!.artificial = true;
		pred_sanity_check(f.last_pred);
		pred_sanity_check(f.predicates);
	}

	if (f.options.debug_options & (DebugExpressionTree | DebugTreeOpt)) {
		await f.proc.stderr.put('Predicate List:\n');
		await print_list(f, f.proc.stderr, f.predicates);
	}

	await check_option_combinations(f, f.predicates);
	pred_sanity_check(f.predicates);

	// Done parsing the predicates. Build the evaluation tree.
	const cur = { p: f.predicates as Predicate | null };
	f.eval_tree = await get_expr(f, cur, NO_PREC, null);
	calculate_derived_rates(f.eval_tree);

	// Left-over predicates (Debian bug #185202).
	if (cur.p !== null) {
		if (cur.p.pred_func === pred_closeparen) {
			// e.g. "find \( -true \) \)"
			await error(f.proc, 1, 0, "you have too many ')'");
		} else if (cur.p.p_name) {
			await error(f.proc, 1, 0, "unexpected extra predicate '" + cur.p.p_name + "'");
		} else {
			await error(f.proc, 1, 0, 'unexpected extra predicate');
		}
	}

	if (f.options.debug_options & (DebugExpressionTree | DebugTreeOpt)) {
		await f.proc.stderr.put('Eval Tree:\n');
		await print_tree(f, f.proc.stderr, f.eval_tree, 0);
	}

	await estimate_costs(f, f.eval_tree);

	// Rearrange the eval tree in optimal-predicate order.
	const root: Ref = { get: () => f.eval_tree, set: p => { f.eval_tree = p; } };
	await opt_expr(f, root);

	if (f.options.optimisation_level > 1) await do_arm_swaps(f, f.eval_tree);

	if (f.options.debug_options & (DebugExpressionTree | DebugTreeOpt)) {
		await f.proc.stderr.put('Optimized Eval Tree:\n');
		await print_tree(f, f.proc.stderr, f.eval_tree, 0);
		await f.proc.stderr.put('Optimized command line:\n');
		await print_optlist(f, f.proc.stderr, f.eval_tree);
		await f.proc.stderr.put('\n');
	}
	return f.eval_tree!;
}

export function newPredicate(): Predicate {
	return {
		pred_func: null, p_name: null, p_type: NO_TYPE, p_prec: NO_PREC, side_effects: false, no_default_print: false,
		need_stat: false, need_type: false, need_inum: false, p_cost: NeedsNothing, est_success_rate: 0, artificial: false,
		arg_text: null, args: {}, pred_next: null, pred_left: null, pred_right: null, perf: { visits: 0, successes: 0 },
		parser_entry: null,
	};
}

export function get_new_pred_noarg(f: Find, entry: ParserTable): Predicate {
	const p = get_new_pred(f, entry);
	p.arg_text = null;
	return p;
}

// A new predicate linked in as the last one in the predicates list.
export function get_new_pred(f: Find, entry: ParserTable): Predicate {
	// Options should not be turned into predicates.
	if (entry.type === ARG_OPTION || entry.type === ARG_POSITIONAL_OPTION) throw new Error('assertion failed: option as predicate');
	const new_pred = newPredicate();
	if (f.predicates === null) f.last_pred = f.predicates = new_pred;
	else {
		f.last_pred!.pred_next = new_pred;
		f.last_pred = new_pred;
	}
	new_pred.parser_entry = entry;
	new_pred.p_type = NO_TYPE;
	new_pred.p_prec = NO_PREC;
	new_pred.need_stat = true;
	new_pred.need_type = true;
	new_pred.p_cost = NeedsUnknown;
	new_pred.arg_text = 'ThisShouldBeSetToSomethingElse';
	new_pred.est_success_rate = 1;
	return new_pred;
}

// Like get_new_pred, but inserts an AND operator when the previous
// predicate is not an operator.
export function get_new_pred_chk_op(f: Find, entry: ParserTable, arg: Bytes | null): Predicate {
	const entry_and = lookup_parser('and')!;
	if (f.last_pred) {
		switch (f.last_pred.p_type) {
		case NO_TYPE:
			throw new Error('oops -- invalid default insertion of and!');
		case PRIMARY_TYPE:
		case CLOSE_PAREN: {
			// We need to interpose the and operator.
			const new_pred = get_new_pred_noarg(f, entry_and);
			new_pred.pred_func = pred_and;
			new_pred.p_name = '-a';
			new_pred.p_type = BI_OP;
			new_pred.p_prec = AND_PREC;
			new_pred.need_stat = false;
			new_pred.need_type = false;
			new_pred.need_inum = false;
			new_pred.arg_text = null;
			new_pred.side_effects = false;
			new_pred.no_default_print = false;
			break;
		}
		}
	}
	const new_pred = get_new_pred(f, entry);
	new_pred.arg_text = arg;
	new_pred.parser_entry = entry;
	return new_pred;
}

const cost_table: [number, Bytes][] = [
	[NeedsNothing, 'Nothing'], [NeedsInodeNumber, 'InodeNumber'], [NeedsType, 'Type'], [NeedsStatInfo, 'StatInfo'],
	[NeedsLinkName, 'LinkName'], [NeedsAccessInfo, 'AccessInfo'], [NeedsSyncDiskHit, 'SyncDiskHit'],
	[NeedsEventualExec, 'EventualExec'], [NeedsImmediateExec, 'ImmediateExec'], [NeedsUserInteraction, 'UserInteraction'],
	[NeedsUnknown, 'Unknown'],
];
const prec_table: [number, Bytes][] = [
	[NO_PREC, 'no'], [COMMA_PREC, 'comma'], [OR_PREC, 'or'], [AND_PREC, 'and'], [NEGATE_PREC, 'negate'], [MAX_PREC, 'max'],
];
const type_table: [number, Bytes][] = [
	[NO_TYPE, 'no'], [PRIMARY_TYPE, 'primary'], [UNI_OP, 'uni_op'], [BI_OP, 'bi_op'], [OPEN_PAREN, 'open_paren  '],
	[CLOSE_PAREN, 'close_paren '],
];
const cost_name = (cost: number) => cost_table.find(e => e[0] === cost)?.[1] ?? 'unknown';
const type_name = (type: number) => type_table.find(e => e[0] === type)?.[1] ?? 'unknown';
const prec_name = (prec: number) => prec_table.find(e => e[0] === prec)?.[1] ?? 'unknown ';

// Walk the expression tree NODE to FP. INDENT is the number of levels to
// indent the left margin.
export async function print_tree(f: Find, fp: Stream, node: Predicate | null, indent: number): Promise<void> {
	if (node === null) return;
	const pad = '    '.repeat(indent);
	let s = pad + 'pred=[' + print_predicate(node) + '] type=' + type_name(node.p_type) + ' prec=' + prec_name(node.p_prec);
	s += ' cost=' + cost_name(node.p_cost) + ' est_success_rate=' + cprintf('%#.4g', node.est_success_rate) + ' ' + (node.side_effects ? '' : 'no ') + 'side effects ';
	if (node.need_stat || node.need_type || node.need_inum) {
		let comma = false;
		s += 'Needs ';
		if (node.need_stat) { s += 'stat'; comma = true; }
		if (node.need_inum) { s += (comma ? ',' : '') + 'inode'; comma = true; }
		if (node.need_type) s += (comma ? ',' : '') + 'type';
	}
	s += '\n' + pad;
	await fp.put(s);
	if (node.pred_left === null && node.pred_right === null) {
		await fp.put('no children.\n');
		return;
	}
	if (node.pred_left) {
		await fp.put('left:\n');
		await print_tree(f, fp, node.pred_left, indent + 1);
	} else await fp.put('no left.\n');
	await fp.put(pad);
	if (node.pred_right) {
		await fp.put('right:\n');
		await print_tree(f, fp, node.pred_right, indent + 1);
	} else await fp.put('no right.\n');
}

