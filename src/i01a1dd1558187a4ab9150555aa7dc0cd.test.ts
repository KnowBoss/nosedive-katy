import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import * as nosediveCore from "nosedive-core";
import type { Cape, Ctx } from "nosedive-core";
import { katyRun, katySearch, serveMcp, TOOLS, type ListedAction } from "./ifa21dbf1b6885f5aa647d78de6e60b0e.ts";
import {
	capOutput,
	checkInSync,
	checkWritable,
	commandText,
	commitAuthorEnvironment,
	inputsRead,
	matchListed,
	MAX_OUTPUT_CHARS,
	parseCommandLine,
	refuseGlobalOptions,
	refuseInputs,
	RunFailed,
	runEnvironment,
	RunRefused,
} from "./i01a1dd1558187a4ab9150555aa7dc0cd.ts";

/** The running core is itself a cape: its docs are what a listing is made from, and its cli.js is the nosedive a run starts. */
const coreCape = nosediveCore as unknown as Cape;
const CORE_CLI = join(dirname(fileURLToPath(coreCape.url!)), "cli.js");
const PROGRAM = [process.execPath, CORE_CLI];

const CORE = "01a1336b-c0b8-7cde-b7c6-285196062297";
const HERO = "01a1dd1a-f640-765c-b1e4-9998028fdad2";
const NOTES_ROOT = "01a1dd1a-f641-7d5d-b0cb-ff417c03ced7";
const NOTES_REPO = "01a1dd1a-f642-78d1-b80e-2c3cc5c78adc";
const ARCHIVE_ROOT = "01a1dd1a-f643-7d2a-9b95-0cd5e9445d6d";
const ARCHIVE_REPO = "01a1dd1a-f644-70fd-a2c4-7542559d8f38";
const PERSON_KIND = "01a1dd1a-f645-7624-933f-5c05bd6fe5e7";
const PERSON = "01a1dd1a-f646-7705-93d0-5f8f4a51fca1";
const WIFI = "01a1dd1a-f647-71c2-9611-9925360c6a7a";
const PRINTER = "01a1dd1a-f648-7784-851c-994d97e6428d";
const ARCHIVE_DOC = "01a1dd1a-f649-7101-9a03-ebf6bcf7e071";
const NOPE = "01a1dd1a-f64a-7d45-b890-6fe4f408e56b";
const DEVICE_KIND = "01a1dd1a-f64b-7bed-b975-dfba6f930e0f";

