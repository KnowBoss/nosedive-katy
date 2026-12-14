import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { autoModeDrift, claudeSettingsFile, installAutoMode, parseErrorOf } from "./automode.ts";
import { tempDir } from "./test-hero.ts";

const SOURCE = { environment: ["$defaults", "Our repo: the team's tooling"], allow: ["Read the repo", "$defaults"], soft_deny: ["$defaults", "Force pushes"], hard_deny: ["Deleting cloud resources"] };

/** A hero checkout holding the source (or none), and a config dir to stand for ~/.claude. */
function setup(source: unknown = SOURCE) {
	const hero = tempDir("katy-automode-hero-");
	mkdirSync(join(hero, ".claude"));
	if (source !== null) writeFileSync(join(hero, ".claude", "automode.json"), typeof source === "string" ? source : JSON.stringify(source, null, 2));
	const config = tempDir("katy-automode-config-");
	const env = { CLAUDE_CONFIG_DIR: config } as NodeJS.ProcessEnv;
	const file = join(config, "settings.json");
	const backups = () => readdirSync(config).filter((name) => name.includes(".bak-"));
	return { hero, config, env, file, backups };
}

test("settings are in CLAUDE_CONFIG_DIR when set, else under the home", () => {
	assert.equal(claudeSettingsFile({ CLAUDE_CONFIG_DIR: "/c" }, "/h"), "/c/settings.json");
	assert.equal(claudeSettingsFile({}, "/h"), "/h/.claude/settings.json");
	assert.equal(claudeSettingsFile({ HOME: "/e" }), "/e/.claude/settings.json");
});

test("a file that doesn't exist is made as {} and takes the autoMode", () => {
	const t = setup();
	const r = installAutoMode(t.hero, { env: t.env });
	assert.deepEqual([r.changed, r.dryRun, r.backup, r.restart], [true, false, null, true]);
	assert.deepEqual(r.keys, { added: ["environment", "allow", "soft_deny", "hard_deny"], changed: [], removed: [], unchanged: [] });
	assert.deepEqual(JSON.parse(readFileSync(t.file, "utf8")), { autoMode: SOURCE });
	assert.match(r.note, /restart Claude Code/);
	assert.equal(statSync(t.file).mode & 0o777, 0o600);
});

