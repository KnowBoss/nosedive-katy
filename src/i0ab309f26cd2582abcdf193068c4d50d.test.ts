import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { readSessionKey } from "../lib/katy/hooks.ts";
import { makeHero, runHook, tempDir } from "../lib/katy/test-hero.ts";
import { i0ab309f26cd2582abcdf193068c4d50d as sessionKey } from "./i0ab309f26cd2582abcdf193068c4d50d.ts";

test("hook session-key", async () => {
	const hero = makeHero();
	const envFile = join(tempDir("katy-env-"), "sessionstart-hook-0.sh");
	writeFileSync(envFile, "");
	const was = process.env.CLAUDE_ENV_FILE;
	process.env.CLAUDE_ENV_FILE = envFile;
	try {
		const transcript = join(hero, "t.jsonl");
		const input = JSON.stringify({ session_id: "s1", transcript_path: transcript, source: "startup" });
		assert.deepEqual(await runHook(sessionKey, hero, input), [], "prints nothing: the key never reaches the transcript");
		const key = readSessionKey(process.env, "s1", transcript)!;
		assert.ok(key && key.length >= 32);
		assert.equal(readFileSync(envFile, "utf8"), `export KATY_SECRET='${key}'\n`);
		// A compaction (or a resume) of the same session gets the same key, exported once.
		assert.deepEqual(await runHook(sessionKey, hero, JSON.stringify({ session_id: "s1", transcript_path: transcript, source: "compact" })), []);
		assert.equal(readFileSync(envFile, "utf8"), `export KATY_SECRET='${key}'\n`);
		// The slot is the user's alone, outside the hero; another session (or the same id with another transcript) gets its own.
		const slots = join(process.env.NOSEDIVE_USER_DIR!, "katy", "session-keys");
		assert.equal(statSync(slots).mode & 0o777, 0o700);
		assert.notEqual(readSessionKey(process.env, "s1", join(hero, "other.jsonl")), key);
		assert.deepEqual(await runHook(sessionKey, hero, "not json"), []);
		// A slot holding anything katy didn't mint (planted to inject into the environment file) is never exported.
		const planted = join(hero, "planted.jsonl");
		await runHook(sessionKey, hero, JSON.stringify({ session_id: "s9", transcript_path: planted }));
		const slot = readdirSync(slots).map((name) => join(slots, name)).find((path) => readFileSync(path, "utf8").trim() === readSessionKey(process.env, "s9", planted));
		writeFileSync(slot!, "AAAA; touch PWNED\nexport EVIL=1\n");
		const before = readFileSync(envFile, "utf8");
		await runHook(sessionKey, hero, JSON.stringify({ session_id: "s9", transcript_path: planted }));
		assert.equal(readFileSync(envFile, "utf8"), before);
		assert.equal(readSessionKey(process.env, "s9", planted), null);
	} finally {
		if (was === undefined) delete process.env.CLAUDE_ENV_FILE;
		else process.env.CLAUDE_ENV_FILE = was;
	}
});
