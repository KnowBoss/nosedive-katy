import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { callDigest, newSigner } from "./approvals.ts";
import { GRANT_TTL_MS, type Grant, grantRefusal, grantSpec, grantsDir, makeGrant, spendGrant, sweepGrants, unspentGrants } from "./grants.ts";
import { tempDir } from "./test-hero.ts";

const CWD = "/work/hero";
const PUSH = "git push origin HEAD:refs/heads/main";
const about = { session: "s1", question: "q1", option: "o1", by: "test-pilot" };
const call = (extra: Partial<{ command: string; cwd: string; session: string; tool: string }> = {}) => ({ tool: "Bash", command: PUSH, cwd: CWD, session: "s1", ...extra });

test("grantSpec: one exact command line in an absolute directory", () => {
	assert.deepEqual(grantSpec(PUSH, "/work/hero/"), { tool: "Bash", command: PUSH, cwd: "/work/hero" });
	assert.equal(grantSpec(` ${PUSH} `, CWD).command, ` ${PUSH} `, "kept byte for byte: the hook matches it exactly");
	for (const bad of ["", "   ", "git push\nrm -rf x", "a\u0000b", "x".repeat(2001)]) assert.throws(() => grantSpec(bad, CWD), /grant/i, JSON.stringify(bad.slice(0, 20)));
	assert.throws(() => grantSpec(PUSH, "relative/dir"), /absolute/);
});

test("a grant admits its exact call once; a replay, another command, directory or session, or an expired one doesn't", () => {
	const katy = tempDir("katy-grants-");
	const brij = newSigner();
	const now = Date.parse("2026-12-15T12:00:00Z");
	const grant = makeGrant(katy, grantSpec(PUSH, CWD), about, brij, now);
	assert.equal(grant.expiresAt, new Date(now + GRANT_TTL_MS).toISOString());
	// Anything but the exact call: no grant, and it stays unspent.
	for (const other of [call({ command: `${PUSH} --force` }), call({ command: `${PUSH} ` }), call({ cwd: "/work/other" }), call({ session: "s2" }), call({ tool: "Write" })]) {
		assert.equal(spendGrant(katy, other, brij.publicKey, now + 1000), null, JSON.stringify(other));
	}
	assert.equal(unspentGrants(katy).length, 1);
	// The exact call (a trailing slash on the directory is the same directory): allowed, once.
	assert.equal(spendGrant(katy, call({ cwd: `${CWD}/` }), brij.publicKey, now + 1000)?.id, grant.id);
	assert.equal(spendGrant(katy, call(), brij.publicKey, now + 2000), null, "a replay is refused: the grant is spent");
	assert.deepEqual(unspentGrants(katy), []);
	assert.ok(existsSync(join(grantsDir(katy), `${grant.id}.json.spent`)), "kept spent, for audit");
	// Expired: refused, and the sweep takes it out of the unspent ones.
	const late = makeGrant(katy, grantSpec(PUSH, CWD), about, brij, now);
	assert.equal(spendGrant(katy, call(), brij.publicKey, now + GRANT_TTL_MS), null);
	sweepGrants(katy, now + GRANT_TTL_MS);
	assert.deepEqual(unspentGrants(katy), []);
	assert.ok(existsSync(join(grantsDir(katy), `${late.id}.json.expired`)));
});