function git(args: string[], cwd: string): string {
	const result = spawnSync("git", args, { cwd, encoding: "utf8" });
	if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${(result.stderr || result.stdout).trim()}`);
	return result.stdout.trim();
}

const IDENTITY = ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test"];

function writeTree(dir: string, files: Record<string, string>): void {
	for (const [file, text] of Object.entries(files)) {
		const path = join(dir, file);
		mkdirSync(dirname(path), { recursive: true });
		writeFileSync(path, text);
	}
}

function commitAll(dir: string, files: Record<string, string>, message = "fixture"): void {
	writeTree(dir, files);
	git(["add", "-A"], dir);
	git([...IDENTITY, "commit", "-q", "-m", message], dir);
}

function gitRepo(dir: string, files: Record<string, string>): string {
	mkdirSync(dir, { recursive: true });
	git(["init", "-q", "-b", "main"], dir);
	commitAll(dir, files);
	return dir;
}

function bareOrigin(root: string, name: string, files: Record<string, string>): { work: string; origin: string } {
	const work = gitRepo(join(root, `${name}-work`), files);
	const origin = join(root, `${name}.git`);
	git(["clone", "-q", "--bare", work, origin], root);
	git(["remote", "add", "origin", origin], work);
	return { work, origin };
}

const rootDoc = (id: string, kind: string, name: string) => `---\nkind: ${kind}\nid: ${id}\nname: ${name}\nscopes:\n  - ${CORE}:\n      canonical: true\n---\n\n# ${name}\n`;
const doc = (id: string, kind: string, name: string, gist: string, body: string) => `---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(gist)}\n---\n\n# ${name}\n\n${body}\n`;
const kindDoc = (id: string, name: string) => `---\nkind: kind\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`A ${name}`)}\nmeta:\n  schema:\n    type: object\n---\n\n# ${name}\n\n## Drop when\n\nNever.\n`;
const repoDoc = (id: string, name: string, origin: string) => `---\nkind: repo\nid: ${id}\nname: ${name}\ngist: ${JSON.stringify(`${name} test repo`)}\nmeta:\n  trunk: main\n  remotes:\n    origin: ${JSON.stringify(origin)}\n---\n\n# ${name}\n`;
const seeded = (root: string, files: Record<string, string>) => ({
	".nosedive/config.yaml": `id: ${root}\nworkspace: ./workspace\nroots:\n  - kb/${root}.md\n`,
	".nosedive/kinds/.keep": "",
	".nosedive/repos/.keep": "",
	...files,
});

type World = { ctx: Ctx; temp: string; hero: string; notes: { work: string; origin: string }; archive: { work: string; origin: string }; dock: string; archiveDock: string };

/** A hero over a hero repo `notes` (a person doc and a wifi-router doc) and a base repo `archive`, each over a local bare origin under a temporary directory; nothing else is touched. */
function world(t: TestContext): World {
	const temp = mkdtempSync(join(tmpdir(), "katy-run-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const saved = { ...process.env };
	process.env.NOSEDIVE_USER_DIR = join(temp, "user");
	// What a run commits as is the environment's git identity: here, this one.
	Object.assign(process.env, { GIT_AUTHOR_NAME: "Katy Test", GIT_AUTHOR_EMAIL: "katy@example.test", GIT_COMMITTER_NAME: "Katy Test", GIT_COMMITTER_EMAIL: "katy@example.test" });
	t.after(() => {
		for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
		Object.assign(process.env, saved);
	});
	const notes = bareOrigin(temp, "notes", seeded(NOTES_ROOT, {
		[`.nosedive/kinds/${PERSON_KIND}.md`]: kindDoc(PERSON_KIND, "person"),
		[`.nosedive/kinds/${DEVICE_KIND}.md`]: kindDoc(DEVICE_KIND, "device"),
		[`kb/${NOTES_ROOT}.md`]: rootDoc(NOTES_ROOT, "hero", "notes-home"),
		[`kb/${PERSON}.md`]: doc(PERSON, "person", "dan", "Dan, who keeps the books", "Phone 555-0100."),
		[`kb/${WIFI}.md`]: doc(WIFI, "device", "wifi-router", "The wifi router sits in the basement", "It is on the basement shelf."),
		[`kb/${PRINTER}.md`]: doc(PRINTER, "device", "printer", "The printer is in the office", "Black and white."),
	}));
	const archive = bareOrigin(temp, "archive", seeded(ARCHIVE_ROOT, {
		[`kb/${ARCHIVE_ROOT}.md`]: rootDoc(ARCHIVE_ROOT, "base", "archive-base"),
		[`kb/${ARCHIVE_DOC}.md`]: doc(ARCHIVE_DOC, "memo", "old-minutes", "Minutes of an old meeting", "Nothing was decided."),
	}));
	const hero = gitRepo(join(temp, "hero"), {
		".nosedive/config.yaml": `id: ${HERO}\nworkspace: ./workspace\nroots:\n  - self/${HERO}.md\n`,
		".nosedive/kinds/.keep": "",
		[`.nosedive/repos/${NOTES_REPO}.md`]: repoDoc(NOTES_REPO, "notes", notes.origin),
		[`.nosedive/repos/${ARCHIVE_REPO}.md`]: repoDoc(ARCHIVE_REPO, "archive", archive.origin),
		[`self/${HERO}.md`]: rootDoc(HERO, "hero", "test-hero"),
	});
	const docks = join(temp, "user", "docks", "test-hero");
	const ctx: Ctx = { cwd: hero, out: () => undefined, err: () => undefined, stdin: async () => "", capes: [coreCape] };
	return { ctx, temp, hero, notes, archive, dock: join(docks, "notes"), archiveDock: join(docks, "archive") };
}

/** Runs a command in `notes`, or in the repo named, or in the hero when `repo` is null. */
const run = (w: World, command: string, repo: string | null = "notes", deps = {}) => katyRun(w.ctx, { repo: repo ?? undefined, command }, { program: PROGRAM, ...deps });

/** Asserts the run is refused with a message that matches, as a RunRefused or the tool's own input error. */
async function refused(promise: Promise<unknown>, pattern: RegExp): Promise<void> {
	await assert.rejects(promise, (error: Error) => {
		assert.ok(!(error instanceof RunFailed), `a refusal, not a failed run: ${error.message}`);
		assert.match(error.message, pattern);
		return true;
	});
}

const head = (dir: string) => git(["rev-parse", "HEAD"], dir);

/** What a refusal must leave as it found it: the dock's HEAD and its origin's. */
function snapshot(w: World) {
	return { dock: head(w.dock), origin: git(["rev-parse", "main"], w.notes.origin), archive: head(w.archiveDock), archiveOrigin: git(["rev-parse", "main"], w.archive.origin) };
}

const Q = PERSON;
const LISTED_CRUD: ListedAction[] = (() => {
	const [quid, crud] = Object.entries(coreCape.docs).find(([, entry]) => entry.kind === "action" && entry.name === "crud")!;
	return [{ name: "crud", gist: crud.gist, kind: "crud", cape: "nosedive-core", quid, usages: crud.usages.map((usage) => ({ text: usage.text })) }];
})();

test("a command line is split as typed, with quotes, and shell syntax outside quotes is refused", () => {
	assert.deepEqual(parseCommandLine("crud 01a1 --gist plain"), ["crud", "01a1", "--gist", "plain"]);
	assert.deepEqual(parseCommandLine("  crud   a\tb  "), ["crud", "a", "b"], "any run of spaces or tabs separates words");
	assert.deepEqual(parseCommandLine('crud x --gist "the router moved to the attic"'), ["crud", "x", "--gist", "the router moved to the attic"]);
	assert.deepEqual(parseCommandLine("crud x --gist 'it is a \"quoted\" $HOME'"), ["crud", "x", "--gist", 'it is a "quoted" $HOME'], "single quotes keep everything");
	assert.deepEqual(parseCommandLine('crud x --gist "dan\'s \\"phone\\" \\\\ $HOME `x`"'), ["crud", "x", "--gist", 'dan\'s "phone" \\ $HOME `x`'], "in double quotes only \\\" and \\\\ are escapes, and nothing expands");
	assert.deepEqual(parseCommandLine('crud x --gist a"b c"\'d e\'f'), ["crud", "x", "--gist", "ab cd ef"], "quoted parts join the word they touch");
	assert.deepEqual(parseCommandLine('crud x --gist ""'), ["crud", "x", "--gist", ""], "an empty quoted word is a word");
	assert.deepEqual(parseCommandLine("crud x --name=a-name --meta:feat 01a1"), ["crud", "x", "--name=a-name", "--meta:feat", "01a1"]);

	for (const [line, pattern] of [
		["crud x && jump y", /& outside quotes is shell syntax/],
		["crud x || jump y", /\| outside quotes/],
		["crud x ; jump y", /; outside quotes/],
		["crud x | cat", /\| outside quotes/],
		["crud x > out.txt", /> outside quotes/],
		["crud x < in.txt", /< outside quotes/],
		["crud $(whoami)", /\$ outside quotes/],
		["crud `whoami`", /` outside quotes/],
		["crud *.md", /\* outside quotes/],
		["crud ~/x", /~ outside quotes/],
		["crud x\\y", /\\ outside quotes/],
		["crud {a,b}", /\{ outside quotes/],
		["crud x\njump y", /one line/],
		["crud x\u0000", /control character/],
		['crud "unterminated', /unterminated " quote/],
		["crud dan's phone", /unterminated ' quote/],
		["", /empty/],
		["   ", /empty/],
	] as [string, RegExp][]) {
		assert.throws(() => parseCommandLine(line), (error: Error) => error instanceof RunRefused && pattern.test(error.message), line);
	}
	assert.throws(() => parseCommandLine('crud "a && b" && c'), /& outside quotes/, "quotes protect only what they hold");
	assert.deepEqual(parseCommandLine('crud "a && b | c; d"'), ["crud", "a && b | c; d"], "inside quotes it is text");
});

test("the command shown is the command parsed back: quoting round-trips", () => {
	for (const args of [["crud", Q, "--gist", "the router moved to the attic"], ["crud", "x", "--gist", 'a "b" \\ c'], ["crud", "x", "--gist", ""], ["crud", "x", "--gist", "it's $HOME && `x`"], ["crud", "core:memo", "a", "--name=n.1"]]) {
		assert.deepEqual(parseCommandLine(commandText(args)), args);
	}
	assert.equal(commandText(["crud", Q, "--gist", "two words"]), `crud ${Q} --gist "two words"`);
});

test("a command matches a usage listed for its first word, with core's matcher, or is refused with the usages", () => {
	const listed: ListedAction[] = [
		...LISTED_CRUD,
		{ name: "cape-tests-pass", gist: "g", kind: "gate", cape: "nosedive-core", quid: "q1", usages: [{ text: "pass --test <cape>" }], kinds: ["x"] },
		{ name: "hammer", gist: "Drives a nail", kind: "cape", cape: "toolbox", quid: "q2", usages: [{ text: "hammer <nail>" }, { text: "hammer <screw>" }, { text: "hammer --all" }] },
	];
	assert.equal(matchListed(["crud", Q, "--gist", "x"], listed, "notes").usage, "crud <quid> --gist <gist>");
	assert.equal(matchListed(["crud", Q, "--gist", "x"], listed, "notes").action.name, "crud");
	assert.equal(matchListed(["pass", "--test", "a-cape"], listed, "notes").action.name, "cape-tests-pass", "a gate's usage starts with pass, not with its action's name");
	assert.equal(matchListed(["hammer", "--all"], listed, "notes").usage, "hammer --all");

	assert.throws(() => matchListed(["jump", "x"], listed, "notes"), (error: Error) => error instanceof RunRefused && /^jump is not an action listed for repo notes; call katy_actions and run only what it lists \(first words: crud, pass, hammer\)$/.test(error.message));
	assert.throws(() => matchListed(["nosedive", "crud", Q], listed, "notes"), /give the command without the leading nosedive\. nosedive is not an action listed/);
	assert.throws(() => matchListed(["crud", Q, "--gist"], listed, "notes"), (error: Error) => error instanceof RunRefused && /matches no usage listed for crud in repo notes; copy one usage exactly and fill every placeholder:\n {2}crud\n {2}crud <quid>\n/.test(error.message));
	assert.throws(() => matchListed(["crud", Q, "--gist", "a", "--bogus", "b"], listed, "notes"), /matches no usage/);
	assert.throws(() => matchListed(["hammer", "stone"], listed, "notes"), /matches more than one usage listed for hammer/, "core's ambiguity is refused too");
});

test("a global option is refused wherever it stands", () => {
	for (const args of [["crud", "--at", "x", Q], ["crud", Q, "--gist", "a", "--at=./other"], ["--at", "x", "crud"]]) {
		assert.throws(() => refuseGlobalOptions(args), (error: Error) => error instanceof RunRefused && /^--at(=\S+)? is not allowed: katy runs the command in the repo named by repo/.test(error.message));
	}
	refuseGlobalOptions(["crud", Q, "--gist", "attic"]);
	refuseGlobalOptions(["crud", Q, "--gist", "the --at sign"]);
});

/** Each crud usage, with a command that fills it as fully as the usage allows, and whether katy may run that command. */
const CRUD_COMMANDS: [string, boolean][] = [
	["crud", true],
	[`crud ${Q}`, true],
	[`crud --read ${Q}`, true],
	['crud core:memo "a gist" --name a-name --meta:feat 01a1 --meta:a.b 2', true],
	["crud core:memo a-gist --meta notes.yaml", false],
	["crud core:memo a-gist --section:Brief -", false],
	["crud core:memo a-gist --section:Brief brief.md", false],
	[`crud ${Q} --meta:a.b 2 --meta:c d`, true],
	[`crud ${Q} --meta:a.b 2 --section:Brief brief.md`, false],
	[`crud ${Q} --meta meta.yaml`, false],
	[`crud ${Q} --meta -`, false],
	[`crud ${Q} --scopes scopes.yaml`, false],
	[`crud ${Q} --links links.yaml`, false],
	[`crud ${Q} --parent ${WIFI}`, true],
	[`crud ${Q} --title "A title"`, true],
	[`crud ${Q} --body body.md`, false],
	[`crud ${Q} --section Heading text.md`, false],
	[`crud ${Q} --section:Dropped.x text.md`, false],
	[`crud ${Q} --replace old.txt new.txt`, false],
	[`crud ${Q} --replace old text`, false],
	[`crud ${Q} --gist "Dan, who keeps the books"`, true],
	[`crud ${Q} --name dan`, true],
	[`crud ${Q} --kind core:memo`, true],
	["crud --batch edits.yaml", false],
	[`crud --drop ${Q}`, true],
	[`crud --drop ${Q} --hard`, true],
	[`crud --drop ${Q} --sure`, true],
	[`crud --drop ${Q} --sure --hard`, true],
	["crud --drop-list list.txt", false],
	["crud --drop-list list.txt --hard", false],
	["crud --drop-list list.txt --sure", false],
	["crud --drop-list - --sure --hard", false],
];

test("katy runs the crud usages whose every value is on the command line, and none that reads a file or stdin", () => {
	const matched = new Set<string>();
	const refusedUsages = new Set<string>();
	for (const [command, runnable] of CRUD_COMMANDS) {
		const args = parseCommandLine(command);
		const { usage } = matchListed(args, LISTED_CRUD, "notes");
		matched.add(usage);
		const attempt = () => refuseInputs(usage, args, tmpdir());
		if (runnable) assert.doesNotThrow(attempt, command);
		else {
			assert.throws(attempt, (error: Error) => error instanceof RunRefused && /would read .* from a file or stdin, and katy runs no command that does/.test(error.message), command);
			refusedUsages.add(usage);
		}
	}
	assert.deepEqual([...matched].sort(), LISTED_CRUD[0]!.usages.map((usage) => usage.text).sort(), "every crud usage is matched by one command here");
	assert.deepEqual([...refusedUsages].sort(), [
		"crud --batch <source>",
		"crud --drop-list <source> --sure [--hard]",
		"crud --drop-list <source> [--hard]",
		"crud <kind> <gist>... [--name <name>] [--meta <source>] [--meta:<path> <value>]... [--section:<path> <source>]...",
		"crud <quid> --body <source>",
		"crud <quid> --links <source>",
		"crud <quid> --meta <source>",
		"crud <quid> --meta:<path> <value>... [--section:<path> <source>]...",
		"crud <quid> --replace <old> <new>",
		"crud <quid> --scopes <source>",
		"crud <quid> --section <heading> <source>",
		"crud <quid> --section:<path> <source>...",
	].sort(), "the usages some command of which is refused; the two that mint and set meta are refused only when --meta <source> or --section is used");
});

test("the rule reads placeholders from the usage text, and a flag's key is a name, not a file", () => {
	assert.deepEqual(inputsRead("crud <quid> --meta <source>", ["crud", Q, "--meta", "f"]), ["--meta <source>"]);
	assert.deepEqual(inputsRead("crud <kind> <gist>... [--meta <source>] [--meta:<path> <value>]...", ["crud", "k", "g", "--meta:a", "b"]), [], "an optional --meta <source> the command does not use reads nothing");
	assert.deepEqual(inputsRead("crud --meta:<path> <value>... [--section:<path> <source>]...", ["crud", "--meta:a", "1", "--section:B", "f"]), ["--section:<path> <source>"], "a family flag is read by its prefix");
	assert.deepEqual(inputsRead("crud --section <heading> <source>", ["crud", "--section", "H", "f"]), ["<source>"], "a lone <source> is read whatever flag it follows");
	assert.deepEqual(inputsRead("import <file>", ["import", "a"]), ["<file>"]);
	assert.deepEqual(inputsRead("export --out <target-file>", ["export", "--out", "a"]), ["--out <target-file>"]);
	assert.deepEqual(inputsRead("export --output-dir=<dir>", ["export", "--output-dir=a"]), ["--output-dir <dir>"]);
	assert.deepEqual(inputsRead("rename <old> <new>", ["rename", "a", "b"]), [], "a cape's <old> and <new> are names");
	assert.deepEqual(inputsRead("crud <quid> --title <title>", ["crud", Q, "--title", "-"]), ["- (stdin)"], "a bare - is stdin wherever it stands");
	assert.deepEqual(inputsRead("crud <quid> --gist <gist>", ["crud", Q, "--gist", "a - b"]), [], "text with a dash in it is text");
});

test("an argument that names an existing file outside the kb is refused, whatever its placeholder is called", (t) => {
	const temp = mkdtempSync(join(tmpdir(), "katy-outside-"));
	t.after(() => rmSync(temp, { recursive: true, force: true }));
	const repo = join(temp, "repo");
	mkdirSync(join(repo, "kb"), { recursive: true });
	writeFileSync(join(repo, "kb", "inside.md"), "inside\n");
	writeFileSync(join(repo, "README.md"), "outside the kb\n");
	writeFileSync(join(temp, "outside.txt"), "outside\n");
	refuseInputs("tidy <thing>", ["tidy", "kb/inside.md"], repo);
	refuseInputs("tidy <thing>", ["tidy", "no-such-file.txt"], repo);
	refuseInputs("tidy <thing>", ["tidy", "../missing.txt"], repo);
	for (const argument of ["README.md", "../outside.txt", join(temp, "outside.txt"), ".."]) {
		assert.throws(() => refuseInputs("tidy <thing>", ["tidy", argument], repo), (error: Error) => error instanceof RunRefused && /names an existing file or directory outside .*kb/.test(error.message), argument);
	}
});

test("output is cut at the cap, which is a constant, and the cut is reported", () => {
	assert.equal(MAX_OUTPUT_CHARS, 4000);
	assert.deepEqual(capOutput("a".repeat(MAX_OUTPUT_CHARS)), { text: "a".repeat(MAX_OUTPUT_CHARS), cut: false });
	assert.deepEqual(capOutput("a".repeat(MAX_OUTPUT_CHARS + 1)), { text: "a".repeat(MAX_OUTPUT_CHARS), cut: true });
});

test("the environment of a run aims nothing elsewhere, and the author has one named place", () => {
	const env = runEnvironment({ PATH: "/bin", NOSEDIVE_HERO: "/elsewhere", nosedive_at: "/x", NOSEDIVE_USER_DIR: "/user", GIT_AUTHOR_NAME: "Someone" });
	assert.deepEqual(env, { PATH: "/bin", NOSEDIVE_USER_DIR: "/user", GIT_AUTHOR_NAME: "Someone", GIT_TERMINAL_PROMPT: "0" });
	assert.deepEqual(commitAuthorEnvironment(), {}, "until a login supplies the author, commits are made as the environment's git identity");
});

test("a crud edit of a gist is committed in the dock and pushed, search finds it, and a later run fast-forwards first", async (t) => {
	const w = world(t);
	const text = await run(w, `crud ${WIFI} --gist "the wifi router moved to the attic"`);
	const lines = text.split("\n");
	assert.equal(lines[0], `ran in repo notes: nosedive crud ${WIFI} --gist "the wifi router moved to the attic"`, "the exact command that ran");
	assert.equal(lines[1], "exit code 0");
	assert.equal(lines[2], "output:");
	const made = text.match(/\ncommits made 1\n- ([0-9a-f]+) crud: gist\npushed 1 commit to origin\/main\nindex refreshed$/);
	assert.ok(made, text);
	assert.equal(git(["rev-parse", "--short", "HEAD"], w.dock), made[1], "the commit listed is the dock's");
	assert.equal(head(w.dock), git(["rev-parse", "main"], w.notes.origin), "origin has what the dock has");
	assert.match(git(["show", `main:kb/${WIFI}.md`], w.notes.origin), /gist: "?the wifi router moved to the attic/);
	assert.equal(git(["log", "-1", "--format=%an <%ae>"], w.dock), "Katy Test <katy@example.test>", "committed as the environment's git identity");
	assert.equal(git(["symbolic-ref", "--short", "HEAD"], w.dock), `${HERO}/dock`);
	const found = await katySearch(w.ctx, { query: "attic" });
	assert.equal(found.results[0]?.quid, WIFI, "the index was refreshed, so search finds the new gist");
	assert.equal((await katySearch(w.ctx, { query: "basement" })).results.filter((result) => result.quid === WIFI).length, 1, "the body still says basement");

	git(["pull", "-q", "--ff-only", "origin", "main"], w.notes.work);
	commitAll(w.notes.work, { [`kb/${PRINTER}.md`]: doc(PRINTER, "device", "printer", "The printer is in the library", "Black and white.") }, "someone else edits the printer");
	git(["push", "-q", "origin", "main"], w.notes.work);
	const second = await run(w, `crud ${PERSON} --gist "Dan, who keeps the books and the keys"`);
	assert.match(second, /exit code 0[\s\S]*pushed 1 commit to origin\/main/);
	const subjects = git(["log", "--format=%s", "-4"], w.dock).split("\n");
	assert.deepEqual(subjects.slice(0, 3), ["crud: gist", "someone else edits the printer", "crud: gist"], "the commit added to origin first was fast-forwarded in before the write");
	assert.equal(head(w.dock), git(["rev-parse", "main"], w.notes.origin));
	assert.match(git(["show", `main:kb/${PRINTER}.md`], w.notes.origin), /in the library/, "and origin kept it");
	assert.equal(git(["status", "--porcelain"], w.dock), "");

	const none = await run(w, `crud ${WIFI}`);
	assert.match(none, /exit code 0\noutput:\n---\nkind: device[\s\S]*commits made 0\npushed nothing: the run made no commit\nindex refreshed$/, "a run that made no commit pushes nothing");
	assert.equal(head(w.dock), git(["rev-parse", "main"], w.notes.origin));
});

test("katy refuses, naming why, the hero's own checkout, a read-only dock, an unlisted action, a shell, a file and an aimed command, and changes nothing", async (t) => {
	const w = world(t);
	// Reaching the repos docks them once, so the docks exist.
	await run(w, `crud ${WIFI}`);
	const before = snapshot(w);
	const heroBefore = { head: head(w.hero), status: git(["status", "--porcelain"], w.hero) };

	await refused(run(w, `crud ${PERSON} --gist "x"`, null), /^repo test-hero is the hero katy runs in, a live checkout where a person works, and katy never writes there: .*nothing was run$/);
	await refused(run(w, `crud ${PERSON} --gist "x"`, "test-hero"), /never writes there/);
	assert.deepEqual({ head: head(w.hero), status: git(["status", "--porcelain"], w.hero) }, heroBefore, "the hero's checkout is as it was");

	// Dropped: core (#23, "Dock a base writable") now docks a base on its dock branch, so a base is no longer read-only and the refusal this asserted cannot be made.

	await refused(run(w, `jump ${NOPE}`), /^jump is not an action listed for repo notes; call katy_actions and run only what it lists \(first words: crud/);
	await refused(run(w, "next"), /^next is not an action listed for repo notes/);
	await refused(run(w, `crud --at ./elsewhere ${PERSON} --gist x`), /^--at is not allowed/);
	await refused(run(w, `crud ${PERSON} --body notes.md`), /would read <source>|would read --body <source> from a file or stdin/);
	await refused(run(w, `crud ${PERSON} --gist x && jump ${NOPE}`), /^& outside quotes is shell syntax, and katy runs no shell/);
	await refused(run(w, `crud ${PERSON} --gist x`, "nowhere"), /^repo nowhere is unknown; repos: test-hero, archive, notes$/);
	await refused(run(w, `nosedive crud ${PERSON}`), /^give the command without the leading nosedive\./);
	await refused(run(w, `crud ${PERSON} --gist`), /^the command matches no usage listed for crud in repo notes/);

	assert.deepEqual(snapshot(w), before, "no dock or origin moved");
	assert.equal(git(["status", "--porcelain"], w.dock), "");
});

test("katy fetches before it writes, and refuses a dock that is dirty, ahead, diverged, off its branch or cannot fetch", async (t) => {
	const w = world(t);
	await run(w, `crud ${WIFI}`);
	const target = { name: "notes", directory: w.dock, heroId: HERO, hero: false };
	const before = snapshot(w);
	const edit = `crud ${PERSON} --gist "Dan, away"`;

	writeFileSync(join(w.dock, "stray.md"), "stray\n");
	await refused(run(w, edit), /^repo notes has uncommitted or untracked files \(stray\.md\), so katy runs nothing there until they are committed or removed$/);
	rmSync(join(w.dock, "stray.md"));

	git([...IDENTITY, "commit", "--allow-empty", "-q", "-m", "local work"], w.dock);
	const local = head(w.dock);
	await refused(run(w, edit), /^repo notes is 1 commit ahead of origin\/main, not pushed \([0-9a-f]+ local work\), so katy writes nothing on top of them; push or remove them first$/);
	assert.equal(head(w.dock), local, "the commit is still there, and nothing was added");
	assert.equal(git(["rev-parse", "main"], w.notes.origin), before.origin, "nothing was pushed");

	commitAll(w.notes.work, { "later.md": "later\n" }, "origin moves on");
	git(["push", "-q", "origin", "main"], w.notes.work);
	await refused(run(w, edit), /^could not bring repo notes up to date \(fetch and fast-forward\), so nothing was run: .*cannot be fast-forwarded/);
	assert.equal(head(w.dock), local);
	assert.throws(() => checkInSync(target), (error: Error) => error instanceof RunRefused && /^repo notes has diverged from origin\/main \(1 commits here that origin lacks, 1 there that it lacks\); katy changes nothing until someone resolves it$/.test(error.message));
	git(["reset", "-q", "--hard", before.dock], w.dock);
	assert.throws(() => checkInSync(target), (error: Error) => error instanceof RunRefused && error.message === "repo notes is 1 commit behind origin/main and could not be fast-forwarded, so katy changes nothing");

	git(["checkout", "-q", "-b", "other"], w.dock);
	await refused(run(w, edit), /^repo notes is not reached \(.* is on other, not on \S+\/dock as a writable dock is: move it first\); repos: test-hero, archive$/);
	assert.throws(() => checkWritable(target), (error: Error) => error instanceof RunRefused && error.message === `repo notes is on branch other, not its dock branch ${HERO}/dock, so katy does not write in it; nothing was run`);
	git(["checkout", "-q", `${HERO}/dock`], w.dock);

	const gone = `${w.notes.origin}.gone`;
	renameSync(w.notes.origin, gone);
	await refused(run(w, edit), /^could not bring repo notes up to date \(fetch and fast-forward\), so nothing was run: .*cannot fetch notes/);
	renameSync(gone, w.notes.origin);

	const ok = await run(w, edit);
	assert.match(ok, /pushed 1 commit to origin\/main/, "once the dock is level again a run goes through");
	assert.equal(head(w.dock), git(["rev-parse", "main"], w.notes.origin));
});

/** Stands in for nosedive where a test needs a run to end as no real command would. */
function fakeProgram(w: World): string[] {
	const script = join(w.temp, "fake.mjs");
	writeFileSync(
		script,
		[
			'import { execFileSync } from "node:child_process";',
			'import { writeFileSync } from "node:fs";',
			'const git = (...args) => execFileSync("git", ["-c", "user.name=Fake", "-c", "user.email=fake@example.test", ...args], { stdio: "ignore" });',
			"const mode = process.env.FAKE_MODE;",
			'if (mode === "fail") { writeFileSync("made.md", "made\\n"); git("add", "made.md"); git("commit", "-q", "-m", "fake: made"); writeFileSync("stray.txt", "stray\\n"); console.log("half done"); process.exit(1); }',
			'if (mode === "flood") process.stdout.write("x".repeat(Number(process.env.FAKE_SIZE)));',
			'if (mode === "hang") { writeFileSync(process.env.FAKE_PID, String(process.pid)); setInterval(() => {}, 1000); }',
			'if (mode === "race") {',
			'  writeFileSync("made.md", "made\\n"); git("add", "made.md"); git("commit", "-q", "-m", "fake: ours");',
			'  git("clone", "-q", process.env.FAKE_ORIGIN, process.env.FAKE_TMP);',
			'  git("-C", process.env.FAKE_TMP, "commit", "--allow-empty", "-q", "-m", "someone else got there first");',
			'  git("-C", process.env.FAKE_TMP, "push", "-q", "origin", "main");',
			"}",
		].join("\n"),
	);
	return [process.execPath, script];
}

test("a command that fails reports its output and the state it left, and nothing is reset, pushed or cleaned", async (t) => {
	const w = world(t);
	await run(w, `crud ${WIFI}`);
	const origin = git(["rev-parse", "main"], w.notes.origin);

	const real = await run(w, `crud ${NOPE} --gist "x"`).then(() => assert.fail("the run should have failed"), (error: Error) => error);
	assert.ok(real instanceof RunFailed);
	assert.match(real.message, new RegExp(`^ran in repo notes: nosedive crud ${NOPE} --gist x\nexit code 1\noutput:\n.*nosedive: [\\s\\S]*commits made 0\npushed nothing: the run failed\nkaty reset, cleaned and reverted nothing\nindex refreshed$`));

	const program = fakeProgram(w);
	const half = await run(w, `crud ${WIFI} --gist "x"`, "notes", { program, env: { ...process.env, FAKE_MODE: "fail" } }).then(() => assert.fail("should fail"), (error: Error) => error);
	assert.ok(half instanceof RunFailed);
	assert.match(half.message, /exit code 1\noutput:\nhalf done\ncommits made 1\n- [0-9a-f]+ fake: made\npushed nothing: the run failed; 1 commit made by the run left in the dock, not pushed\nuncommitted changes left in the working tree: stray\.txt\nkaty reset, cleaned and reverted nothing/);
	assert.equal(git(["rev-parse", "main"], w.notes.origin), origin, "a failed run pushes nothing");
	assert.equal(git(["log", "-1", "--format=%s"], w.dock), "fake: made", "its commit is still in the dock");
	assert.ok(existsSync(join(w.dock, "stray.txt")), "its stray file is still there");
});

test("output is capped, a run that outlives the timeout is stopped, and a rejected push is reported with what is left unpushed", async (t) => {
	const w = world(t);
	await run(w, `crud ${WIFI}`);
	const program = fakeProgram(w);
	const env = (extra: Record<string, string>) => ({ ...process.env, ...extra });

	const flooded = await run(w, `crud ${WIFI}`, "notes", { program, env: env({ FAKE_MODE: "flood", FAKE_SIZE: String(MAX_OUTPUT_CHARS + 5000) }) });
	assert.ok(flooded.includes(`output:\n${"x".repeat(MAX_OUTPUT_CHARS)}\n[output cut at ${MAX_OUTPUT_CHARS} characters]\ncommits made 0`), "the output is cut at the cap and says so");

	const pidFile = join(w.temp, "hang.pid");
	const started = Date.now();
	const hung = await run(w, `crud ${WIFI}`, "notes", { program, timeoutMs: 1500, env: env({ FAKE_MODE: "hang", FAKE_PID: pidFile }) }).then(() => assert.fail("should time out"), (error: Error) => error);
	assert.ok(hung instanceof RunFailed);
	assert.match(hung.message, /exit code (?:\d+|none) \(it ran past the timeout and was stopped\)/);
	assert.ok(Date.now() - started < 15000);
	const pid = Number(readFileSync(pidFile, "utf8"));
	let alive = true;
	for (let tries = 0; tries < 30 && alive; tries += 1) {
		try {
			process.kill(pid, 0);
			await sleep(100);
		} catch {
			alive = false;
		}
	}
	assert.equal(alive, false, "the run's process is gone");

	const tip = git(["rev-parse", "main"], w.notes.origin);
	const raced = await run(w, `crud ${WIFI}`, "notes", { program, env: env({ FAKE_MODE: "race", FAKE_ORIGIN: w.notes.origin, FAKE_TMP: join(w.temp, "racer") }) }).then(() => assert.fail("should be rejected"), (error: Error) => error);
	assert.ok(raced instanceof RunFailed);
	assert.match(raced.message, /exit code 0\n.*\ncommits made 1\n- [0-9a-f]+ fake: ours\nthe push to origin\/main was rejected \(.*rejected.*\); 1 commit left in the dock, not pushed; katy did not retry or force\nindex refreshed$/s);
	assert.equal(git(["log", "-1", "--format=%s", "main"], w.notes.origin), "someone else got there first", "origin has the other commit, not ours, and was not forced");
	assert.notEqual(git(["rev-parse", "main"], w.notes.origin), tip);
	assert.equal(git(["log", "-1", "--format=%s"], w.dock), "fake: ours");
});

type Reply = { id: unknown; result?: { content: { text: string }[]; isError: boolean; tools?: { name: string; description: string; inputSchema: any }[] }; error?: { message: string } };

async function exchange(ctx: Ctx, input: object[]): Promise<Reply[]> {
	const out: string[] = [];
	await serveMcp({ ...ctx, out: (line) => out.push(line) }, (async function* () { for (const message of input) yield JSON.stringify({ jsonrpc: "2.0", ...message }); })());
	return out.map((line) => JSON.parse(line) as Reply);
}

test("the run tool is in the registry with its schema, and its refusals and results reach the model as tool results", async (t) => {
	const w = world(t);
	// The tool starts this process's own nosedive; in a test that is core's cli.
	const script = process.argv[1];
	process.argv[1] = CORE_CLI;
	t.after(() => { process.argv[1] = script!; });
	// A signed-in user's OpenCode has KATY_USER; without it the tool refuses everything.
	const user = process.env.KATY_USER;
	process.env.KATY_USER = "01a1dfe3-0000-7000-8000-000000000002";
	t.after(() => { if (user === undefined) delete process.env.KATY_USER; else process.env.KATY_USER = user; });
	const tool = TOOLS.find((candidate) => candidate.name === "run")!;
	assert.deepEqual(TOOLS.map((candidate) => candidate.name), ["status", "search", "read", "actions", "run"]);
	assert.ok(tool.description.length > 20 && tool.description.length < 220, tool.description);
	assert.match(tool.description, /katy_actions/);
	assert.deepEqual(Object.keys(tool.inputSchema.properties as object), ["repo", "command"]);
	assert.deepEqual(tool.inputSchema.required, ["command"]);
	assert.equal(tool.inputSchema.additionalProperties, false);

	const call = (id: number, args: unknown) => ({ id, method: "tools/call", params: { name: "run", arguments: args } });
	const replies = await exchange(w.ctx, [
		call(1, {}),
		call(2, { command: "crud x && jump y", repo: "notes" }),
		call(3, { command: "crud x", extra: 1 }),
		call(4, { command: `crud ${WIFI} --gist "the router is in the attic"`, repo: "notes" }),
		call(5, { command: `crud ${WIFI} --gist "x"` }),
	]);
	assert.equal(replies[0]!.result!.isError, true);
	assert.equal(replies[0]!.result!.content[0]!.text, "command is required");
	assert.equal(replies[1]!.result!.isError, true);
	assert.match(replies[1]!.result!.content[0]!.text, /^& outside quotes is shell syntax/);
	assert.equal(replies[2]!.result!.content[0]!.text, "unknown input extra; allowed: repo, command");
	assert.equal(replies[3]!.result!.isError, false);
	assert.match(replies[3]!.result!.content[0]!.text, /^ran in repo notes: nosedive crud .* --gist "the router is in the attic"\nexit code 0/);
	assert.equal(replies[4]!.result!.isError, true, "the hero when repo is omitted");
	assert.match(replies[4]!.result!.content[0]!.text, /^repo test-hero is the hero katy runs in/);
	assert.match(git(["show", `main:kb/${WIFI}.md`], w.notes.origin), /gist: "?the router is in the attic/);
});
