import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { findHero } from "./hero.ts";
import { AGENT_NAME, assign, DEFAULT_ROSTER, assignments, configFile, externalFile, ensureRoster, fire, hire, IDLE_TTL, lastActivity, parseRoster, parseWaitTimeout, DEFAULT_WAIT_TIMEOUT, waitState, WAIT_GRACE, randomNames, release, rosterLimit, rosterView, started, startedFile, unplaced, withRoster, withStarted, worktreeAgent, writeConfigFile } from "./roster.ts";
import { runCommand } from "./commands.ts";
import { asker } from "./asker.ts";
import { rosterHero, tempDir } from "./test-hero.ts";

// Ported from an earlier bridge cape's roster tests.

const FEAT = "01a24214-0000-7000-8000-0000000000f5";
const DIVE = "01a24214-0000-7000-8000-0000000000d1";

test("roster names are random, unique, lowercase first-last", () => {
	const names = randomNames(30);
	assert.equal(new Set(names).size, 30);
	for (const n of names) assert.match(n, AGENT_NAME);
});

test("roster: parsed from a block or flow entry under katy (or a given key); concurrent-subagents is not read", () => {
	assert.deepEqual(parseRoster("katy:\n  subagents: [ada-voss, milo-hart]\n"), ["ada-voss", "milo-hart"]);
	assert.deepEqual(parseRoster("katy:\n  subagents:\n    - ada-voss\n    - 'milo-hart'\nbridge:\n  port: 1\n"), ["ada-voss", "milo-hart"]);
	assert.deepEqual(parseRoster("katy: { subagents: [ada-voss], state-pilot: p }\n"), ["ada-voss"]);
	assert.equal(parseRoster("orchestrator:\n  subagents: [ada-voss]\n"), null, "the old key is not the roster");
	assert.deepEqual(parseRoster("orchestrator:\n  subagents: [ada-voss]\n", "orchestrator"), ["ada-voss"]);
	assert.equal(parseRoster("katy:\n  concurrent-subagents: 4\n"), null);
	assert.equal(parseRoster(null), null);
});

test("roster: written under katy, the rest of the file (the old orchestrator key included) kept", () => {
	assert.equal(withRoster("katy:\n  state-pilot: p\n", ["a-b", "c-d"]), "katy:\n  subagents: [a-b, c-d]\n  state-pilot: p\n");
	assert.equal(withRoster("bridge:\n  port: 5\nkaty:\n  other: x\n  subagents:\n    - a-b\n# end\n", ["c-d"]), "bridge:\n  port: 5\nkaty:\n  other: x\n  subagents: [c-d]\n# end\n");
	assert.equal(withRoster("katy: { other: x }\n", ["a-b"]), "katy:\n  other: x\n  subagents: [a-b]\n");
	assert.equal(withRoster("orchestrator:\n  subagents: [x-y]\n", ["a-b"]), "orchestrator:\n  subagents: [x-y]\nkaty:\n  subagents: [a-b]\n");
	assert.equal(withRoster("bridge:\n  port: 5", ["a-b"]), "bridge:\n  port: 5\nkaty:\n  subagents: [a-b]\n");
	assert.equal(withRoster(null, ["a-b"]), "katy:\n  subagents: [a-b]\n");
	assert.deepEqual(parseRoster(withRoster("katy:\n  state-pilot: p\n", ["a-b", "c-d"])), ["a-b", "c-d"], "round trip");
});

test("roster: an orchestrator.subagents list moves under katy on first read with the same names, its soft limit too; the old key is left and never read again", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		const old = "bridge:\n  port: 47001\norchestrator:\n  subagents:\n    - ada-voss\n    - milo-hart\n  subagents-limit: soft\n  concurrent-subagents: 9\nkaty:\n  state-pilot: p\n";
		writeFileSync(configFile(hero), old);
		const moved = ensureRoster(hero);
		assert.deepEqual(moved, { names: ["ada-voss", "milo-hart"], generated: [], migrated: ["ada-voss", "milo-hart"] });
		const text = readFileSync(configFile(hero), "utf8");
		assert.equal(text, `${old.replace("katy:\n  state-pilot: p\n", "")}katy:\n  subagents: [ada-voss, milo-hart]\n  subagents-limit: soft\n  state-pilot: p\n`);
		assert.equal(rosterLimit(text), "soft");
		assert.deepEqual(ensureRoster(hero), { names: ["ada-voss", "milo-hart"], generated: [], migrated: [] }, "read once");
		fire(hero, "milo-hart");
		hire(hero, "nell-wynn");
		const after = readFileSync(configFile(hero), "utf8");
		assert.deepEqual(parseRoster(after), ["ada-voss", "nell-wynn"], "hire and fire write katy");
		assert.deepEqual(parseRoster(after, "orchestrator"), ["ada-voss", "milo-hart"], "the old key is left as it was");
		assert.equal(ensureRoster(hero).migrated.length, 0);
	} finally {
		h.done();
	}
});