test("other keys keep their values, order and indentation; only autoMode changes", () => {
	const t = setup();
	const others = { apiKeyHelper: "/bin/true", model: "opus", permissions: { allow: ["Bash(ls)"], deny: [] }, big: 12345678901234567, nested: { a: [1, 2, { b: null }] } };
	writeFileSync(t.file, JSON.stringify(others, null, "\t") + "\n");
	chmodSync(t.file, 0o640);
	const r = installAutoMode(t.hero, { env: t.env });
	const after = JSON.parse(readFileSync(t.file, "utf8"));
	const { autoMode, ...rest } = after;
	assert.deepEqual(autoMode, SOURCE);
	assert.equal(JSON.stringify(rest), JSON.stringify(JSON.parse(JSON.stringify(others))), "every other key, byte for byte in value and order");
	assert.deepEqual(Object.keys(after), [...Object.keys(others), "autoMode"]);
	assert.match(readFileSync(t.file, "utf8"), /^\{\n\t"apiKeyHelper"/, "the tab indentation stays");
	assert.equal(statSync(t.file).mode & 0o777, 0o640, "the file's mode stays");
	assert.ok(r.backup && r.backup.startsWith(`${t.file}.bak-`));
	assert.equal(JSON.stringify(r).includes("/bin/true"), false, "no other key shows in the answer");
});

test("an existing autoMode is replaced in place: keys added, changed, removed and unchanged are named", () => {
	const t = setup();
	writeFileSync(t.file, JSON.stringify({ first: 1, autoMode: { allow: ["Read the repo", "$defaults"], environment: ["old"], extra: [] }, last: 2 }));
	const r = installAutoMode(t.hero, { env: t.env });
	assert.deepEqual(r.keys, { added: ["soft_deny", "hard_deny"], changed: ["environment"], removed: ["extra"], unchanged: ["allow"] });
	assert.deepEqual(Object.keys(JSON.parse(readFileSync(t.file, "utf8"))), ["first", "autoMode", "last"], "autoMode keeps its place");
});

test("$defaults stays where the source puts it", () => {
	const t = setup();
	installAutoMode(t.hero, { env: t.env });
	const mode = JSON.parse(readFileSync(t.file, "utf8")).autoMode;
	assert.deepEqual([mode.environment[0], mode.allow[1], mode.soft_deny[0], mode.hard_deny.includes("$defaults")], ["$defaults", "$defaults", "$defaults", false]);
	assert.deepEqual(mode, SOURCE);
});

test("invalid existing JSON is refused with the parse error and left untouched", () => {
	const t = setup();
	const bad = '{ "model": "opus", ';
	writeFileSync(t.file, bad);
	assert.throws(() => installAutoMode(t.hero, { env: t.env }), (error: Error & { code?: string }) => error.code === "invalid-settings" && /isn't valid JSON: .+/.test(error.message) && error.message.includes(t.file));
	assert.equal(readFileSync(t.file, "utf8"), bad);
	assert.deepEqual(t.backups(), []);
	writeFileSync(t.file, "[1]");
	assert.throws(() => installAutoMode(t.hero, { env: t.env }), /isn't valid JSON: it isn't a JSON object/);
	assert.equal(readFileSync(t.file, "utf8"), "[1]");
});

test("a parse error never shows the settings' text, in the refusal or the drift check", () => {
	const t = setup();
	for (const bad of ['{"apiKeyHelper": sk-SECRET-VALUE}', '{"apiKeyHelper": "sk-SECRET-VALUE" x}', '{"apiKeyHelper": "sk-SECRET-VALUE"', "sk-SECRET-VALUE"]) {
		writeFileSync(t.file, bad);
		assert.throws(() => installAutoMode(t.hero, { env: t.env }), (error: Error & { code?: string }) => error.code === "invalid-settings" && !error.message.includes("SECRET") && !error.message.includes("sk-"), bad);
		const drift = autoModeDrift(t.hero, t.env);
		assert.equal(drift.status, "unknown");
		assert.equal(JSON.stringify(drift).includes("SECRET"), false, bad);
		assert.equal(readFileSync(t.file, "utf8"), bad);
	}
	assert.equal(parseErrorOf(new SyntaxError("Expected ',' or '}' after property value in JSON at position 26 (line 1 column 27)")), "Expected ',' or '}' after property value in JSON at position 26 (line 1 column 27)", "a position-only error is named as it is");
});

test("a source may hold some of the four keys: the settings' autoMode becomes exactly it", () => {
	const t = setup({ allow: ["$defaults", "Read the repo"] });
	writeFileSync(t.file, JSON.stringify({ autoMode: SOURCE }));
	const r = installAutoMode(t.hero, { env: t.env });
	assert.deepEqual(r.keys, { added: [], changed: ["allow"], removed: ["environment", "soft_deny", "hard_deny"], unchanged: [] });
	assert.deepEqual(JSON.parse(readFileSync(t.file, "utf8")), { autoMode: { allow: ["$defaults", "Read the repo"] } });
	assert.equal(installAutoMode(t.hero, { env: t.env }).changed, false);
	const empty = setup({});
	writeFileSync(empty.file, JSON.stringify({ autoMode: "not an object" }));
	assert.equal(installAutoMode(empty.hero, { env: empty.env }).changed, true, "an empty source still replaces an autoMode that isn't one");
	assert.deepEqual(JSON.parse(readFileSync(empty.file, "utf8")), { autoMode: {} });
});

test("a file another writer changes mid-install is left as that writer left it, with no backup", () => {
	const t = setup();
	writeFileSync(t.file, '{"model":"opus"}');
	const theirs = '{"model":"sonnet"}';
	const r = () => installAutoMode(t.hero, { env: t.env, io: { now: () => (writeFileSync(t.file, theirs), new Date()) } });
	assert.throws(r, (error: Error & { code?: string }) => error.code === "changed");
	assert.equal(readFileSync(t.file, "utf8"), theirs);
	assert.deepEqual(readdirSync(t.config), ["settings.json"], "no backup, no temp file");
});

test("a file planted at the temp path is never written through", () => {
	const t = setup();
	writeFileSync(t.file, '{"model":"opus"}');
	const at = new Date("2026-12-14T22:05:09.123Z");
	const outside = join(tempDir("katy-automode-outside-"), "target");
	writeFileSync(outside, "untouched");
	symlinkSync(outside, join(t.config, `.settings.json.tmp-${process.pid}-${at.getTime()}`));
	assert.throws(() => installAutoMode(t.hero, { env: t.env, io: { now: () => at } }), (error: Error & { code?: string }) => error.code === "write-failed");
	assert.equal(readFileSync(outside, "utf8"), "untouched");
	assert.equal(readFileSync(t.file, "utf8"), '{"model":"opus"}');
	assert.deepEqual(t.backups(), []);
});

test("a source that isn't an object of only the four keys, each a string array, is invalid, and nothing is touched", () => {
	for (const source of ["{ nope", "[]", "null", { allow: [null] }, { environment: [], allow: [], soft_deny: [], hard_deny: [1] }, { environment: [], allow: [], soft_deny: [], hard_deny: "x" }, { ...SOURCE, other: [] }]) {
		const t = setup(source);
		writeFileSync(t.file, '{"model":"opus"}');
		assert.throws(() => installAutoMode(t.hero, { env: t.env }), (error: Error & { code?: string }) => error.code === "invalid", JSON.stringify(source));
		assert.equal(readFileSync(t.file, "utf8"), '{"model":"opus"}');
		assert.deepEqual(t.backups(), []);
	}
	const none = setup(null);
	assert.throws(() => installAutoMode(none.hero, { env: none.env }), (error: Error & { code?: string }) => error.code === "missing");
});

test("a backup is made first, next to the file, named by the UTC date and time", () => {
	const t = setup();
	const before = '{\n  "model": "opus"\n}\n';
	writeFileSync(t.file, before);
	const r = installAutoMode(t.hero, { env: t.env, io: { now: () => new Date("2026-12-14T22:05:09.123Z") } });
	assert.equal(r.backup, `${t.file}.bak-20261214T220509Z`);
	assert.equal(readFileSync(r.backup!, "utf8"), before);
});

test("a second run says unchanged and makes no backup and no write", () => {
	const t = setup();
	writeFileSync(t.file, '{"model":"opus"}');
	installAutoMode(t.hero, { env: t.env });
	const text = readFileSync(t.file, "utf8");
	const mtime = statSync(t.file).mtimeMs;
	const again = installAutoMode(t.hero, { env: t.env });
	assert.deepEqual([again.changed, again.backup, again.restart], [false, null, false]);
	assert.deepEqual(again.keys, { added: [], changed: [], removed: [], unchanged: ["environment", "allow", "soft_deny", "hard_deny"] });
	assert.equal(t.backups().length, 1, "only the first run's backup");
	assert.equal(readFileSync(t.file, "utf8"), text);
	assert.equal(statSync(t.file).mtimeMs, mtime);
});

test("--dry-run reports and writes nothing: no file, no backup, no directory", () => {
	const t = setup();
	const r = installAutoMode(t.hero, { env: t.env, dryRun: true });
	assert.deepEqual([r.changed, r.dryRun, r.backup, r.restart], [true, true, null, false]);
	assert.equal(existsSync(t.file), false);
	writeFileSync(t.file, '{"model":"opus"}');
	installAutoMode(t.hero, { env: t.env, dryRun: true });
	assert.equal(readFileSync(t.file, "utf8"), '{"model":"opus"}');
	assert.deepEqual(readdirSync(t.config), ["settings.json"]);
	const gone = join(t.config, "nested", "dir");
	assert.equal(installAutoMode(t.hero, { env: { CLAUDE_CONFIG_DIR: gone }, dryRun: true }).changed, true);
	assert.equal(existsSync(gone), false);
});

test("a write that fails leaves the file as it was, the backup beside it, and no temp file", () => {
	const t = setup();
	const before = '{"model":"opus","apiKeyHelper":"x"}';
	writeFileSync(t.file, before);
	assert.throws(() => installAutoMode(t.hero, { env: t.env, io: { rename: () => { throw new Error("disk full"); } } }), (error: Error & { code?: string }) => error.code === "write-failed" && /disk full/.test(error.message) && /restored from/.test(error.message));
	assert.equal(readFileSync(t.file, "utf8"), before);
	assert.equal(t.backups().length, 1);
	assert.deepEqual(readdirSync(t.config).filter((name) => name.includes(".tmp-")), []);
});

test("a file that doesn't read back right is replaced by the backup", () => {
	const t = setup();
	const before = '{"model":"opus"}';
	writeFileSync(t.file, before);
	const torn = () => writeFileSync(t.file, '{"model":"opus", "autoM');
	assert.throws(() => installAutoMode(t.hero, { env: t.env, io: { rename: torn } }), (error: Error & { code?: string }) => error.code === "verify-failed");
	assert.equal(readFileSync(t.file, "utf8"), before);
	const otherKeyLost = () => writeFileSync(t.file, JSON.stringify({ autoMode: SOURCE }));
	assert.throws(() => installAutoMode(t.hero, { env: t.env, io: { rename: otherKeyLost } }), (error: Error & { code?: string }) => error.code === "verify-failed", "the right autoMode but another key lost");
	assert.equal(readFileSync(t.file, "utf8"), before);
	const wrongAutoMode = () => writeFileSync(t.file, JSON.stringify({ model: "opus", autoMode: { ...SOURCE, allow: [] } }));
	assert.throws(() => installAutoMode(t.hero, { env: t.env, io: { rename: wrongAutoMode } }), (error: Error & { code?: string }) => error.code === "verify-failed", "another key kept but the wrong autoMode");
	assert.equal(readFileSync(t.file, "utf8"), before);
});

test("a failed first write leaves no file behind", () => {
	const t = setup();
	assert.throws(() => installAutoMode(t.hero, { env: t.env, io: { rename: () => { throw new Error("nope"); } } }), /nothing was there before/);
	assert.equal(existsSync(t.file), false);
});

test("a symlinked settings file is written where it points, the link kept", () => {
	const t = setup();
	const real = join(tempDir("katy-automode-real-"), "settings.json");
	writeFileSync(real, '{"model":"opus"}');
	symlinkSync(real, t.file);
	installAutoMode(t.hero, { env: t.env });
	assert.equal(JSON.parse(readFileSync(real, "utf8")).autoMode.hard_deny[0], "Deleting cloud resources");
	assert.equal(statSync(t.file).isFile(), true);
	assert.equal(readFileSync(t.file, "utf8"), readFileSync(real, "utf8"));
});

test("the drift check says missing, outdated or ok, and writes nothing", () => {
	const t = setup();
	const drift = () => autoModeDrift(t.hero, t.env);
	assert.equal(drift().status, "missing", "no settings file");
	assert.equal(existsSync(t.file), false);
	writeFileSync(t.file, '{"model":"opus"}');
	assert.equal(drift().status, "missing", "no autoMode");
	writeFileSync(t.file, JSON.stringify({ autoMode: { ...SOURCE, allow: ["$defaults"] } }));
	assert.equal(drift().status, "outdated");
	writeFileSync(t.file, JSON.stringify({ autoMode: { ...SOURCE, allow: [...SOURCE.allow].reverse() } }));
	assert.equal(drift().status, "outdated", "the order counts: $defaults' place is the hero's");
	writeFileSync(t.file, JSON.stringify({ autoMode: SOURCE }));
	assert.equal(drift().status, "ok");
	writeFileSync(t.file, "{ nope");
	assert.match(drift().detail, /isn't valid JSON/);
	assert.equal(drift().status, "unknown");
	assert.equal(readFileSync(t.file, "utf8"), "{ nope");
	assert.equal(t.backups().length, 0);
	assert.equal(autoModeDrift(setup(null).hero, t.env).status, "ok", "a hero with no source has nothing to drift from");
});