test("a forged, unsigned, edited or other-key grant admits nothing", () => {
	const katy = tempDir("katy-grants-");
	const brij = newSigner();
	const agent = newSigner();
	const now = Date.now();
	const file = (g: Grant) => join(grantsDir(katy), `${g.id}.json`);
	// Signed by another key (an agent's own): refused against brij's.
	makeGrant(katy, grantSpec(PUSH, CWD), about, agent, now);
	assert.equal(spendGrant(katy, call(), brij.publicKey, now), null);
	// Unsigned, or the signature cut.
	const unsigned = makeGrant(katy, grantSpec(PUSH, CWD), about, brij, now);
	writeFileSync(file(unsigned), JSON.stringify({ ...unsigned, sig: "" }));
	// Edited after signing: another command (digest and command changed together), a later expiry, another session.
	const edited = makeGrant(katy, grantSpec("git status", CWD), about, brij, now);
	assert.equal(grantRefusal({ ...edited, command: PUSH }, call(), brij.publicKey, now), "call", "its digest still names the command it was signed for");
	const original = JSON.parse(readFileSync(file(edited), "utf8")) as Grant;
	writeFileSync(file(edited), JSON.stringify({ ...original, command: PUSH, digest: callDigest("Bash", CWD, PUSH) }));
	assert.equal(grantRefusal({ ...original, command: PUSH, digest: callDigest("Bash", CWD, PUSH) }, call(), brij.publicKey, now), "signature");
	const longer = makeGrant(katy, grantSpec(PUSH, CWD), about, brij, now);
	writeFileSync(file(longer), JSON.stringify({ ...longer, expiresAt: new Date(now + GRANT_TTL_MS - 1).toISOString() }));
	const moved = makeGrant(katy, grantSpec(PUSH, CWD), { ...about, session: "s2" }, brij, now);
	writeFileSync(file(moved), JSON.stringify({ ...moved, session: "s1" }));
	assert.equal(spendGrant(katy, call(), brij.publicKey, now), null, "none of them admits the push");
	assert.equal(grantRefusal({ ...longer, expiresAt: new Date(now + GRANT_TTL_MS * 10).toISOString() }, call(), brij.publicKey, now), "expiry", "an expiry past the longest a grant lives is refused before its signature is read");
	assert.equal(unspentGrants(katy).length, 5, "and none was spent");
	// A file that isn't JSON, or names another id: skipped.
	writeFileSync(join(grantsDir(katy), "01a27a00-0000-7000-8000-000000000001.json"), "{ not json");
	const real = makeGrant(katy, grantSpec(PUSH, CWD), about, brij, now);
	writeFileSync(join(grantsDir(katy), "01a27a00-0000-7000-8000-000000000002.json"), JSON.stringify(real));
	assert.equal(spendGrant(katy, call(), brij.publicKey, now)?.id, real.id, "the real one still works, once");
	assert.equal(spendGrant(katy, call(), brij.publicKey, now), null, "its copy under another name is no second use");
});

test("concurrent hooks spend one grant once", async () => {
	const katy = tempDir("katy-grants-");
	const brij = newSigner();
	makeGrant(katy, grantSpec(PUSH, CWD), about, brij, Date.now());
	const grants = fileURLToPath(new URL("./grants.ts", import.meta.url));
	const script = `import { spendGrant } from ${JSON.stringify(grants)}; const [katy, pub] = JSON.parse(process.argv[1]); await new Promise((ok) => setTimeout(ok, Math.max(0, Number(process.argv[2]) - Date.now()))); process.stdout.write(spendGrant(katy, ${JSON.stringify(call())}, pub) ? "allow" : "none");`;
	const at = String(Date.now() + 1500);
	const runs = Array.from({ length: 8 }, () => new Promise<string>((ok, fail) => {
		const child = spawn(process.execPath, ["--input-type=module", "-e", script, JSON.stringify([katy, brij.publicKey]), at], { stdio: ["ignore", "pipe", "pipe"] });
		let out = "";
		let err = "";
		child.stdout.on("data", (chunk) => (out += chunk));
		child.stderr.on("data", (chunk) => (err += chunk));
		child.on("close", (code) => (code === 0 ? ok(out) : fail(new Error(err))));
	}));
	const results = await Promise.all(runs);
	assert.equal(results.filter((r) => r === "allow").length, 1, results.join(","));
	assert.equal(results.filter((r) => r === "none").length, 7);
	assert.deepEqual(readdirSync(grantsDir(katy)).filter((name) => name.endsWith(".spent")).length, 1);
});