test("roster: inline and whole-line comments are not part of a name, a '#' in quotes or inside a word is", () => {
	assert.deepEqual(parseRoster("katy:\n  subagents:\n    - ada-voss   # lead\n    # between\n    - 'milo-hart' # second\n\n    - nell-wynn#x\n  state-pilot: p\n"), ["ada-voss", "milo-hart", "nell-wynn#x"]);
	assert.deepEqual(parseRoster("katy:\n  subagents: [ada-voss, milo-hart]   # two of them\n"), ["ada-voss", "milo-hart"]);
	assert.deepEqual(parseRoster("katy: { subagents: [ada-voss] } # flow\n"), ["ada-voss"]);
	assert.deepEqual(parseRoster("katy:\n  subagents:\n    - \"ada #1\"  # quoted\n    - 'b, c'\n"), ["ada #1", "b, c"]);
	assert.deepEqual(parseRoster("katy:\n  subagents: ['ada #1', \"b, c\"] # flow\n"), ["ada #1", "b, c"]);
	assert.equal(rosterLimit("katy:\n  subagents-limit: soft # for now\n"), "soft");
	assert.deepEqual(parseRoster(withRoster(null, ["ada #1", "b, c", "d-e"])), ["ada #1", "b, c", "d-e"], "names that need quotes round trip");
	assert.equal(withRoster("katy:\n  subagents:\n    - a-b  # one\n    # gone with it\n    - c-d\n  other: x\n", ["e-f"]), "katy:\n  subagents: [e-f]\n  other: x\n", "a block list's items and comments are replaced");
});

test("roster: a commented orchestrator list migrates once, reads back the same, and a hire after it stays", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "orchestrator:\n  subagents:\n    - ada-voss   # lead\n    # spare:\n    - milo-hart  # second\n    - \"iris-quill\" # third\n  subagents-limit: soft  # unnamed when all are busy\n");
		assert.deepEqual(ensureRoster(hero).migrated, ["ada-voss", "milo-hart", "iris-quill"]);
		const text = readFileSync(configFile(hero), "utf8");
		assert.match(text, /\nkaty:\n {2}subagents: \[ada-voss, milo-hart, iris-quill\]\n {2}subagents-limit: soft\n$/);
		assert.deepEqual(ensureRoster(hero), { names: ["ada-voss", "milo-hart", "iris-quill"], generated: [], migrated: [] }, "not migrated again");
		assert.equal(readFileSync(configFile(hero), "utf8"), text, "a second read writes nothing");
		hire(hero, "nell-wynn");
		assert.deepEqual(ensureRoster(hero), { names: ["ada-voss", "milo-hart", "iris-quill", "nell-wynn"], generated: [], migrated: [] }, "the hire stays");
		assert.deepEqual(readdirSync(join(hero.local)).filter((f) => f.endsWith(".tmp")), [], "no temp file is left");
	} finally {
		h.done();
	}
});

test("roster: a roster that wouldn't read back the same is never written", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		const odd = "orchestrator:\n  subagents: ['it''s-me']\n";
		writeFileSync(configFile(hero), odd);
		assert.throws(() => ensureRoster(hero), (e: { code?: string }) => e.code === "bad-config");
		assert.equal(readFileSync(configFile(hero), "utf8"), odd, "katy changed nothing");
	} finally {
		h.done();
	}
});

const badConfig = (why: RegExp) => (e: { code?: string; message?: string }) => e.code === "bad-config" && why.test(e.message ?? "") && /by hand/.test(e.message ?? "") && /changed nothing/.test(e.message ?? "") && /the roster is katy:/.test(e.message ?? "");

test("roster: a CRLF config reads its roster, and a hire or an orchestrator block list's migration writes it back with CRLF, nothing duplicated", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		const crlf = (s: string) => s.replace(/\n/g, "\r\n");
		assert.deepEqual(parseRoster(crlf("katy:\n  subagents:\n    - ada-voss  # lead\n    - 'milo-hart'\n")), ["ada-voss", "milo-hart"]);
		writeFileSync(configFile(hero), crlf("bridge:\n  port: 5\nkaty:\n  subagents: [ada-voss, milo-hart]\n  state-pilot: p\n"));
		assert.deepEqual(ensureRoster(hero), { names: ["ada-voss", "milo-hart"], generated: [], migrated: [] });
		hire(hero, "nell-wynn");
		assert.equal(readFileSync(configFile(hero), "utf8"), crlf("bridge:\n  port: 5\nkaty:\n  subagents: [ada-voss, milo-hart, nell-wynn]\n  state-pilot: p\n"));
		const old = "orchestrator:\n  subagents:\n    - ada-voss  # lead\n    - milo-hart\n  subagents-limit: soft\n";
		writeFileSync(configFile(hero), crlf(`${old}katy:\n  state-pilot: p\n`));
		assert.deepEqual(ensureRoster(hero).migrated, ["ada-voss", "milo-hart"]);
		assert.equal(readFileSync(configFile(hero), "utf8"), crlf(`${old}katy:\n  subagents: [ada-voss, milo-hart]\n  subagents-limit: soft\n  state-pilot: p\n`));
		assert.deepEqual(ensureRoster(hero).migrated, [], "not migrated again");
		const mixed = "katy:\r\n  subagents: [ada-voss]\n";
		writeFileSync(configFile(hero), mixed);
		assert.throws(() => hire(hero), badConfig(/both CRLF and LF/));
		assert.equal(readFileSync(configFile(hero), "utf8"), mixed);
	} finally {
		h.done();
	}
});

