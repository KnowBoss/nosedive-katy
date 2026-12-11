import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runCommand } from "./commands.ts";
import { makeHero, tempDir } from "./test-hero.ts";

// Goal katy-session-secret, part two: sign-off commits on refs/nosedive/pilot/<pilot>/signatures are signed with the
// pilot's own SSH key, as their git config already says, and `katy:signoff <digest> --verify` checks the signature against
// the hero's .nosedive/allowed_signers. Test keys only, made here in temp dirs; this process's git config is a temp file.

const gitconfig = join(tempDir("katy-gitconfig-"), "config");
writeFileSync(gitconfig, "[user]\n\tname = t\n\temail = t@example.com\n");
process.env.GIT_CONFIG_GLOBAL = gitconfig;
process.env.GIT_CONFIG_NOSYSTEM = "1";

const sh = (dir: string, ...args: string[]) => {
	const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	return r.stdout.trim();
};
const run = (dir: string, command: string, params: Record<string, unknown> = {}) => runCommand(command, params, { cwd: dir }) as Promise<Record<string, any>>;

/** A throwaway SSH key pair (no passphrase): its private key's path and its public key. */
function testKey(name: string): { path: string; pub: string } {
	const dir = tempDir("katy-key-");
	const path = join(dir, name);
	const r = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", `${name}@test`, "-f", path], { encoding: "utf8" });
	assert.equal(r.status, 0, r.stderr);
	return { path, pub: readFileSync(`${path}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ") };
}

/** A hero pushed to a bare origin, pilot test-pilot, one pilot rule to resolve; its git config set up for signing with `key`. */
function hero(key?: { path: string }) {
	const remote = tempDir("katy-sigs-remote-");
	sh(remote, "init", "-q", "--bare", "-b", "main");
	const dir = makeHero();
	sh(dir, "remote", "add", "origin", remote);
	sh(dir, "push", "-q", "origin", "main");
	appendFileSync(join(dir, ".nosedive", "local", "config.yaml"), "katy:\n  state-pilot: test-pilot\n");
	writeFileSync(join(dir, "KATY.md"), "- **Tone**: be friendly.\n");
	writeFileSync(join(dir, ".nosedive", "local", "KATY.md"), "- **Tone**: dry.\n");
	// The pilot's own setup, as they'd have it: katy reads it, never writes it.
	if (key) {
		sh(dir, "config", "gpg.format", "ssh");
		sh(dir, "config", "user.signingkey", key.path);
	}
	return { dir, remote };
}
async function signOff(dir: string) {
	await run(dir, "connect", { session: "s1", harness: "codex" });
	const ids = (await run(dir, "onboard", { session: "s1" })).katyRules.conflicts.map((c: any) => c.id);
	return run(dir, "rules", { session: "s1", ids });
}
const allow = (dir: string, line: string) => {
	mkdirSync(join(dir, ".nosedive"), { recursive: true });
	appendFileSync(join(dir, ".nosedive", "allowed_signers"), `${line}\n`);
};

test("with the pilot's SSH key set up, the sign-off commit is signed, and --verify checks it against the hero's allowed signers", async () => {
	const key = testKey("test-pilot");
	const { dir, remote } = hero(key);
	const config = readFileSync(join(dir, ".git", "config"), "utf8");
	const signed = await signOff(dir);
	assert.deepEqual([signed.signature.pushed, signed.signature.signed], [true, true], JSON.stringify(signed.signature));
	assert.match(sh(remote, "cat-file", "commit", signed.signature.commit), /^gpgsig -----BEGIN SSH SIGNATURE-----/m);
	assert.equal(readFileSync(join(dir, ".git", "config"), "utf8"), config, "katy changed no git config");
	const digest = signed.signoff.digest;
	// No allowed signers yet: signed, not verified, and the line the pilot adds (their own public key) is printed.
	const before = await run(dir, "signoff", { digest, verify: true });
	assert.deepEqual([before.signature.verified, before.signature.ssh.signed, before.signature.ssh.verified], [true, true, false]);
	assert.equal(before.signature.ssh.add, `test-pilot namespaces="git" ${key.pub}`);
	// The pilot adds that line to the hero's file: verified, signer test-pilot.
	allow(dir, before.signature.ssh.add);
	const after = await run(dir, "signoff", { digest, verify: true });
	assert.deepEqual([after.signature.ssh.signed, after.signature.ssh.verified, after.signature.ssh.signer], [true, true, "test-pilot"]);
	// Without --verify, the answer is as before: no ssh check.
	assert.equal((await run(dir, "signoff", { digest })).signature.ssh, undefined);
});

test("a key the hero lists for another pilot, or doesn't list, doesn't verify a sign-off", async () => {
	const key = testKey("mallory");
	const { dir } = hero(key);
	const signed = await signOff(dir);
	assert.equal(signed.signature.signed, true);
	allow(dir, `mallory namespaces="git" ${key.pub}`);
	const check = await run(dir, "signoff", { digest: signed.signoff.digest, verify: true });
	assert.deepEqual([check.signature.ssh.signed, check.signature.ssh.verified], [true, false]);
	assert.match(check.signature.ssh.why, /signed by mallory, not the pilot the sign-off names \(test-pilot\)/);
});

test("with no SSH key set up, the sign-off still works, unsigned, and says so; katy makes no key and changes no config", async () => {
	const { dir } = hero();
	const config = readFileSync(join(dir, ".git", "config"), "utf8");
	const signed = await signOff(dir);
	assert.deepEqual([signed.signature.pushed, signed.signature.signed], [true, false]);
	assert.match(signed.signature.unsigned, /no gpg\.format, not ssh/);
	assert.equal(readFileSync(join(dir, ".git", "config"), "utf8"), config);
	const check = await run(dir, "signoff", { digest: signed.signoff.digest, verify: true });
	assert.deepEqual([check.signature.verified, check.signature.ssh.signed, check.signature.ssh.verified], [true, false, false]);
	assert.match(check.signature.ssh.why, /^unsigned/);
});

test("a key that can't sign without a passphrase never prompts: the sign-off goes unsigned and says why", async () => {
	const dir = tempDir("katy-key-");
	const path = join(dir, "locked");
	assert.equal(spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "a passphrase", "-f", path]).status, 0);
	const { dir: heroDir } = hero({ path });
	const signed = await signOff(heroDir);
	assert.deepEqual([signed.signature.pushed, signed.signature.signed], [true, false]);
	assert.match(signed.signature.unsigned, /signing with the pilot's key failed/);
});
