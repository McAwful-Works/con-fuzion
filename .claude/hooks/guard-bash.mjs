// PreToolUse (Bash|PowerShell): protects main, blocks force-push / merges / releases / AWS / terraform apply / printing
// secrets; asks before adding packages. Best-effort guard. GitHub refuses pushes to main; for tags, releases and merges
// there is no other stop, because sessions use the owner's login. It reads the command line only: a script that is written
// and then run, or a program that starts another one, isn't seen. The tests are in guard-bash.test.mjs.
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readInput, projectRoot, toNativePath, parseCommands, LITERAL_DOLLAR, ITEM_END, decide, isSecretEnvFile } from './lib.mjs';

const input = readInput();
const command = (input.tool_input && input.tool_input.command) || '';
if (!command.trim()) process.exit(0);

let question = null; // asked only if nothing is denied
const branchCache = new Map();
/** Current branch of the repo containing `dir` ('' if unknown). */
function branchAt(dir) {
	if (!branchCache.has(dir)) {
		let b = '';
		try {
			b = execFileSync('git', ['branch', '--show-current'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
		} catch {
			// not a repo / dir missing: branch checks are skipped
		}
		branchCache.set(dir, b);
	}
	return branchCache.get(dir);
}
const isMain = (b) => b === 'main' || b === 'master';
const MAIN_REF = /^\+?([^:]*:)?(refs\/heads\/)?(main|master)$/;

/** Splits a command line into simple command segments, each a token array (quotes and $( ) wrappers stripped). */
function segments(cmd) {
	const joined = cmd.replace(/\\\r?\n/g, ' ').replace(/`\r?\n/g, ' '); // bash / PowerShell line continuations
	const out = [[]];
	for (const t of joined.match(/"(?:\\.|[^"\\])*"|'[^']*'|&&|\|\||[;|\n]|[^\s;|&"']+|&/g) || []) {
		if (['&&', '||', ';', '|', '\n', '&'].includes(t)) out.push([]);
		else out[out.length - 1].push(t.replace(/^["']|["']$/g, '').replace(/^(\$\(|`|\()+/, '').replace(/\)+$/, ''));
	}
	return out.filter((t) => t.length > 0);
}

/** Program name of a token: basename, lower-cased, without .exe/.cmd. */
const prog = (t) => path.win32.basename(t).toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

/** Index of the first non-option token at or after `start`, skipping values of options that take one. */
function firstWord(tokens, start, valueOpts) {
	let i = start;
	while (i < tokens.length && tokens[i].startsWith('-')) {
		if (valueOpts.includes(tokens[i])) i++;
		i++;
	}
	return i;
}

const READERS = ['cat', 'type', 'less', 'more', 'head', 'tail', 'bat', 'get-content', 'gc', 'grep', 'rg', 'sed', 'awk', 'nl', 'strings',
	'xxd', 'od', 'base64', 'select-string', 'sls', 'findstr', 'format-hex', 'copy', 'cp', 'import-csv'];
const INSTALL = ['install', 'i', 'add', 'in', 'isntall'];
const GUARDED = ['git', 'gh', 'terraform', 'tofu', 'npm', 'pnpm', 'yarn', 'cat', 'type', 'get-content', 'grep', 'bash', 'sh', 'pwsh', 'powershell', 'cmd'];