test("roster: a symlinked config is written through to its target, the link kept; a link to a missing file is refused", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		const real = join(tempDir("katy-config-"), "config.yaml");
		writeFileSync(real, "katy:\n  subagents: [ada-voss]\n");
		rmSync(configFile(hero));
		symlinkSync(real, configFile(hero));
		hire(hero, "milo-hart");
		assert.ok(lstatSync(configFile(hero)).isSymbolicLink(), "still a link");
		assert.equal(readFileSync(real, "utf8"), "katy:\n  subagents: [ada-voss, milo-hart]\n");
		assert.deepEqual(readdirSync(dirname(real)), ["config.yaml"], "no temp file or lock left beside it");
		rmSync(real);
		assert.throws(() => ensureRoster(hero), (e: { code?: string; message?: string }) => e.code === "bad-config" && /symlink to a file that isn't there.*by hand; katy changed nothing/.test(e.message ?? "") && !/the roster is katy:/.test(e.message ?? ""), "refused, with no roster-format hint (not a parse refusal)");
		assert.ok(lstatSync(configFile(hero)).isSymbolicLink(), "the link is left as it was");
		assert.equal(existsSync(real), false);
	} finally {
		h.done();
	}
});

test("roster: a write keeps the config's mode past the umask, and a failed write leaves no temp file", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss]\n");
		chmodSync(configFile(hero), 0o666);
		const was = process.umask(0o077);
		try {
			hire(hero, "milo-hart");
		} finally {
			process.umask(was);
		}
		assert.equal(statSync(configFile(hero)).mode & 0o777, 0o666);
		// A rename onto a directory fails: its temp file goes with it.
		const target = join(tempDir("katy-config-"), "config.yaml");
		mkdirSync(join(target, "x"), { recursive: true });
		assert.throws(() => writeConfigFile(target, "katy:\n"));
		assert.deepEqual(readdirSync(dirname(target)), ["config.yaml"]);
	} finally {
		h.done();
	}
});

test("roster: a config katy can't be sure it reads or edits right is refused, bad-config, byte for byte as it was, never read as no roster", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		const cases: [string, RegExp][] = [
			["katy:\n  subagents: [ada-voss,\n    milo-hart]\n", /runs over several lines/],
			["orchestrator:\n  subagents: [ada-voss,\n    milo-hart]\n", /orchestrator\.subagents runs over several lines/],
			["katy:\n  subagents: ada-voss\n    milo-hart\n", /runs over several lines/],
			["katy:\n  subagents:\n    - ada-voss\n      milo-hart\n", /isn't a "- first-last" item/],
			["katy:\n  subagents: ada-voss\n", /isn't a list/],
			["katy:\n  subagents: [[ada-voss], milo-hart]\n", /can't read as a name/],
			["katy:\n  subagents:\n    - name: ada-voss\n", /can't read as a name/],
			["katy:\n  state-pilot: p\n# about the roster\n  subagents: [ada-voss]\n", /comment at column 0 \(line 3\)/],
			["katy:\n    state-pilot: p\n  subagents: [ada-voss]\n", /line 3 is indented less than katy:'s first entry \(line 2\)/],
			["katy:\n\tsubagents: [ada-voss]\n", /indented with a tab/],
			["katy: { subagents: [ada-voss],\n  state-pilot: p }\n", /flow mapping runs over several lines/],
			["katy: null\n", /value on its own line \(null\)/],
			["katy: ada-voss\n", /value on its own line/],
			["katy: { 'a: b': x, subagents: [ada-voss] }\n", /quoted key/],
			["katy: { \"a:b\": x }\n", /quoted key/],
			["katy:\n  'state: pilot': p\n  subagents: [ada-voss]\n", /plain key: value entry/],
			["katy:\n  subagents: [ada-voss]\n  subagents: [milo-hart]\n", /subagents is in katy: twice/],
			["katy:\n  subagents: [ada-voss]\nkaty:\n  other: x\n", /katy: is in it 2 times/],
			["katy: { subagents: [] }\n  # a note\n", /would also change/],
			// A line that looks like a roster key but isn't one katy reads: taken for missing, it would migrate again or add a second katy:.
			["katy :\n  subagents: [ada-voss]\n", /line 1 \(katy :\) looks like the katy: key/],
			["\"katy\":\n  subagents: [ada-voss]\n", /line 1 \("katy":\) looks like the katy: key/],
			["'katy' :\n  subagents: [ada-voss]\n", /looks like the katy: key/],
			["\uFEFFkaty :\n  subagents: [ada-voss]\n", /line 1 \(katy :\) looks like the katy: key/],
			["orchestrator :\n  subagents: [ada-voss]\n", /line 1 \(orchestrator :\) looks like the orchestrator: key/],
			["'orchestrator':\n  subagents: [ada-voss]\n", /looks like the orchestrator: key/],
			["katy:\n  subagents: [ada-voss]\norchestrator\t:\n  subagents: [milo-hart]\n", /line 3 .* looks like the orchestrator: key/],
		];
		for (const [text, why] of cases) {
			writeFileSync(configFile(hero), text);
			assert.throws(() => hire(hero, "nell-wynn"), badConfig(why), JSON.stringify(text));
			assert.throws(() => ensureRoster(hero), badConfig(why), JSON.stringify(text));
			assert.equal(readFileSync(configFile(hero), "utf8"), text, `untouched: ${JSON.stringify(text)}`);
		}
	} finally {
		h.done();
	}
});

test("roster: a migration keeps each name once, the first", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "orchestrator:\n  subagents: [ada-voss, milo-hart, ada-voss, iris-quill, milo-hart]\n");
		assert.deepEqual(ensureRoster(hero).migrated, ["ada-voss", "milo-hart", "iris-quill"]);
		assert.deepEqual(parseRoster(readFileSync(configFile(hero), "utf8")), ["ada-voss", "milo-hart", "iris-quill"]);
		// An empty katy.subagents counts as missing: the old list moves again.
		writeFileSync(configFile(hero), "orchestrator:\n  subagents: [ada-voss]\nkaty:\n  subagents: []\n");
		assert.deepEqual(ensureRoster(hero).migrated, ["ada-voss"]);
		assert.equal(readFileSync(configFile(hero), "utf8"), "orchestrator:\n  subagents: [ada-voss]\nkaty:\n  subagents: [ada-voss]\n");
	} finally {
		h.done();
	}
});

