// Shared helpers for Con-Fuzion Claude Code hooks. Node only, no dependencies, so they behave the same on Windows and CI.
import { readFileSync } from 'node:fs';
import path from 'node:path';

/** Reads and parses the hook's JSON input from stdin. */
export function readInput() {
	try {
		return JSON.parse(readFileSync(0, 'utf8') || '{}');
	} catch {
		return {};
	}
}

/** Returns the project root (worktree root when running in a worktree). */
export function projectRoot(input) {
	const dir = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd();
	return toNativePath(dir);
}

/** Git Bash on Windows may hand us /c/Users/... paths; converts them to C:/Users/... */
export function toNativePath(p, platform = process.platform) {
	return platform === 'win32' ? p.replace(/^\/([a-zA-Z])(\/|$)/, '$1:/') : p;
}

/** Returns `file` relative to `root`, with forward slashes. */
export function relPath(root, file) {
	return path.relative(root, path.resolve(root, file)).split(path.sep).join('/');
}

/** Emits a PreToolUse permission decision ('deny' | 'ask') and exits. */
export function decide(decision, reason) {
	process.stdout.write(
		JSON.stringify({
			hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason },
		}),
	);
	process.exit(0);
}

/** True for real dotenv files; example/sample/template files are allowed. */
export function isSecretEnvFile(base) {
	const b = base.toLowerCase();
	const isEnv = /^\.env($|\.)/.test(b) || b.endsWith('.env');
	return isEnv && !/\.(example|sample|template)$/.test(b);
}

/** Stands for a `$` that the shell doesn't expand (single-quoted or escaped). */
export const LITERAL_DOLLAR = '\uE000';
/** Ends each element of an array literal. */
export const ITEM_END = '\uE001';

/**
 * Parses a Bash (or PowerShell, `ps`) command line into the simple commands it runs, in order, including those inside
 * `$(…)`, backticks and process substitutions. Text that isn't run (quoted words, comments, heredoc bodies) is no command.
 * Each command has `words`, `quoted` and `globbed` (per word: a wildcard outside quotes), `reads` (`<` targets), `input` (heredoc or here-string text), `from` (the
 * command piped into it), `call` (PowerShell's `&`) `block` (a PowerShell `{` ends it) and `owner` (the command whose PowerShell
 * parentheses it is in). `{ mark }` entries are the edges of a Bash subshell `(` or substitution `$(`.
 */