function checkGit(sub, args, branch) {
	// A fast-forward-only pull, or merge of an origin/ ref, just syncs main with origin, so allow it.
	const merged = args.filter((a) => !a.startsWith('-'));
	const fromOrigin = merged.length > 0 && merged.every((r) => /^(refs\/remotes\/)?origin\//.test(r));
	const ffOnly = args.includes('--ff-only') && !args.some((a) => /^--(no-)?ff$/.test(a)) && (sub === 'pull' || (sub === 'merge' && fromOrigin));
	if (isMain(branch) && !ffOnly && ['commit', 'merge', 'cherry-pick', 'revert', 'am', 'rebase', 'pull'].includes(sub)) {
		decide('deny', `guard-bash: you are on "${branch}". Never change main locally; create a branch (feat/…, fix/…, chore/…) first.`);
	}
	if (sub === 'branch' && args.some((a) => ['-f', '--force', '-M', '-m', '-D'].includes(a)) && args.some((a) => /^(main|master)$/.test(a))) {
		decide('deny', 'guard-bash: moving, renaming or deleting main is blocked.');
	}
	if (sub === 'update-ref' && args.some((a) => /refs\/heads\/(main|master)$/.test(a))) {
		decide('deny', 'guard-bash: updating refs/heads/main is blocked.');
	}
	// `git tag` lists unless it is given a name to create, or a create/move/delete flag. List-mode flags win.
	const TAG_LIST = /^(-l|--list|-n\d*|--contains|--no-contains|--merged|--no-merged|--points-at|--sort|--format|--column|--no-column|-v|--verify|-i|--ignore-case)(=|$)/;
	const TAG_WRITE = /^(-a|--annotate|-s|--sign|-u|--local-user|-d|--delete|-f|--force|-m|--message|-F|--file)(=|$)/;
	const tagWrites = args.some((a) => TAG_WRITE.test(a)) || (args.some((a) => !a.startsWith('-')) && !args.some((a) => TAG_LIST.test(a)));
	if (sub === 'tag' && tagWrites && !(args.some((a) => TAG_LIST.test(a)) && !args.some((a) => /^(-d|--delete|-f|--force)$/.test(a)))) {
		decide('deny', 'guard-bash: creating, moving or deleting tags is the owner\'s job (docs/releasing.md).');
	}
	// Tags pushed by short name (`git push origin v1.0.0`) count too: any refspec side that looks like a v-tag.
	const refs = args.filter((a) => !a.startsWith('-')).slice(1);
	const tagLike = (r) => r.replace(/^\+/, '').split(':').some((side) => /^v\d/.test(side) || /^refs\/tags\//.test(side));
	if (sub === 'push' && (args.some((a) => a === '--tags' || a === '--follow-tags') || refs.some(tagLike) || refs.some((r) => /^\+?(release\/|refs\/heads\/release\/)/.test(r.split(':').pop())))) {
		decide('deny', 'guard-bash: pushing tags or to release/* is blocked. Releases are cut by the owner (docs/releasing.md).');
	}
	if (sub === 'push') {
		const force = args.some((a) => a === '--force' || a === '-f' || /^\+/.test(a) || /^-[a-z]*f[a-z]*$/.test(a));
		if (force && !args.some((a) => a.startsWith('--force-with-lease'))) {
			decide('deny', 'guard-bash: plain force-push is blocked. Use --force-with-lease on your own branch, never on main.');
		}
		const refspecs = args.filter((a) => !a.startsWith('-')).slice(1); // first non-option is the remote
		const headIsMain = isMain(branch) && refspecs.some((r) => /^\+?(HEAD|@)(:|$)/.test(r));
		if (refspecs.some((r) => MAIN_REF.test(r)) || headIsMain || (isMain(branch) && refspecs.length === 0) || args.includes('--all') || args.includes('--mirror')) {
			decide('deny', 'guard-bash: pushing to main is blocked. Push your branch and open a PR; the owner merges.');
		}
	}
}

function checkTool(tool, tokens, idx) {
	if (tool === 'gh') {
		const [sub, ...args] = tokens.slice(firstWord(tokens, idx + 1, ['-R', '--repo']));
		if (sub === 'pr' && args.includes('merge')) {
			decide('deny', 'guard-bash: Claude never merges PRs. Tell the user the PR is ready; the owner merges.');
		}
		if (sub === 'release' && ['create', 'edit', 'delete', 'upload'].includes(args[0])) {
			decide('deny', 'guard-bash: releases are cut by the owner (docs/releasing.md).');
		}
		if (sub === 'api' && args.some((a) => /\/pulls\/\d+\/merge\b|\/merges\b/.test(a))) {
			decide('deny', 'guard-bash: merging via the API is blocked. The owner merges.');
		}
	}
	if (tool === 'terraform' || tool === 'tofu') {
		const sub = tokens[firstWord(tokens, idx + 1, [])];
		if (['apply', 'destroy', 'import'].includes(sub)) {
			decide('deny', `guard-bash: "terraform ${sub}" is run by the owner only. Run fmt/validate/plan and share the plan.`);
		}
	}
	if (['npm', 'pnpm', 'yarn'].includes(tool)) {
		// Find the install verb anywhere (covers --prefix x, -w x, --filter x, `yarn workspace x add`).
		const v = tokens.findIndex((t, i) => i > idx && INSTALL.includes(t));
		if (v > 0 && tokens.slice(v + 1).some((a) => !a.startsWith('-'))) {
			question ??= `Dependency gate: "${tokens.slice(idx).join(' ')}" adds packages. Approve only if needed for the current issue.`;
		}
	}
}

/** Reads the text itself, so it also sees words that aren't run. Kept as it is: the second pass only adds to it. */
function scan(cmd, startDir, depth = 0) {
	let dir = startDir;
	for (const tokens of segments(cmd)) {
		const first = prog(tokens[0]);

		// Nested command lines: bash -c "...", powershell -Command "...", cmd /c "...", or a quoted string that starts
		// with a guarded tool. Other quoted text (commit messages, echo) is not rescanned, to avoid false positives.
		if (depth < 3) {
			tokens.forEach((t, i) => {
				if (i === 0 || !/\s/.test(t)) return;
				const launcher = ['-c', '-command', '/c', '/k', '-encodedcommand'].includes(tokens[i - 1].toLowerCase());
				if (launcher || GUARDED.includes(prog(t.trim().replace(/^(\$\(|`|\()+/, '').split(/\s/)[0]))) scan(t, dir, depth + 1);
			});
		}

		// Track `cd X` so later git commands check the right checkout.
		if (['cd', 'set-location', 'pushd', 'sl'].includes(first) && tokens[1]) {
			dir = path.resolve(dir, tokens[1]);
			continue;
		}

		if (READERS.includes(first) && tokens.slice(1).some((t) => isSecretEnvFile(path.basename(t)))) {
			decide('deny', 'guard-bash: reading .env files is not allowed. Ask the user for the specific non-secret value you need.');
		}

		const idx = tokens.findIndex((t) => ['git', 'gh', 'terraform', 'tofu', 'npm', 'pnpm', 'yarn'].includes(prog(t)));
		if (idx < 0) continue;
		const tool = prog(tokens[idx]);

		if (tool === 'git') {
			const cIdx = tokens.indexOf('-C', idx);
			const gitDir = cIdx > idx && tokens[cIdx + 1] ? path.resolve(dir, tokens[cIdx + 1]) : dir;
			const branch = branchAt(gitDir);
			const s = firstWord(tokens, idx + 1, ['-C', '-c', '--git-dir', '--work-tree']);
			const [sub, ...args] = tokens.slice(s);
			// `git switch -c X` / `git checkout -b X` earlier in the same command line moves later segments off main.
			const nb = sub === 'switch' ? args.findIndex((a) => ['-c', '-C', '--create'].includes(a)) : -1;
			const cb = sub === 'checkout' ? args.findIndex((a) => ['-b', '-B'].includes(a)) : -1;
			const created = nb >= 0 ? args[nb + 1] : cb >= 0 ? args[cb + 1] : undefined;
			if (created) {
				branchCache.set(gitDir, created);
				continue;
			}
			checkGit(sub, args, branch);
		}
		checkTool(tool, tokens, idx);
	}
}

// ---- Second pass: the commands the shell would run, as parseCommands reads them ----

const session = toNativePath(input.cwd || projectRoot(input));
const deny = (reason) => decide('deny', `guard-bash: ${reason}`);

// Runs before anyone has approved the command, in a folder that the command names: no fetching, and only plain names as refs.
function git(dir, ...args) {
	try {
		return execFileSync('git', args, { cwd: dir, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}

function canRead(dir) {
	try {
		return Boolean(readdirSync(dir));
	} catch {
		return false;
	}
}

const gitDirs = new Map();
const worktrees = new Map(); // made earlier in the same command, so they can't be read yet
const repos = new Map();
/** The checkout that contains `dir`, or the session's own if `dir` can't be read: { dir, branch, previous }. */
function repoAt(dir) {
	const made = [...worktrees].find(([p]) => dir === p || dir.startsWith(p + path.sep));
	if (made) return made[1];
	if (!gitDirs.has(dir)) gitDirs.set(dir, git(dir, 'rev-parse', '--absolute-git-dir'));
	const key = gitDirs.get(dir);
	if (key === null) return dir === session || canRead(dir) ? { dir, branch: '', previous: '' } : repoAt(session);
	if (!repos.has(key)) repos.set(key, { dir, branch: git(dir, 'branch', '--show-current') ?? '', previous: git(dir, 'rev-parse', '--abbrev-ref', '@{-1}') ?? '' });
	return repos.get(key);
}

/** The branch a `switch` or `checkout` moves to: '' for a detached HEAD, null if it moves nowhere we can tell. */
function switchTarget(repo, sub, args) {
	const c = args.findIndex((a) => (sub === 'switch' ? /^(-c|-C|--create|--force-create|--orphan)(=|$)/ : /^(-b|-B|--orphan)(=|$)/).test(a));
	if (c >= 0) return args[c].includes('=') ? args[c].split('=')[1] : (args[c + 1] ?? null);
	if (args.some((a) => a === '--detach' || a === '-d')) return '';
	if (args.some((a) => a === '-p' || a === '--patch')) return null;
	const names = args.filter((a) => a === '-' || !a.startsWith('-'));
	if (names.length !== 1 || (args.includes('--') && args.indexOf('--') < args.indexOf(names[0]))) return null;
	if (names[0] === '-' || names[0] === '@{-1}') return repo.previous;
	const name = names[0].replace(args.some((a) => a === '-t' || a.startsWith('--track')) ? /^origin\// : /^(refs\/)?heads\//, '');
	const known = /^[\w./-]+$/.test(name) && ['heads', 'remotes/origin'].some((r) => git(repo.dir, 'rev-parse', '--verify', '--quiet', `refs/${r}/${name}`) !== null);
	if (isMain(name) || known) return name;
	const commit = sub === 'checkout' && /^[\w./-]+$/.test(name) && git(repo.dir, 'rev-parse', '--verify', '--quiet', name) !== null;
	return commit ? '' : null;
}

// Programs that run the command in their arguments, with their options that take a value.
const WRAPPERS = {
	sudo: ['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-r', '-t', '-T', '-U', '--user', '--group'],
	env: ['-u', '--unset', '-C', '--chdir'], command: [], builtin: [], exec: ['-a'], nohup: [], winpty: [],
	time: ['-f', '-o'], timeout: ['-s', '--signal', '-k', '--kill-after'], nice: ['-n', '--adjustment'],
	xargs: ['-I', '-n', '-P', '-L', '-d', '-a', '-E', '-s', '--max-args', '--max-procs', '--delimiter', '--arg-file'],
	wsl: ['-d', '-u', '--distribution', '--user'], '.': [],
	start: [], saps: [], 'start-process': ['-argumentlist', '-args', '-workingdirectory', '-verb', '-windowstyle', '-credential',
		'-redirectstandardoutput', '-redirectstandarderror', '-redirectstandardinput'],
};
WRAPPERS.start = WRAPPERS.saps = WRAPPERS['start-process'];
const KEYWORDS = ['if', 'then', 'else', 'elif', 'elseif', 'do', 'while', 'until', 'try', 'catch', 'finally', 'return', '!', '{', '}', '%',
	'foreach-object', 'begin', 'process', 'end'];
const ASSIGNMENT = /^([A-Za-z_]\w*)\+?=([\s\S]*)$/;
const SHELLS = ['bash', 'sh', 'zsh', 'dash', 'ksh'];

const vars = new Map();
const lists = new Set(); // the ones that hold several words: arrays and loop variables
function setVar(name, value) {
	if (value.length > 10_000) return;
	vars.set(name, value.replaceAll(ITEM_END, ' ').trim());
	if (value.includes(ITEM_END)) lists.add(name);
	else lists.delete(name);
}
const listName = (w) => /^\$\{?(\w+)(?:\[[@*]\])?\}?$/.exec(w ?? '')?.[1];
const isList = (w) => lists.has(listName(w));
const knownVars = (w) => w.replace(/\$(?:env:)?(?:(\w+)|\{(?:env:)?(\w+)(?:\[[@*]\])?\})/gi, (all, a, b) => vars.get(a ?? b) ?? all).replaceAll(LITERAL_DOLLAR, '$');

function walk(cmds, startDir, ps, depth) {
	const at = { dir: startDir, stack: [], ps, depth, prev: null };
	const scopes = [];
	let env = false; // a substitution just before named a .env file
	for (const cmd of cmds) {
		if (cmd.mark === '(') {
			scopes.push([at.dir, env]);
			env = false;
		} else if (cmd.mark) {
			const [dir, before] = scopes.pop();
			at.dir = dir;
			env ||= before;
		} else {
			const raw = cmd.words;
			cmd.words = raw.flatMap((w, i) => {
				const value = knownVars(w);
				return value !== w && (isList(w) || (!cmd.quoted[i] && /^\$[\w{:}]+$/.test(w) && !ps)) ? value.split(/\s+/) : [value];
			});
			cmd.reads = cmd.reads.map(knownVars);
			cmd.envSub = env;
			const { prev } = at;
			if (ps && prev?.paren && prev.words.length && !/^[$.]/.test(prev.words[0]) && !SILENT.includes(prog(prev.words[0])) &&
				![...KEYWORDS, 'foreach', 'switch', 'join-path'].includes(prog(prev.words[0])) && cmd.words.some(namesEnv)) denyEnv();
			// A list variable where the program goes may stand for any of its values.
			const at0 = raw.findIndex((w) => !KEYWORDS.includes(w));
			const program = isList(raw[at0]) ? (vars.get(listName(raw[at0])) ?? '').split(/\s+/) : [];
			for (const p of program) run([p, ...cmd.words.slice(at0 + program.length)], cmd, at);
			run(cmd.words, cmd, at);
			env = (scopes.length > 0 && env) || cmd.words.some(namesEnv);
			at.prev = cmd;
		}
	}
}

/** Checks one command, then whatever it runs in turn. The hook has 10 seconds, so past the deadline it asks instead. */
const deadline = Date.now() + 5000;
function run(w, cmd, at) {
	if (Date.now() > deadline) throw new Error('too slow');
	if (cmd.reads.some(namesEnv)) denyEnv();
	const opener = prog(w[0] ?? '');
	if (OPENS_INPUT.includes(opener) || (at.ps && ['cat', 'type'].includes(opener))) {
		for (let c = cmd.from; c; c = c.from) if (c.words.some(namesEnv)) denyEnv();
	}
	const nested = (text, ps) => at.depth < 8 && walk(parseCommands(text, ps), at.dir, ps, at.depth + 1);

	// PowerShell: `$x = …`, `[type]$x = …`, `$a.b = …` and `key = …` in a hashtable run what follows, and a lone word before a
	// block is a switch label.
	const eq = at.ps ? w.findIndex((a, i) => i > 0 && !cmd.quoted[i] && /^[-+*/%?]{0,2}=$/.test(a)) : -1;
	if (eq > 1 || (eq === 1 && !/^\$[\w:]+$/.test(w[0]))) {
		if (eq === 1 || /^[$[@]/.test(w[0])) return cmd.quoted[eq + 1] ? undefined : run(w.slice(eq + 1), { ...cmd, quoted: [], block: false }, at);
	}
	if (at.ps && cmd.block && w.length === 1 && !KEYWORDS.includes(w[0].toLowerCase()) && !cmd.call) return;
	// PowerShell: `$x = …` runs what follows, and a quoted word is a value unless `&` or `.` calls it.
	if (at.ps && /^\$[\w:]+=?/.test(w[0] ?? '')) {
		const m = /^\$(?:\w+:)?(\w+)(?:[-+]?=(.*))?$/s.exec(w[0]);
		const apart = /^[-+]?=$/.test(w[1] ?? '');
		if (m && (apart || m[2] !== undefined)) {
			const rest = apart ? w.slice(2) : [m[2], ...w.slice(1)].filter(Boolean);
			setVar(m[1], rest.join(' '));
			if (apart ? !cmd.quoted[2] : rest.length > 1) run(rest, { ...cmd, quoted: [] }, at);
			return;
		}
	}
	if (at.ps === true && cmd.quoted[0] && !cmd.call) return;

	for (;;) {
		const m = !at.ps && ASSIGNMENT.exec(w[0] ?? '');
		if (m) setVar(m[1], m[2]);
		else if (w[0] === 'function') w = w.slice(1);
		else if (!KEYWORDS.includes((w[0] ?? '').toLowerCase())) break;
		w = w.slice(1);
	}
	if (!w.length) return;
	// `$(which x) …` runs x, and `for v in …` gives v those values.
	const { prev } = at;
	if (w[0] === '$()' && prev && /^(which|where|command|type)$/.test(prog(prev.words[0] ?? ''))) return run([prev.words.at(-1), ...w.slice(1)], { ...cmd, quoted: [] }, at);
	if (w[0] === 'for' && w[2] === 'in') {
		setVar(w[1], w.slice(3).join(' '));
		lists.add(w[1]);
		return;
	}
	const first = prog(w[0]);
	const args = w.slice(1);
	checkEnvFile(first, args, cmd);

	if (['export', 'declare', 'local', 'readonly', 'typeset'].includes(first)) {
		for (const m of args.map((a) => ASSIGNMENT.exec(a))) if (m) setVar(m[1], m[2]);
	} else if (['cd', 'chdir', 'sl', 'set-location', 'pushd', 'push-location'].includes(first)) {
		const colon = args.map((a) => /^-(?:literal)?path:(.+)$/i.exec(a)?.[1]).find(Boolean);
		const target = colon ?? args.find((a) => !/^(-.*|\/d)$/i.test(a)) ?? (args.includes('-') ? '-' : '~');
		if (first.startsWith('push')) at.stack.push(at.dir);
		at.dir = path.resolve(at.dir, toNativePath(target.replace(/^(~|\$HOME|\$\{HOME\})(?=$|[\\/])/, () => os.homedir())));
	} else if (['popd', 'pop-location'].includes(first)) {
		at.dir = at.stack.pop() ?? at.dir;
	} else if (SHELLS.includes(first)) {
		const c = args.findIndex((a) => /^-\w*c\w*$/.test(a));
		if (c >= 0) nested(args.slice(c + 1).find((a) => !a.startsWith('-')) ?? '', false);
		else if (!args.some((a) => !a.startsWith('-'))) nested(cmd.input || fed(cmd), false);
	} else if (['pwsh', 'powershell'].includes(first)) {
		const enc = args.findIndex((a) => /^[-/]e(c|n\w*)?$/i.test(a));
		const c = args.findIndex((a) => /^[-/]c(o\w*)?$/i.test(a) || /\s/.test(a));
		if (enc >= 0) nested(Buffer.from(args[enc + 1] ?? '', 'base64').toString('utf16le'), true);
		else if (c >= 0 || first === 'powershell') nested(args.slice(/^[-/]/.test(args[c] ?? '') ? c + 1 : Math.max(c, 0)).join(' '), true);
		nested(cmd.input || fed(cmd), true);
	} else if (first === 'cmd') {
		const c = args.findIndex((a) => /^\/{1,2}[ck]$/i.test(a));
		if (c >= 0) nested(args.slice(c + 1).join(' ').replaceAll('^', ''), 'cmd');
	} else if (['eval', 'trap', 'iex', 'invoke-expression'].includes(first)) {
		nested(args.filter((a) => !/^-command$/i.test(a)).join(' ') || fed(cmd), at.ps);
	} else if (['find', 'fd'].includes(first)) {
		args.forEach((a, i) => {
			if (!/^-(exec|execdir|ok|okdir|x|X)$/.test(a)) return;
			const stop = args.findIndex((b, j) => j > i && (b === ';' || b === '+'));
			const found = args.slice(0, i).some(namesEnv) ? '.env' : '{}';
			run(args.slice(i + 1, stop < 0 ? undefined : stop).map((b) => b.replaceAll('{}', found)), { ...cmd, quoted: [] }, at);
		});
	} else if (Object.hasOwn(WRAPPERS, first)) {
		if (first === 'command' && /^-[vV]/.test(args[0] ?? '')) return; // only looks it up
		let n = 0;
		while (n < args.length && (args[n].startsWith('-') || ASSIGNMENT.test(args[n]) || /^\/\w+$/.test(args[n]) || !args[n])) {
			if (first === 'env' && /^(-S|--split-string)/.test(args[n])) nested(args.slice(n).join(' ').replace(/^(-S|--split-string)=?/, ''), false);
			if (args[n++] === '--') break;
			if (WRAPPERS[first].includes(args[n - 1]) || (WRAPPERS[first] === WRAPPERS.start && WRAPPERS.start.includes(args[n - 1].toLowerCase()))) n++;
		}
		if (first === 'timeout') n++; // the duration
		run(args.slice(n), { ...cmd, quoted: [] }, at);
	} else {
		checkProgram(first, w, at, cmd);
	}
}

/** Text that echo, printf or a heredoc pipes into `cmd`. */
const fed = ({ from }) => from?.input || (/^(echo|printf|write-output)$/.test(prog(from?.words[0] ?? '')) ? from.words.slice(1).join(' ') : '');

function checkProgram(first, w, at, cmd) {
	const args = w.slice(1);
	const viaPython = /^(python|py|pipx|uvx)[\d.]*$/.test(first) && args.some((a, i) => a === 'awscli' && (first.startsWith('uvx') || ['-m', 'run'].includes(args[i - 1])));
	const viaDocker = ['docker', 'podman'].includes(first) && args.some((a) => /^(amazon|public\.ecr\.aws\/aws-cli)\/aws-cli(:|$)/.test(a));
	if (first === 'aws' || viaPython || viaDocker) deny('AWS commands are run by the owner only. Say what you need and the owner runs it.');

	const image = ['docker', 'podman'].includes(first) ? args.findIndex((a) => /(^|\/)(hashicorp\/terraform|opentofu)([:@]|$)/.test(a)) : -1;
	if (image >= 0) return checkProgram('terraform', ['terraform', ...args.slice(image + 1)], at, cmd);

	if (first === 'git') {
		const s = firstWord(w, 1, ['-C', '-c', '--git-dir', '--work-tree']);
		let dir = at.dir;
		w.slice(1, s).forEach((a, i) => {
			const gitDir = a === '--git-dir' ? w[i + 2] : /^--git-dir=(.*)$/.exec(a)?.[1];
			if (a === '-C') dir = path.resolve(dir, toNativePath(w[i + 2] ?? ''));
			if (gitDir) dir = path.resolve(dir, toNativePath(gitDir));
		});
		const [sub, ...rest] = w.slice(s);
		const repo = repoAt(dir);
		checkGit(sub, rest, repo.branch);
		// Git takes a shortened long option, and --branches means --all.
		if (sub === 'push' && rest.some((a) => /^--(ta|fol|al|mi|br)/.test(a))) deny('pushing tags or every branch is blocked. Push your own branch.');
		if (sub === 'worktree' && rest[0] === 'add') {
			const b = rest.findIndex((a) => a === '-b' || a === '-B');
			const [place, start] = rest.filter((a, i) => i > 0 && !a.startsWith('-') && !['-b', '-B', '--reason'].includes(rest[i - 1]));
			if (place) worktrees.set(path.resolve(dir, toNativePath(place)), { dir, branch: b > 0 ? rest[b + 1] : (start ?? path.basename(place)), previous: '' });
		}
		const target = ['switch', 'checkout'].includes(sub) ? switchTarget(repo, sub, rest) : null;
		if (target !== null) [repo.previous, repo.branch] = [repo.branch, target];
	}
	if (['gh', 'terraform', 'tofu', 'npm', 'pnpm', 'yarn'].includes(first)) checkTool(first, w, 0);
	if (first === 'gh') {
		const [sub, ...rest] = w.slice(firstWord(w, 1, ['-R', '--repo']));
		const verb = rest[firstWord(rest, 0, ['-R', '--repo'])];
		if (sub === 'release' && verb && !['list', 'ls', 'view', 'download', 'verify', 'verify-asset', 'help'].includes(verb)) {
			deny('releases are cut by the owner (docs/releasing.md).');
		}
		if (sub === 'api') checkGhApi(rest, cmd, at.prev);
	}
	if (first === 'terraform' || first === 'tofu') {
		const s = firstWord(w, 1, []);
		const [sub, ...rest] = w.slice(s);
		const help = w.some((a, i) => /^--?(h|help)$/.test(a) && (i < s || !rest.includes('--')));
		if (sub && !help && !['fmt', 'validate', 'plan', 'init', 'providers', 'version', 'help'].includes(sub)) {
			deny(`"terraform ${sub}" is run by the owner only. Sessions run fmt, validate, plan, init, providers and version.`);
		}
		if (sub === 'init' && rest.some((a) => /^--?(migrate-state|force-copy)\b/.test(a))) {
			deny('moving Terraform state is the owner\'s job (infra/CLAUDE.md).');
		}
	}
}

// What `gh api` may not write to: tags and refs, releases, rulesets, environments, deployments, branch protection, merges.
const OWNED = /^(refs?|tags?|(immutable-)?releases|rulesets|environments|(pending_)?deployments|deployment_protection_rule|protection|merges?|merge-upstream|rename)$/;

function checkGhApi(args, cmd, prev) {
	let method;
	let endpoint;
	let input = false;
	const fields = [];
	for (let i = 0; i < args.length; i++) {
		const a = args[i];
		const m = /^(?:--method=|-i*X=?)(.+)$/s.exec(a);
		const f = /^(?:--(?:raw-)?field=|-i*[fF]=?)(.+)$/s.exec(a);
		if (/^(--method|-i*X)$/.test(a)) method = args[++i];
		else if (m) method = m[1];
		else if (/^(--field|--raw-field|-i*[fF])$/.test(a)) fields.push(args[++i] ?? '');
		else if (f) fields.push(f[1]);
		else if (/^--input(=|$)/.test(a)) {
			input = true;
			if (a === '--input') i++;
		} else if (['-H', '--header', '-q', '--jq', '-t', '--template', '-p', '--preview', '--hostname', '--cache'].includes(a)) i++;
		else if (!a.startsWith('-')) endpoint ??= a;
	}
	const [route] = (endpoint ?? '').replace(/^https?:\/\/[^/]+/i, '').replace(/^\/+/, '').split(/[?#]/);
	if (/(^|\/)graphql\/*$/i.test(route)) {
		// A query may also come from a heredoc: query=@- or query="$(cat <<'EOF' … )".
		const heredoc = { '@-': cmd.input, '$()': prog(prev?.words[0] ?? '') === 'cat' && prev.words.length === 1 ? prev.input : '' };
		const queries = fields.filter((f) => f.startsWith('query=')).map((f) => (Object.hasOwn(heredoc, f.slice(6)) ? heredoc[f.slice(6)] : f.slice(6)).replaceAll(LITERAL_DOLLAR, ''));
		if (input || queries.some((q) => !isQuery(q))) {
			deny('GraphQL through gh api is for queries only, written out in the command (query=\'{ … }\') so that they can be read here.');
		}
		return;
	}
	if (method ? method.toUpperCase() === 'GET' : !fields.length && !input) return;
	const parts = route.replace(/\/+$/, '').split('/').map((p) => {
		try {
			return decodeURIComponent(p).toLowerCase();
		} catch {
			return p;
		}
	});
	// A path that is all variable can't be read here, so it counts as one of them.
	const isVar = (p) => p?.startsWith('$');
	const [a, b, c, d] = parts;
	const oneVarRepo = isVar(b) && !isVar(c); // `repos/$R/issues`, where $R is owner/repo
	const hidden = parts.length < 3 ? parts.every(isVar) : a === 'repos' && (parts.length === 3 ? isVar(b) && isVar(c) : !oneVarRepo && isVar(d));
	const tail = parts.some((p, i) => isVar(p) && (parts[i - 1] === 'git' || parts[i - 2] === 'branches'));
	if (hidden || tail || parts.some((p) => p === '..' || p === '.')) deny('write out the path of a gh api write, so that it can be read here.');
	// The names of files and labels are only names.
	const named = parts.findIndex((p, i) => i > 2 && (p === 'contents' || p === 'labels'));
	if (parts.slice(0, named < 0 ? undefined : named).some((p) => OWNED.test(p))) {
		deny('writing tags, refs, releases, rulesets, environments, deployments, branch protection or merges through gh api is the owner\'s job. Reading is fine.');
	}
}

/** True for a GraphQL document with only queries in it. */
function isQuery(q) {
	let top = q.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\])*"|#[^\n]*/g, ' ');
	for (let last = ''; last !== top; ) {
		last = top;
		top = top.replace(/\{[^{}]*\}|\([^()]*\)/g, (t) => (t[0] === '{' ? ' ;' : ' '));
	}
	return /^[\s,\uFEFF]*(;|query\b|fragment\b|subscription\b)/.test(top) && !/\bmutation\b|[${}]/.test(top);
}

// Programs that don't print the files they are given.
const SILENT = ['ls', 'dir', 'gci', 'get-childitem', 'get-item', 'gi', 'test', '[', '[[', 'test-path', 'stat', 'file', 'du', 'wc', 'touch', 'new-item', 'ni', 'rm', 'del',
	'ri', 'remove-item', 'chmod', 'mv', 'move-item', 'echo', 'printf', 'write-output', 'write-host', 'case', 'cd', 'mkdir', 'basename', 'dirname',
	'realpath', 'readlink', 'sha256sum', 'md5sum', 'get-filehash', 'join-path', 'split-path', 'export', 'declare', 'local', 'readonly', 'typeset', 'pwsh', 'powershell', 'cmd',
	'eval', 'iex', 'invoke-expression', ...Object.keys(WRAPPERS).filter((p) => !['.', 'xargs'].includes(p))];
const GIT_PRINTS = ['diff', 'show', 'cat-file', 'blame', 'annotate', 'grep', 'difftool', 'archive', 'stash', 'diff-files', 'diff-index', 'diff-tree', 'whatchanged', 'range-diff', 'format-patch'];
const OPENS_INPUT = ['xargs', 'while', 'foreach-object', 'foreach', '%', 'get-content', 'gc', 'select-string', 'sls', 'import-csv'];
const denyEnv = () => deny('reading .env files is not allowed. Ask the user for the specific non-secret value you need.');

function envName(b) {
	if (/\s/.test(b) || /^([$!]|(process|import\.meta|meta)\.env$)/i.test(b)) return false;
	if (isSecretEnvFile(b)) return true;
	if (!/^(\.|\*.*env)/i.test(b) || !/[*?[{]/.test(b)) return false;
	const glob = new RegExp(`^${b.replace(/[.+^$()|\\\]}]/g, '\\$&').replace(/\[[^\]]*\\\]|\?/g, '.').replace(/\[/g, '\\[').replace(/\{.*|\*/g, '.*')}$`, 'i');
	return ['.env', '.env.local', '.env.production'].some((n) => glob.test(n));
}
/** True for a word that names a real .env file, such as a/.env, HEAD:.env, if=.env or @.env. */
function namesEnv(word) {
	if (/^(--?exclude|:(!|\^|\(exclude\)))/i.test(word)) return false;
	return word.split(/[:=,@]/).some((part) => envName(path.win32.basename(part)));
}
/** True for code that opens a real .env file: a string literal that is an argument or an element. */
const codeNamesEnv = (code) => /open|read|load|path|slurp|file|cat/i.test(code) && [...code.matchAll(/[(,=[+/]\s*[frbu]{0,2}['"`]<?\s*(?:[^'"`\s]*[\\/])?([\w.-]*\.env[\w.-]*)['"`]/gi)].some((m) => envName(m[1]));

function checkEnvFile(first, args, cmd) {
	const excluded = (i) => /^--(exclude|ignore)$/.test(args[i - 1] ?? '') || (first === 'zip' && args[i - 1] === '-x') || (first === 'tree' && args[i - 1] === '-I');
	let names = args.filter((a, i) => !excluded(i) && (namesEnv(a) || (cmd.envSub && a.includes('$()'))));
	const script = SHELLS.includes(first) ? args.findIndex((a) => /^-\w*c\w*$/.test(a)) : -1;
	if (script >= 0) {
		names = args.slice(script + 2).filter(namesEnv);
	} else if (SILENT.includes(first) || /^[-$]/.test(first)) {
		names = [];
	} else if (first === 'git') {
		const s = firstWord(args, 0, ['-C', '-c', '--git-dir', '--work-tree']);
		const rest = args.slice(s + 1);
		const prints = GIT_PRINTS.includes(args[s]) || (['log', 'add', 'checkout', 'restore', 'reset'].includes(args[s]) && rest.some((a) => /^(-[a-z]*[pu]|-U\d*|--unified.*|--patch.*|-L.*)$/.test(a)));
		const pattern = args[s] === 'grep' ? rest.find((a) => !a.startsWith('-')) : undefined;
		names = prints ? names.filter((a) => a !== pattern && !/^-[SG]/.test(a) && rest.includes(a)) : [];
	} else if (first === 'gh') {
		const FILE = /^(-F|--body-file|--notes-file|--input)/;
		names = names.filter((a) => FILE.test(args[args.indexOf(a) - 1] ?? '') || FILE.test(a) || /=@/.test(a) || args[0] === 'gist');
	} else if (['jq', 'yq'].includes(first)) {
		const filter = args.find((a) => !a.startsWith('-'));
		names = names.filter((a) => a !== filter);
	} else if (['find', 'fd'].includes(first)) {
		names = []; // what -exec runs is checked by itself
	} else if ((['docker', 'podman'].includes(first) && args[0] === 'compose' && !args.includes('config')) || (first === 'node' && !args.some((a) => /^(-\w*[ep]\w*|--eval.*|--print.*)$/.test(a)))) {
		names = names.filter((a) => !/^--env-file/.test(a) && args[args.indexOf(a) - 1] !== '--env-file');
	}
	if (names.length) denyEnv();
	if (/^(node|deno|bun|npx|tsx|python[\d.]*|py|perl|ruby|php)$/.test(first) && codeNamesEnv([...args, cmd.input, fed(cmd)].map((t) => ` ${t}`).join('\n'))) denyEnv();
}

scan(command, input.cwd || projectRoot(input));
try {
	const ps = input.tool_name === 'PowerShell';
	if (ps && /::\s*(Read|Open)|StreamReader/i.test(command) && codeNamesEnv(command)) denyEnv();
	walk(parseCommands(command, ps), session, ps, 0);
} catch {
	question ??= 'guard-bash could not read this command. Approve it only if you know what it does.';
}
if (question) decide('ask', question);
process.exit(0);