test("roster: a config starting with a byte order mark reads its roster, and a hire or a migration writes the mark back, one katy: only", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		const bom = "\uFEFF";
		writeFileSync(configFile(hero), `${bom}katy:\n  subagents: [ada-voss]\n`);
		assert.deepEqual(ensureRoster(hero), { names: ["ada-voss"], generated: [], migrated: [] });
		hire(hero, "milo-hart");
		assert.equal(readFileSync(configFile(hero), "utf8"), `${bom}katy:\n  subagents: [ada-voss, milo-hart]\n`);
		writeFileSync(configFile(hero), `${bom}orchestrator:\n  subagents: [ada-voss, milo-hart]\n`);
		assert.deepEqual(ensureRoster(hero).migrated, ["ada-voss", "milo-hart"]);
		assert.equal(readFileSync(configFile(hero), "utf8"), `${bom}orchestrator:\n  subagents: [ada-voss, milo-hart]\nkaty:\n  subagents: [ada-voss, milo-hart]\n`);
		assert.deepEqual(ensureRoster(hero).migrated, [], "not migrated again");
		writeFileSync(configFile(hero), bom);
		assert.equal(ensureRoster(hero).generated.length, DEFAULT_ROSTER, "a mark alone is an empty config");
		assert.match(readFileSync(configFile(hero), "utf8"), /^\uFEFFkaty:\n {2}subagents: \[/);
	} finally {
		h.done();
	}
});

test("roster: a read-only .nosedive/local still reads the roster (no lock is taken to read); a write is refused bad-config, the file untouched", { skip: process.getuid?.() === 0 && "root ignores the mode" }, () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss]\n");
		chmodSync(hero.local, 0o555);
		try {
			assert.deepEqual(ensureRoster(hero), { names: ["ada-voss"], generated: [], migrated: [] });
			assert.deepEqual(rosterView(hero).roster.map((r) => r.name), ["ada-voss"]);
			const refused = (e: { code?: string; message?: string }) => e.code === "bad-config" && /can't make its lock .*EACCES.*make .* writable/.test(e.message ?? "") && /changed nothing/.test(e.message ?? "") && !/the roster is katy:/.test(e.message ?? "");
			assert.throws(() => hire(hero, "milo-hart"), refused);
			chmodSync(hero.local, 0o755);
			writeFileSync(configFile(hero), "orchestrator:\n  subagents: [ada-voss]\n");
			chmodSync(hero.local, 0o555);
			assert.throws(() => ensureRoster(hero), refused, "a migration needs a write");
			assert.equal(readFileSync(configFile(hero), "utf8"), "orchestrator:\n  subagents: [ada-voss]\n");
		} finally {
			chmodSync(hero.local, 0o755);
		}
		assert.deepEqual(readdirSync(hero.local).filter((f) => f.includes("lock") || f.endsWith(".tmp")), [], "no lock or temp file");
	} finally {
		h.done();
	}
});

test("roster: a hire waits for a slow live holder of the config's lock rather than taking it over", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss]\n");
		const lock = `${realpathSync(configFile(hero))}.lock`;
		mkdirSync(lock);
		// A live holder for 4 s, past the 3 s other locks go stale after: it lets go itself.
		const holder = spawn("sh", ["-c", `sleep 4; rm -rf "${lock}"`], { stdio: "ignore" });
		writeFileSync(join(lock, "owner"), `${holder.pid} slow`);
		const t = Date.now();
		hire(hero, "milo-hart");
		assert.ok(Date.now() - t >= 3_800, `waited for the holder (${Date.now() - t} ms)`);
		assert.deepEqual(ensureRoster(hero).names, ["ada-voss", "milo-hart"]);
	} finally {
		h.done();
	}
});

test("roster: 4 hires in parallel processes keep all 4 names", async () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss]\n");
		const roster = new URL("./roster.ts", import.meta.url).href;
		// Each waits for the same moment, then hires.
		const at = Date.now() + 1_500;
		const script = `const { hire } = await import(${JSON.stringify(roster)}); const wait = ${at} - Date.now(); if (wait > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait); process.stdout.write(hire({ local: ${JSON.stringify(hero.local)} }));`;
		const run = () => new Promise<string>((done, fail) => {
			const p = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: ["ignore", "pipe", "inherit"] });
			let out = "";
			p.stdout.on("data", (d) => (out += d));
			p.on("exit", (code) => (code === 0 ? done(out) : fail(new Error(`a hire exited ${code}`))));
		});
		const hired = await Promise.all([run(), run(), run(), run()]);
		assert.equal(new Set(hired).size, 4);
		assert.deepEqual(ensureRoster(hero).names.toSorted(), ["ada-voss", ...hired].toSorted());
	} finally {
		h.done();
	}
});