export function parseCommands(source, ps = false) {
	let text = source.replace(/\r\n?/g, '\n');
	let i = 0;
	let arith = 0;
	const esc = ps ? '`' : '\\';
	const out = [];
	const docs = []; // heredocs whose body starts on the next line
	const literal = (s) => s.replaceAll('$', LITERAL_DOLLAR);

	/** Runs `fn` over other text, then comes back. */
	const within = (inner, fn) => {
		const saved = [text, i];
		[text, i] = [inner, 0];
		fn();
		[text, i] = saved;
	};
	const sub = (fn, mark = '$(') => {
		if (!ps) out.push({ mark });
		fn();
		if (!ps) out.push({ mark: ')' });
	};

	function dollar() {
		if (text[i + 1] === '(') {
			const math = !ps && text[i + 2] === '(' ? 1 : 0;
			i += 2;
			arith += math;
			const start = out.length;
			sub(() => list(')'));
			arith -= math;
			const made = out.slice(start).filter((c) => !c.mark);
			if (made.length === 1 && made[0].words.join() === 'cat' && made[0].input) {
				return made[0].literal ? literal(made[0].input.trimEnd()) : made[0].input.trimEnd();
			}
			return '$()';
		}
		if (text[i + 1] === '{') {
			i += 2;
			return `\${${expand('}')}}`;
		}
		i++;
		return '$';
	}

	function backtick() {
		let inner = '';
		for (i++; i < text.length && text[i] !== '`'; i++) inner += text[i] === '\\' && text[i + 1] === '`' ? text[++i] : text[i];
		i++;
		sub(() => within(inner, () => list()));
		return '$()';
	}

	/** Double-quoted text up to `stop`, with the substitutions in it parsed. */
	function expand(stop) {
		let s = '';
		while (i < text.length) {
			const c = text[i];
			if (ps && c === '"' && c === stop && text[i + 1] === '"') {
				s += '"';
				i += 2;
			} else if (c === stop) {
				break;
			} else if (c === esc) {
				const next = text[i + 1] ?? '';
				if (next === '$') s += LITERAL_DOLLAR;
				else if (next !== '\n') s += ps || '"\\`'.includes(next) ? next : c + next;
				i += 2;
			} else if (c === '$') {
				s += dollar();
			} else if (c === '`') {
				s += backtick();
			} else {
				s += c;
				i++;
			}
		}
		i++;
		return s;
	}

	function readDocs(nested) {
		for (const d of docs.splice(0)) {
			let body = '';
			while (i < text.length) {
				const nl = text.indexOf('\n', i);
				const raw = text.slice(i, nl < 0 ? text.length : nl);
				const line = d.tabs ? raw.replace(/^\t+/, '') : raw;
				if (nested && line.startsWith(`${d.end})`)) {
					i += raw.length - line.length + d.end.length;
					break;
				}
				i += raw.length + 1;
				if (line === d.end) break;
				body += `${line}\n`;
			}
			d.cmd.input += body;
			d.cmd.literal = d.quoted;
			if (!d.quoted) within(body, () => expand());
		}
	}

	function hereDoc(cmd) {
		const m = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s;&|<>()'"\\])+)/.exec(text.slice(i, i + 300));
		if (!m) return false;
		i += m[0].length;
		docs.push({ cmd, tabs: m[1] === '-', quoted: /['"\\]/.test(m[2]), end: m[2].replace(/['"\\]/g, '') });
		return true;
	}

	const PATTERN = /[\s(]*(?:'[^']*'|"(?:\\.|[^"\\])*"|\\.|[^)'"\\])*\)/y;
	const ESAC = /(?:\s|#[^\n]*\n)*esac\b/y;
	const LEADING = ['if', 'elif', 'then', 'else', 'do', 'while', 'until', '!', '{', 'time'];
	/** Parses up to `close`. With `elements`, it's an array literal: the words are collected there and nothing is run. */
	function list(close, elements) {
		const fresh = (from = null, call = false) => ({ words: [], quoted: [], globbed: [], reads: [], input: '', from, call });
		let cases = 0;
		let pattern = false; // a case pattern is next
		const verb = () => cmd.words.find((w) => !LEADING.includes(w));
		let cmd = fresh();
		let word = null;
		let wasQuoted = false;
		let globbed = false;
		let redirect = '';
		const add = (s) => {
			word = (word ?? '') + s;
		};
		const endWord = () => {
			if (word !== null) {
				if (redirect === '<') cmd.reads.push(word);
				else if (redirect === '<<<') cmd.input += `${word}\n`;
				else if (!redirect) {
					cmd.words.push(word);
					cmd.quoted.push(wasQuoted);
					cmd.globbed.push(globbed);
					if (!ps && !elements && !wasQuoted && verb() === word && /^(case|esac)$/.test(word)) cases = Math.max(0, cases + (word === 'case' ? 1 : -1));
					if (cases && !wasQuoted && word === 'in' && verb() === 'case' && cmd.words.filter((w) => !LEADING.includes(w)).length === 3) pattern = true;
				}
				redirect = '';
			}
			word = null;
			wasQuoted = false;
			globbed = false;
		};
		const end = (sep) => {
			endWord();
			redirect = '';
			const empty = !cmd.words.length && !cmd.reads.length && !cmd.input && !docs.some((d) => d.cmd === cmd);
			if (elements) elements.push(...cmd.words);
			else if (!empty) out.push(cmd);
			const last = empty ? out.findLast((c) => !c.mark) : cmd;
			cmd = fresh(sep === '|' ? last : empty && sep === '\n' ? cmd.from : null, ps && sep === '&');
		};
		while (i < text.length) {
			if (pattern) {
				pattern = false;
				ESAC.lastIndex = PATTERN.lastIndex = i;
				if (!ESAC.test(text) && PATTERN.test(text)) {
					const inner = text.slice(i, PATTERN.lastIndex);
					i = PATTERN.lastIndex;
					within(inner, () => expand());
				}
				end();
				continue;
			}
			const c = text[i];
			const two = text.slice(i, i + 2);
			if (!ps && '()|&<>'.includes(c) && word !== ']]' && verb() === '[[' && !cmd.words.includes(']]')) {
				add(c);
				i++;
			} else if (c === '\n') {
				i++;
				end('\n');
				readDocs(close === ')');
			} else if (c === ' ' || c === '\t') {
				i++;
				endWord();
			} else if (c === '#' && word === null) {
				while (i < text.length && text[i] !== '\n') i++;
			} else if (ps && two === '<#') {
				const stop = text.indexOf('#>', i);
				i = stop < 0 ? text.length : stop + 2;
			} else if (c === esc) {
				if (text[i + 1] !== '\n') add(text[i + 1] === '$' ? LITERAL_DOLLAR : (text[i + 1] ?? ''));
				i += 2;
			} else if (ps && word === null && /^@['"]\s*\n/.test(text.slice(i, i + 40))) {
				// A here-string, up to the line that starts with its closing quote and @.
				const stop = text.indexOf(`\n${text[i + 1]}@`, i);
				const body = text.slice(text.indexOf('\n', i) + 1, stop < 0 ? text.length : Math.max(stop, i + 3));
				if (text[i + 1] === '"') within(body, () => expand());
				add(literal(body));
				wasQuoted = true;
				i = stop < 0 ? text.length : stop + 3;
			} else if (c === "'" || (!ps && two === "$'")) {
				const ansi = c === '$';
				i += ansi ? 2 : 1;
				wasQuoted ||= word === null;
				add('');
				for (; i < text.length; i++) {
					if (text[i] === "'" && !(ps && text[i + 1] === "'")) break;
					if ((ansi && text[i] === '\\') || text[i] === "'") i++;
					add(literal(text[i] ?? ''));
				}
				i++;
			} else if (c === '"') {
				i++;
				wasQuoted ||= word === null;
				add(expand('"'));
			} else if (c === '$') {
				add(dollar());
				globbed = true;
			} else if (c === '`') {
				add(backtick());
				globbed = true;
			} else if (!ps && two === '&>') {
				endWord();
				redirect = '>';
				i += text[i + 2] === '>' ? 3 : 2;
			} else if (c === ';' || c === '&' || c === '|') {
				const double = text[i + 1] === c;
				i += double || two === '|&' ? 2 : 1;
				end(double ? '' : c);
				pattern = cases > 0 && (two === ';;' || two === ';&');
				if (pattern && text[i] === '&') i++;
			} else if (!ps && c === '(' && /^\w+\+?=$/.test(word ?? '')) {
				const items = [];
				i++;
				sub(() => list(')', items));
				add(items.map((w) => w + ITEM_END).join(''));
			} else if (c === '(') {
				const math = !ps && two === '((' && word === null && !cmd.words.length ? 1 : 0;
				const owner = ps ? cmd : null;
				end();
				i++;
				arith += math;
				const start = out.length;
				sub(() => list(')'), '(');
				arith -= math;
				if (owner?.words.length) for (const inner of out.slice(start)) inner.owner ??= owner;
			} else if (c === ')') {
				i++;
				endWord();
				end();
				if (close === ')') return;
			} else if (ps && (c === '{' || c === '}') && !word?.includes('/')) {
				i++;
				endWord();
				if (c === '{') cmd.block = true;
				end();
			} else if (c === '<' || c === '>') {
				if (/^(\d+|\*)$/.test(word ?? '') && !wasQuoted) word = null;
				endWord();
				if (!ps && text[i + 1] === '(') {
					i += 2;
					sub(() => list(')'));
					add(`${c}()`);
				} else if (!ps && text.startsWith('<<<', i)) {
					redirect = '<<<';
					i += 3;
				} else if (!ps && two === '<<' && !arith && hereDoc(cmd)) {
					continue;
				} else {
					redirect = c;
					i += 1 + /^[<>|&]*/.exec(text.slice(i + 1, i + 3))[0].length;
				}
			} else {
				add(c);
				globbed ||= '*?[{'.includes(c);
				i++;
			}
		}
		end();
	}

	list();
	return out;
}