test("roster: made when missing (4 names, concurrent-subagents ignored), kept once there; hire adds, fire removes an idle one, never the last", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "bridge:\n  port: 47001\norchestrator:\n  concurrent-subagents: 2\nkaty:\n  concurrent-subagents: 2\n");
		const made = ensureRoster(hero);
		assert.equal(made.names.length, DEFAULT_ROSTER, "concurrent-subagents is ignored");
		assert.equal(DEFAULT_ROSTER, 4);
		assert.deepEqual(made.generated, made.names);
		assert.deepEqual(made.migrated, []);
		assert.match(readFileSync(configFile(hero), "utf8"), /^bridge:\n {2}port: 47001\norchestrator:\n {2}concurrent-subagents: 2\nkaty:\n {2}subagents: \[/);
		assert.deepEqual(ensureRoster(hero), { names: made.names, generated: [], migrated: [] }, "kept");
		const n = hire(hero);
		assert.ok(!made.names.includes(n));
		assert.deepEqual(ensureRoster(hero).names, [...made.names, n]);
		assert.throws(() => hire(hero, n), /already on the roster/);
		assert.equal(hire(hero, "zed-zed"), "zed-zed", "a named hire");
		fire(hero, "zed-zed");
		fire(hero, made.names[0]!);
		fire(hero, made.names[1]!);
		fire(hero, made.names[2]!);
		assert.deepEqual(ensureRoster(hero).names, [made.names[3], n]);
		assign(hero, n, h.a);
		assert.throws(() => fire(hero, n), (e: { code?: string }) => e.code === "busy");
		assert.throws(() => fire(hero, "no-one"), /isn't on the roster/);
		release(hero, n);
		fire(hero, n);
		assert.throws(() => fire(hero, made.names[3]!), /at least one/);
		rmSync(configFile(hero));
		assert.equal(ensureRoster(hero).names.length, 4, "no config: 4");
		assert.match(readFileSync(configFile(hero), "utf8"), /^katy:\n {2}subagents: \[/);
	} finally {
		h.done();
	}
});

test("assign and release set and unset the worktree's own git config, validating the name, worktree, feat and dive", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss, milo-hart]\n");
		const before = h.git(h.dir, "config", "--local", "--list").stdout;
		const w = assign(hero, "ada-voss", h.a, { feat: FEAT, dive: DIVE });
		assert.deepEqual([w.agent, w.feat, w.dive, w.branch], ["ada-voss", FEAT, DIVE, "a"]);
		const since = worktreeAgent(h.a).since!;
		assert.ok(Math.abs(Date.parse(since) - Date.now()) < 60_000, "the assignment time is recorded (nosedive.agentSince)");
		assert.deepEqual(worktreeAgent(h.a), { agent: "ada-voss", feat: FEAT, dive: DIVE, since });
		assert.deepEqual(worktreeAgent(h.b), { agent: null, feat: null, dive: null, since: null }, "only that worktree");
		assert.equal(h.git(h.dir, "config", "--local", "--list").stdout, before, "no repo-level config changed");
		const code = (want: string) => (e: { code?: string }) => e.code === want;
		assert.throws(() => assign(hero, "zed-zed", h.b), code("missing"), "off the roster");
		assert.throws(() => assign(hero, "ada-voss", h.b), code("busy"), "busy elsewhere");
		assert.throws(() => assign(hero, "milo-hart", h.a), code("taken"), "a taken worktree");
		assert.throws(() => assign(hero, "milo-hart", h.dir), code("not-a-worktree"), "the main checkout is katy's");
		assert.throws(() => assign(hero, "milo-hart", join(h.dir, "..")), code("not-a-worktree"), "not a hero worktree");
		assert.throws(() => assign(hero, "milo-hart", h.b, { feat: "feat-name" }), /feat doc's id/, "a bad feat");
		assert.throws(() => assign(hero, "milo-hart", h.b, { dive: "x" }), /dive doc's id/, "a bad dive");
		assert.equal(assign(hero, "ada-voss", h.a).agent, "ada-voss", "assigning again is fine");
		assert.ok(Date.parse(worktreeAgent(h.a).since!) >= Date.parse(since), "with no subagent running, its time is the new assignment's");
		const view = rosterView(hero);
		assert.deepEqual(view.roster.map((r) => [r.name, r.busy, r.worktree?.feat ?? null]), [["ada-voss", true, FEAT], ["milo-hart", false, null]]);
		assert.ok(view.roster[0]!.activeAt, "a busy name has a last activity");
		assert.equal(release(hero, "ada-voss")!.path, h.a);
		assert.deepEqual(worktreeAgent(h.a), { agent: null, feat: FEAT, dive: DIVE, since: null }, "the feat and dive stay");
		assert.equal(h.git(h.a, "config", "--worktree", "--get", "nosedive.agentSince").status, 1, "its assignment time goes with it");
		assert.equal(release(hero, "ada-voss"), null, "idle: a no-op");
		assert.throws(() => release(hero, "zed-zed"), /isn't on the roster/);
	} finally {
		h.done();
	}
});

test("assign refuses without extensions.worktreeConfig, and never sets it", () => {
	const h = rosterHero(false);
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss]\n");
		assert.throws(() => assign(hero, "ada-voss", h.a), (e: { code?: string }) => e.code === "no-worktree-config");
		assert.equal(h.git(h.dir, "config", "--get", "extensions.worktreeConfig").stdout, "");
		assert.equal(h.git(h.dir, "config", "--get", "nosedive.agent").stdout, "");
		assert.equal(rosterView(hero).roster[0]!.busy, false);
		assert.equal(rosterView(hero).worktreeConfig, false);
	} finally {
		h.done();
	}
});

test("busy names come first, the most recently active on top, then idle ones by name", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [zed-moss, ada-voss, milo-hart]\n");
		assign(hero, "milo-hart", h.a);
		assign(hero, "zed-moss", h.b);
		// zed-moss's worktree changed a moment ago: it was active last.
		writeFileSync(join(h.b, "new.txt"), "x");
		const order = rosterView(hero).roster.map((r) => r.name);
		assert.deepEqual(order, ["zed-moss", "milo-hart", "ada-voss"]);
		assert.ok(Date.parse(lastActivity(h.b)!) >= Date.parse(lastActivity(h.a)!));
	} finally {
		h.done();
	}
});

test("an app's resent hire (the same rpc key) adds one name to the roster, and answers with the first", async () => {
	const { runCommand } = await import("./commands.ts");
	const h = rosterHero();
	try {
		const env = { cwd: h.dir };
		const first = await runCommand("hire", { pilot: "test-pilot", via: "brij", key: "hire-1" }, env);
		const again = await runCommand("hire", { pilot: "test-pilot", via: "brij", key: "hire-1" }, env);
		assert.equal(again.duplicate, true);
		assert.equal(again.id, first.id);
		assert.deepEqual(ensureRoster(findHero(h.dir, {})).names, ["ada-stone", first.name]);
	} finally {
		h.done();
	}
});

/** A git work tree outside any hero (a cape clone): on `branch`, with `origin` when given. */
function outsideClone(branch: string, origin?: string): string {
	const dir = tempDir("katy-outside-");
	const git = (...args: string[]) => spawnSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8" });
	git("init", "-q", "-b", branch);
	if (origin) git("remote", "add", "origin", origin);
	git("commit", "-q", "--allow-empty", "-m", "x");
	return dir;
}

test("an agent works outside the hero: recorded in agents.json with its repo, branch and PR; busy and taken hold across both kinds", () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss, milo-hart, nell-wynn]\n");
		const cape = outsideClone("work/brij-pool-repo", "git@github.com:KnowBoss/nosedive-brij.git");
		const dock = outsideClone("main");
		const pr = "https://github.com/KnowBoss/nosedive-brij/pull/16";
		const before = spawnSync("git", ["-C", cape, "config", "--local", "--list"], { encoding: "utf8" }).stdout;
		mkdirSync(join(cape, "lib"));
		// Any directory in the work tree names it.
		const w = assign(hero, "ada-voss", join(cape, "lib"), { feat: FEAT, pr });
		assert.deepEqual([w.path, w.branch, w.repo, w.pr, w.external, w.agent, w.feat, w.dive], [cape, "work/brij-pool-repo", "git@github.com:KnowBoss/nosedive-brij.git", pr, true, "ada-voss", FEAT, null]);
		assert.equal(spawnSync("git", ["-C", cape, "config", "--local", "--list"], { encoding: "utf8" }).stdout, before, "nothing written in that repo");
		assert.ok(existsSync(externalFile(hero)));
		const code = (want: string) => (e: { code?: string }) => e.code === want;
		assert.throws(() => assign(hero, "ada-voss", h.a), code("busy"), "busy outside: not given a hero worktree too");
		assert.throws(() => assign(hero, "milo-hart", cape), code("taken"), "one agent per work tree, outside too");
		assert.throws(() => assign(hero, "milo-hart", join(h.dir, "kb")), code("not-a-worktree"), "the main checkout, from a subdirectory");
		assert.throws(() => assign(hero, "milo-hart", h.b, { pr: "not a url" }), /pull request's URL/);
		assign(hero, "milo-hart", h.b, { pr });
		assert.throws(() => assign(hero, "milo-hart", dock), code("busy"), "busy in a hero worktree: not given an outside one");
		const d = assign(hero, "nell-wynn", dock);
		assert.deepEqual([d.repo, d.branch, d.pr], [null, "main", null], "no origin: no repo");
		// Assigned again: its feat and PR kept unless given; with no subagent of its running, its since is the new assignment's.
		const again = assign(hero, "ada-voss", cape);
		assert.deepEqual([again.pr, again.feat], [pr, FEAT]);
		assert.ok(Date.parse(again.since!) >= Date.parse(w.since!));
		// Its branch is read when listed.
		spawnSync("git", ["-C", cape, "switch", "-q", "-c", "work/next"]);
		const view = rosterView(hero);
		const ada = view.roster.find((r) => r.name === "ada-voss")!;
		assert.deepEqual([ada.busy, ada.worktree?.branch, ada.worktree?.repo, ada.worktree?.pr, ada.worktree?.external], [true, "work/next", "git@github.com:KnowBoss/nosedive-brij.git", pr, true]);
		assert.ok(ada.activeAt);
		const milo = view.roster.find((r) => r.name === "milo-hart")!;
		assert.deepEqual([milo.worktree?.path, milo.worktree?.pr, milo.worktree?.repo, milo.worktree?.external], [h.b, pr, null, false], "a hero worktree's PR is its own git config");
		assert.throws(() => fire(hero, "ada-voss"), code("busy"));
		assert.equal(release(hero, "ada-voss")!.path, cape);
		assert.equal(assignments(hero).some((a) => a.path === cape), false, "released: its record goes");
		assert.equal(release(hero, "ada-voss"), null, "idle: a no-op");
		// A clone that is gone stays listed until released.
		rmSync(dock, { recursive: true, force: true });
		assert.equal(rosterView(hero).roster.find((r) => r.name === "nell-wynn")!.busy, true);
		assert.equal(release(hero, "nell-wynn")!.path, dock);
		// An agents file katy can't read is never overwritten.
		writeFileSync(externalFile(hero), "{ not json");
		assert.throws(() => assign(hero, "nell-wynn", cape), code("bad-agents-file"));
		assert.equal(readFileSync(externalFile(hero), "utf8"), "{ not json");
	} finally {
		h.done();
	}
});

test("outside the hero, an agent needs no extensions.worktreeConfig", () => {
	const h = rosterHero(false);
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss]\n");
		const cape = outsideClone("main", "https://example.com/cape.git");
		assert.equal(assign(hero, "ada-voss", cape).repo, "https://example.com/cape.git");
		assert.equal(rosterView(hero).roster[0]!.busy, true);
	} finally {
		h.done();
	}
});

test("roster limit: hard unless the local config says soft", () => {
	assert.equal(rosterLimit(null), "hard");
	assert.equal(rosterLimit("katy:\n  subagents: [a-b]\n"), "hard");
	assert.equal(rosterLimit("katy:\n  subagents: [a-b]\n  subagents-limit: soft\n"), "soft");
	assert.equal(rosterLimit("katy: { subagents: [a-b], subagents-limit: 'soft' }\n"), "soft");
	assert.equal(rosterLimit("orchestrator: { subagents: [a-b], subagents-limit: soft }\n"), "hard", "the old key's limit is read only to migrate it");
	assert.equal(rosterLimit("orchestrator: { subagents: [a-b], subagents-limit: soft }\n", "orchestrator"), "soft");
});

test("a name katy's agent hooks hold is busy: katy:agents shows its subagent, flags it unplaced after 5 minutes with no worktree, status lists it; fire refuses it; release drops it", async () => {
	const h = rosterHero();
	try {
		const hero = findHero(h.dir, {});
		writeFileSync(configFile(hero), "katy:\n  subagents: [ada-voss, milo-hart, iris-quill]\n");
		const t0 = Date.now();
		const hold = (agent: string, agentId: string | null, at: number) => withStarted(hero, (value) => ({ value: { ...value, started: [...value.started, { agent, session: "s1", tool: `t-${agent}`, agentId, description: `${agent}'s task`, type: "general-purpose", since: new Date(at).toISOString() }] }, result: null }));
		hold("ada-voss", "a1", t0);
		hold("milo-hart", "a2", t0);
		assign(hero, "milo-hart", h.a);
		const view = (now: number) => Object.fromEntries(rosterView(hero, now).roster.map((r) => [r.name, [r.busy, r.started?.description ?? null, r.unplaced, r.worktree?.path ?? null]]));
		assert.deepEqual(view(t0 + 60_000), { "ada-voss": [true, "ada-voss's task", false, null], "milo-hart": [true, "milo-hart's task", false, h.a], "iris-quill": [false, null, false, null] });
		assert.deepEqual(view(t0 + 6 * 60_000)["ada-voss"], [true, "ada-voss's task", true, null], "over 5 minutes with no worktree: unplaced");
		assert.equal(view(t0 + 6 * 60_000)["milo-hart"]![2], false, "a worktree: placed");
		assert.deepEqual(unplaced(hero, t0 + 6 * 60_000).map((u) => u.name), ["ada-voss"]);
		const status = await runCommand("status", {}, { cwd: h.dir, now: () => t0 + 6 * 60_000 });
		assert.deepEqual((status.unplacedAgents as { name: string }[]).map((u) => u.name), ["ada-voss"]);
		assert.equal((await runCommand("status", {}, { cwd: h.dir, now: () => t0 + 60_000 })).unplacedAgents, undefined, "none: no key");
		assert.throws(() => fire(hero, "ada-voss"), (e: { code?: string }) => e.code === "busy");
		assert.throws(() => assign(hero, "iris-quill", h.a), (e: { code?: string }) => e.code === "taken");
		// A subagent asking for an approval is named by its agent_id.
		assert.equal(asker(hero, { connected: false } as never, { cwd: "/tmp", session: "s1", agentId: "a1" }).agent, "ada-voss");
		const done = await runCommand("agent", { name: "ada-voss", done: true }, { cwd: h.dir });
		assert.deepEqual([done.released, done.held], [null, true]);
		assert.deepEqual(started(hero).map((r) => r.agent), ["milo-hart"]);
		release(hero, "milo-hart");
		assert.deepEqual(started(hero), []);
		assert.equal(assignments(hero).find((a) => a.agent === "milo-hart"), undefined);
	} finally {
		h.done();
	}
});

test("started.json's lock: a dead owner's lock is taken at once, a live owner's waits, and only the owner releases it", () => {
	const hero = { local: tempDir("katy-local-") };
	const lock = `${startedFile(hero)}.lock`;
	mkdirSync(lock, { recursive: true });
	// A pid that isn't running.
	const dead = spawnSync("sh", ["-c", "echo $$"], { encoding: "utf8" }).stdout.trim();
	writeFileSync(join(lock, "owner"), `${dead} 1`);
	const t = Date.now();
	assert.equal(withStarted(hero, () => ({ result: "ran" })), "ran");
	assert.ok(Date.now() - t < 1_000, "taken at once");
	assert.equal(existsSync(lock), false, "released");
	// A live owner (this process, another token): the waiter takes it only once it is stale by age.
	mkdirSync(lock);
	writeFileSync(join(lock, "owner"), `${process.pid} other`);
	const t2 = Date.now();
	assert.equal(withStarted(hero, () => ({ result: "later" })), "later");
	assert.ok(Date.now() - t2 >= 2_500, "waited for it to go stale");
});

test("a bound hold whose subagent's transcript went quiet for an hour is gone (its stop never came)", () => {
	const hero = { local: tempDir("katy-local-") };
	const transcript = join(hero.local, "agent-a1.jsonl");
	writeFileSync(transcript, "{}\n");
	const old = new Date(Date.now() - IDLE_TTL - 60_000).toISOString();
	withStarted(hero, (value) => ({ value: { ...value, started: [{ agent: "ada-voss", session: "s1", tool: "t1", agentId: "a1", description: "x", type: "general-purpose", since: old, transcript }, { agent: "milo-hart", session: "s1", tool: "t2", agentId: "a2", description: "y", type: "general-purpose", since: old, transcript: join(hero.local, "gone.jsonl") }] }, result: null }));
	assert.deepEqual(started(hero).map((r) => r.agent), ["ada-voss"], "a written transcript keeps it");
});

test("refusedCalls reads only error results, from the transcript's tail", async () => {
	const { refusedCalls, TRANSCRIPT_TAIL } = await import("./hooks.ts");
	const dir = tempDir("katy-transcript-");
	const file = join(dir, "s.jsonl");
	const result = (id: string, error: boolean) => `${JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, ...(error ? { is_error: true } : {}), content: "x" }] } })}\n`;
	writeFileSync(file, result("old", true) + `${"x".repeat(TRANSCRIPT_TAIL)}\n` + result("ok", false) + result("denied", true));
	assert.deepEqual([...refusedCalls(file)], ["denied"], "an ok result isn't a refusal; one before the tail isn't read");
	assert.deepEqual([...refusedCalls(join(dir, "none.jsonl"))], []);
});

test("started.json: a write whose rename fails leaves no temp file behind", () => {
	const local = tempDir("katy-started-");
	const file = startedFile({ local });
	// A non-empty directory where the file goes: the rename over it fails, and not as busy.
	mkdirSync(join(file, "in-the-way"), { recursive: true });
	assert.throws(() => withStarted({ local }, (value) => ({ value: { ...value, started: [{ agent: "ada-voss", session: "s1", tool: "t1", agentId: null, description: "d", type: "general-purpose", since: new Date().toISOString() }] }, result: null })));
	assert.deepEqual(readdirSync(dirname(file)).filter((f) => f.endsWith(".tmp")), [], "the temp file was removed");
});

test("the waiting timeout: KATY.md's Waiting timeout, else 30 minutes; a wait ends with activity after it (after its stop, for a held subagent), else goes stale", () => {
	assert.equal(parseWaitTimeout(""), DEFAULT_WAIT_TIMEOUT);
	assert.equal(DEFAULT_WAIT_TIMEOUT, 30 * 60_000);
	assert.equal(parseWaitTimeout("- **Waiting timeout**: 45m\n"), 45 * 60_000);
	assert.equal(parseWaitTimeout("* waiting timeout = 1h 30m"), 90 * 60_000);
	assert.equal(parseWaitTimeout("- Waiting timeout: off"), DEFAULT_WAIT_TIMEOUT, "a wait always ends");
	assert.equal(parseWaitTimeout("- Waiting timeout: soon"), DEFAULT_WAIT_TIMEOUT);
	const since = Date.parse("2026-12-01T10:00:00Z");
	const iso = (ms: number) => new Date(ms).toISOString();
	const placed = { agent: "ada-voss", what: "CI", since: iso(since), by: "agent" as const, agentId: null, stoppedAt: null };
	assert.equal(waitState(placed, since + 60_000, DEFAULT_WAIT_TIMEOUT, since + WAIT_GRACE), "waiting", "within the grace: its own last writes");
	assert.equal(waitState(placed, since + 60_000, DEFAULT_WAIT_TIMEOUT, since + WAIT_GRACE + 1), "over");
	assert.equal(waitState(placed, since + DEFAULT_WAIT_TIMEOUT + 1, DEFAULT_WAIT_TIMEOUT, null), "stale");
	const held = { ...placed, agentId: "a1" };
	assert.equal(waitState(held, since + 60_000, DEFAULT_WAIT_TIMEOUT, since + 50_000), "waiting", "a held subagent still finishing its turn");
	const stopped = { ...held, stoppedAt: iso(since + 40_000) };
	assert.equal(waitState(stopped, since + 60_000, DEFAULT_WAIT_TIMEOUT, since + 50_000), "waiting");
	assert.equal(waitState(stopped, since + 90_000, DEFAULT_WAIT_TIMEOUT, since + 80_000), "over", "resumed");
	assert.equal(waitState(stopped, since + DEFAULT_WAIT_TIMEOUT + 1, DEFAULT_WAIT_TIMEOUT, since + 50_000), "stale");
});
