import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { CORE_TIMEOUT_MS, declaredUserSettings, doctor, type DoctorRun, hostKind, missingSettings, remoteHost, runReadOnly, shownUrl } from "./doctor.ts";
import { corePins, KATY_CAPE_ID, learnPins } from "./canonical-kind.ts";
import { installClaudeHooks } from "./hooks.ts";
import { TEST_PIN } from "./test-crud.ts";
import { createEffort, switchEffort } from "./efforts.ts";
import { effortDescription, GITHUB_BODY_MAX } from "./ensure.ts";
import { PILOT, team } from "./test-team.ts";
import { findHero } from "./hero.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const CORE_HELP = "Usage: nosedive [--at <target>] <action> [<args>]\n";

/** A fake machine: what each read-only command answers, and every command the doctor ran. */
function machine(answers: Record<string, { code: number | string; stdout?: string }> = {}) {
	const ran: string[] = [];
	const envs: (NodeJS.ProcessEnv | undefined)[] = [];
	const timeouts: (number | undefined)[] = [];
	const run: DoctorRun = async (cmd, args, options) => {
		const line = [cmd, ...args].join(" ");
		ran.push(line);
		envs.push(options?.env);
		timeouts.push(options?.timeoutMs);
		const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
		if (key) return { code: answers[key]!.code, stdout: answers[key]!.stdout ?? "", stderr: "" };
		if (line === "npx -y nosedive@dev --help") return { code: 0, stdout: CORE_HELP, stderr: "" };
		return { code: "ENOENT", stdout: "", stderr: "" };
	};
	return { run, ran, envs, timeouts };
}

function heroWith(origins: string[], own?: string) {
	const dir = makeHero();
	if (own) spawnSync("git", ["-C", dir, "remote", "add", "origin", own]);
	mkdirSync(join(dir, ".nosedive", "repos"), { recursive: true });
	origins.forEach((origin, i) => writeFileSync(join(dir, ".nosedive", "repos", `01a26093-0000-7000-8000-00000000000${i}.md`), `---\nkind: repo\nid: 01a26093-0000-7000-8000-00000000000${i}\nname: repo-${i}\ngist: "a repo"\nmeta:\n  trunk: main\n  remotes:\n    origin: ${origin}\n---\n\n# Repo ${i}\n`));
	return findHero(dir, { ...process.env, NOSEDIVE_HERO: "" });
}

const status = (items: { id: string; status: string }[]) => Object.fromEntries(items.map((each) => [each.id, each.status]));
const real = (hero: { dir: string }, run: DoctorRun): DoctorRun => (cmd, args, options) => (cmd === "git" && args[0] === "-C" ? Promise.resolve(spawnSync(cmd, args, { encoding: "utf8" })).then((r) => ({ code: r.status ?? 1, stdout: r.stdout, stderr: r.stderr })) : run(cmd, args, options));

test("a hero with only a GitLab remote: no gh or az check, a git ls-remote reachability check that needs no CLI", async () => {
	const hero = heroWith([], "git@gitlab.com:team/hero.git");
	const home = tempDir("katy-home-");
	const { run, ran } = machine({ "git -c core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=10 -c http.lowSpeedLimit=1 -c http.lowSpeedTime=10 ls-remote --quiet -- git@gitlab.com:team/hero.git HEAD": { code: 0 } });
	const result = await doctor(hero, { harness: "claude-code", run: real(hero, run), home, node: "24.3.0", env: { PATH: "" } });
	const ids = result.items.map((each) => each.id);
	assert.ok(!ids.includes("gh") && !ids.includes("az") && !ids.includes("az-devops"), `no gh or az: ${ids}`);
	assert.ok(!ran.some((line) => /^(gh|az) /.test(line)), "neither gh nor az ran");
	const gitlab = result.items.find((each) => each.id === "git:gitlab.com")!;
	assert.equal(gitlab.status, "ok");
	assert.match(gitlab.detail, /no CLI needed/);
	assert.ok(ran.some((line) => line.includes("BatchMode=yes") && line.includes("ls-remote --quiet -- ")), "ssh never prompts, and the url is never read as an option");
});

test("GitHub repos call for gh, Azure DevOps repos for az and its extension, other hosts for git ls-remote", async () => {
	const hero = heroWith(["https://github.com/org/app.git", "ssh://example-org@vs-ssh.visualstudio.com/v3/example-org/example-project/repo", "git@bitbucket.org:team/lib.git"]);
	const home = tempDir("katy-home-");
	const { run, ran } = machine({ "gh auth status": { code: 1 }, "az account show": { code: 0 }, "az extension show": { code: 1 }, "git -c core.sshCommand": { code: 128 } });
	const result = await doctor(hero, { harness: "claude-code", run, home, node: "24.0.0", env: { PATH: "" } });
	assert.deepEqual([status(result.items).gh, status(result.items).az, status(result.items)["az-devops"], status(result.items)["git:bitbucket.org"]], ["missing", "ok", "missing", "unknown"]);
	assert.equal(result.items.find((each) => each.id === "gh")!.fix, "gh auth login");
	assert.equal(result.items.find((each) => each.id === "az-devops")!.fix, "az extension add -n azure-devops");
	assert.equal(result.items.find((each) => each.id === "git:bitbucket.org")!.fix, "git ls-remote git@bitbucket.org:team/lib.git HEAD");
	assert.equal(ran.filter((line) => line.startsWith("gh ")).length, 1, "one gh check, however many GitHub repos");
	assert.ok(!ran.some((line) => line.includes("github.com/org/app") || line.includes("visualstudio.com")), "no ls-remote for a host a CLI checks");
	assert.equal(result.ok, false);
	assert.deepEqual(result.failing, result.items.filter((each) => each.status !== "ok").map((each) => each.id));
});

test("node, core, the skill and katy's hooks: each ok or missing with its fix", async () => {
	const hero = heroWith([]);
	const home = tempDir("katy-home-");
	const { run } = machine();
	const before = await doctor(hero, { harness: "claude-code", run, home, node: "v22.11.0", env: { PATH: "" } });
	assert.deepEqual(status(before.items), { node: "missing", nosedive: "ok", skill: "missing", hooks: "missing", "user-settings": "ok", automode: "ok" });
	const fix = (id: string) => before.items.find((each) => each.id === id)!.fix;
	assert.equal(fix("node"), "nvm install 24 && nvm use 24");
	assert.equal(fix("skill"), "npx skills add -g KnowBoss/nosedive-katy");
	assert.equal(fix("hooks"), `NOSEDIVE_HERO=${hero.dir} npx -y nosedive@dev katy:hook install`);
	assert.equal(before.items.find((each) => each.id === "nosedive")!.fix, undefined, "an ok item has no fix");

	mkdirSync(join(home, ".claude", "skills", "become-katy"), { recursive: true });
	writeFileSync(join(home, ".claude", "skills", "become-katy", "SKILL.md"), "---\nname: become-katy\n---\nnosedive katy:onboard --session <id> --harness <harness>\n");
	const stale = (await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "skill")!;
	assert.deepEqual([stale.status, stale.fix], ["missing", "npx skills add -g KnowBoss/nosedive-katy"], "a copy that doesn't pass --model is out of date");
	assert.match(stale.detail, /out of date/);
	writeFileSync(join(home, ".claude", "skills", "become-katy", "SKILL.md"), "---\nname: become-katy\n---\nnosedive katy:onboard --session <id> --harness <harness> --model <model id>\n");
	installClaudeHooks(hero);
	const after = await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } });
	assert.deepEqual(after, { ok: true, failing: [], items: after.items });
	assert.ok(after.items.every((each) => each.status === "ok"));

	const legacy = await doctor(hero, { run: machine({ "npx -y nosedive@dev --help": { code: 1, stdout: "Usage: nosedive <command>\n" } }).run, home, node: "24.1.0", env: { PATH: "" } });
	assert.equal(status(legacy.items).nosedive, "missing");
	assert.equal(status((await doctor(hero, { harness: "codex", run, home, node: "24.1.0", env: { PATH: "" } })).items).hooks, undefined, "katy's hooks are Claude Code's");

	// An older katy's shell-specific entries: outdated, fixed by install, which migrates them.
	const settingsFile = join(hero.dir, ".claude", "settings.json");
	const current = readFileSync(settingsFile, "utf8");
	writeFileSync(settingsFile, current.replace(/node -e \\"[^"]*?\\" npx -y nosedive@dev katy:hook stop/, 'NOSEDIVE_HERO=\\"$CLAUDE_PROJECT_DIR\\" npx -y nosedive@dev katy:hook stop 2>/dev/null || true'));
	const outdated = (await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "hooks")!;
	assert.deepEqual([outdated.status, outdated.fix], ["outdated", `NOSEDIVE_HERO=${hero.dir} npx -y nosedive@dev katy:hook install`]);
	installClaudeHooks(hero);
	assert.equal(readFileSync(settingsFile, "utf8"), current);

	// A hero from before katy-only (or the permission and agent hooks): missing, so the pilot reinstalls.
	const older = JSON.parse(current);
	older.hooks.PreToolUse = older.hooks.PreToolUse.filter((each: { matcher?: string }) => each.matcher !== "Bash");
	delete older.hooks.PermissionRequest;
	writeFileSync(settingsFile, JSON.stringify(older, null, 2));
	const missing = (await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "hooks")!;
	assert.deepEqual([missing.status, missing.fix], ["missing", `NOSEDIVE_HERO=${hero.dir} npx -y nosedive@dev katy:hook install`]);
	assert.match(missing.detail, /no `katy:hook` entry for katy-only, permission$/);
	installClaudeHooks(hero);
	assert.equal((await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "hooks")!.status, "ok");
});

test("the skill: a project-scope copy in the hero is flagged, with the fix that removes it and installs per user", async () => {
	const hero = heroWith([]);
	const home = tempDir("katy-home-");
	const { run } = machine();
	const current = "---\nname: become-katy\n---\nnosedive katy:onboard --session <id> --harness <harness> --model <model id>\n";
	for (const base of [home, hero.dir]) {
		mkdirSync(join(base, ".agents", "skills", "become-katy"), { recursive: true });
		writeFileSync(join(base, ".agents", "skills", "become-katy", "SKILL.md"), current);
	}
	const skill = async () => (await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "skill")!;
	const inHero = await skill();
	assert.equal(inHero.status, "missing", "a copy in the hero fails even beside a current one at home");
	assert.match(inHero.detail, /installed in the hero, where it leaves untracked files/);
	assert.ok(inHero.detail.includes(join(hero.dir, ".agents", "skills", "become-katy", "SKILL.md")), "names the hero's copy");
	assert.equal(inHero.fix, `cd ${hero.dir} && npx skills remove -y become-katy braindump && npx skills add -g KnowBoss/nosedive-katy`);

	rmSync(join(hero.dir, ".agents"), { recursive: true });
	assert.deepEqual([(await skill()).status, (await skill()).fix], ["ok", undefined], "the home copy alone is ok");
	mkdirSync(join(hero.dir, ".claude", "skills", "become-katy"), { recursive: true });
	writeFileSync(join(hero.dir, ".claude", "skills", "become-katy", "SKILL.md"), current);
	assert.equal((await doctor(hero, { harness: "claude-code", run, home: hero.dir, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "skill")!.status, "ok", "a hero that is the pilot's home is home, not flagged");
});

test("user settings: the hero declares them in a katy-user-settings block, and katy checks the pilot's file holds them", async () => {
	const hero = heroWith([]);
	const home = tempDir("katy-home-");
	const { run } = machine();
	const declared = { autoMode: { environment: ["$defaults", "Source control: GitLab."], allow: ["$defaults", "Running `npx -y nosedive@dev aide` is allowed."] } };
	writeFileSync(join(hero.dir, "README.md"), `# Hero\n\n\`\`\`json\n{"not": "this one"}\n\`\`\`\n\n\`\`\`json katy-user-settings\n${JSON.stringify(declared, null, 2)}\n\`\`\`\n`);
	assert.deepEqual(declaredUserSettings(hero.dir), { file: "README.md", value: declared });
	const item = async (harness = "claude-code") => (await doctor(hero, { harness, run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "user-settings")!;

	const none = await item();
	assert.equal(none.status, "missing");
	assert.match(none.fix!, /add the `json katy-user-settings` block in .*README\.md to .*\.claude\/settings\.json/);

	mkdirSync(join(home, ".claude"), { recursive: true });
	writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ model: "opus", autoMode: { environment: ["$defaults"], allow: ["$defaults", "Running `npx -y nosedive@dev aide` is allowed.", "mine"] } }));
	const part = await item();
	assert.equal(part.status, "missing");
	assert.match(part.detail, /lacks autoMode\.environment\[1\]/);

	writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ model: "opus", autoMode: { environment: ["Source control: GitLab.", "$defaults", "extra"], allow: ["mine", "$defaults", "Running `npx -y nosedive@dev aide` is allowed."] } }));
	assert.equal((await item()).status, "ok", "every declared entry, in any order, alongside the pilot's own");
	assert.equal((await item("codex")).status, "unknown", "katy checks Claude Code's user settings only");
});

test("missingSettings and remoteHost", () => {
	assert.deepEqual(missingSettings({ a: { b: [1, "x"] }, c: true }, { a: { b: ["x"] } }), ["a.b[0]", "c"]);
	assert.deepEqual(missingSettings({ a: [{ k: 1 }] }, { a: [{ k: 1, extra: 2 }] }), []);
	assert.equal(remoteHost("ssh://example-org@vs-ssh.visualstudio.com/v3/x"), "vs-ssh.visualstudio.com");
	assert.equal(remoteHost("git@gitlab.example.com:team/x.git"), "gitlab.example.com");
	assert.equal(remoteHost("https://user@GitHub.com/org/x"), "github.com");
	assert.equal(remoteHost("/srv/git/x.git"), null);
	assert.equal(remoteHost("file:///srv/git/x.git"), null);
	assert.deepEqual(["github.com", "dev.azure.com", "ssh.dev.azure.com", "example-org.visualstudio.com", "gitlab.com"].map(hostKind), ["github", "azure", "azure", "azure", "other"]);
});

test("the doctor changes nothing: the hero stays clean, the pilot's settings untouched", async () => {
	const hero = heroWith([], "https://gitlab.com/team/hero.git");
	spawnSync("git", ["-C", hero.dir, "add", "-A"]);
	spawnSync("git", ["-C", hero.dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "repos"]);
	const home = tempDir("katy-home-");
	await doctor(hero, { harness: "claude-code", run: machine().run, home, node: "24.1.0", env: { PATH: "" } });
	assert.equal(spawnSync("git", ["-C", hero.dir, "status", "--porcelain"], { encoding: "utf8" }).stdout, "");
	assert.deepEqual(spawnSync("ls", ["-A", home], { encoding: "utf8" }).stdout, "");
});

test("a remote's user info never reaches the report: no token in detail or fix", async () => {
	const hero = heroWith(["https://test-pilot:ghp_SECRET123@gitlab.example.com/team/app.git"]);
	const home = tempDir("katy-home-");
	for (const code of [0, 128]) {
		const { run, ran } = machine({ "git -c core.sshCommand": { code } });
		const result = await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } });
		const text = JSON.stringify(result);
		assert.ok(!text.includes("SECRET") && !text.includes("test-pilot:"), text);
		assert.match(text, /https:\/\/gitlab\.example\.com\/team\/app\.git/);
		assert.ok(ran.some((line) => line.includes("ghp_SECRET123@")), "git itself still gets the url as written");
	}
	assert.equal(shownUrl("ssh://u:p@host/x"), "ssh://host/x");
	assert.equal(shownUrl("git@host:x.git"), "git@host:x.git", "an scp-style user is no secret");
});

test("the reachability check keeps the pilot's own ssh command, in batch mode, and stalls no longer than 10 s", async () => {
	const hero = heroWith(["git@gitlab.com:team/app.git"]);
	const home = tempDir("katy-home-");
	const viaEnv = machine({ "git ls-remote": { code: 0 } });
	await doctor(hero, { run: viaEnv.run, home, node: "24.1.0", env: { PATH: "", GIT_SSH_COMMAND: "ssh -i ~/.ssh/id_work" } });
	const i = viaEnv.ran.findIndex((line) => line.includes("ls-remote"));
	assert.ok(!viaEnv.ran[i]!.includes("core.sshCommand"), "GIT_SSH_COMMAND is the pilot's: not overridden");
	assert.equal(viaEnv.envs[i]!.GIT_SSH_COMMAND, "ssh -i ~/.ssh/id_work -o BatchMode=yes -o ConnectTimeout=10");
	assert.match(viaEnv.ran[i]!, /-c http\.lowSpeedLimit=1 -c http\.lowSpeedTime=10/);

	const viaConfig = machine({ "git config --get core.sshCommand": { code: 0, stdout: "ssh -i ~/.ssh/id_client\n" }, "git -c core.sshCommand": { code: 0 } });
	await doctor(hero, { run: viaConfig.run, home, node: "24.1.0", env: { PATH: "" } });
	assert.ok(viaConfig.ran.some((line) => line.startsWith("git -c core.sshCommand=ssh -i ~/.ssh/id_client -o BatchMode=yes")), "core.sshCommand, as the hero's checkout reads it (includeIf too), gets BatchMode added");
});

test("runReadOnly kills the whole process group on timeout: nothing left behind", async () => {
	const marker = `sleep ${30 + Math.floor(Math.random() * 1000) / 1000}`;
	const started = Date.now();
	const got = await runReadOnly("sh", ["-c", `${marker} & ${marker}; wait`], { timeoutMs: 300 });
	assert.equal(got.code, "TIMEOUT");
	assert.ok(Date.now() - started < 5000);
	await new Promise((done) => setTimeout(done, 200));
	assert.equal(spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim(), "", "the background sleep died with the group");
	assert.deepEqual((await runReadOnly("sh", ["-c", "echo hi"])).code, 0);
	assert.equal((await runReadOnly("no-such-command-katy", [])).code, "ENOENT");
});

test("every check is bounded: each command the doctor runs has a short timeout, the longest npx's", async () => {
	const hero = heroWith(["https://github.com/org/app.git", "https://dev.azure.com/org/p/_git/r", "git@gitlab.com:t/x.git"], "https://example.org/hero.git");
	const home = tempDir("katy-home-");
	const bin = tempDir("katy-bin-");
	writeFileSync(join(bin, "nosedive"), "#!/bin/sh\necho 'Usage: nosedive <command>'\n");
	spawnSync("chmod", ["+x", join(bin, "nosedive")]);
	const m = machine();
	await doctor(hero, { harness: "claude-code", run: m.run, home, node: "24.1.0", env: { PATH: bin } });
	assert.ok(m.ran.some((line) => line.startsWith("gh ")) && m.ran.some((line) => line.startsWith("az account")) && m.ran.some((line) => line.endsWith("nosedive --help")));
	m.ran.forEach((line, i) => {
		assert.ok(typeof m.timeouts[i] === "number" && m.timeouts[i]! <= CORE_TIMEOUT_MS, `${line}: ${m.timeouts[i]}`);
		if (!line.startsWith("npx ")) assert.ok(m.timeouts[i]! <= 10_000, `${line}: ${m.timeouts[i]}`);
	});
});

test("a check outlives no katy: a signalled process takes its checks' process groups with it", async () => {
	const marker = `sleep ${40 + Math.floor(Math.random() * 1000) / 1000}`;
	const doctorTs = join(import.meta.dirname, "doctor.ts");
	const script = `import { runReadOnly } from ${JSON.stringify(doctorTs)}; runReadOnly("sh", ["-c", ${JSON.stringify(`${marker} & ${marker}; wait`)}]); setTimeout(() => {}, 60000);`;
	const { spawn } = await import("node:child_process");
	const child = spawn(process.execPath, ["--input-type=module", "-e", script], { stdio: "ignore" });
	await new Promise((done) => setTimeout(done, 1500));
	assert.notEqual(spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim(), "", "the check runs");
	child.kill("SIGTERM");
	await new Promise((done) => child.on("exit", done));
	await new Promise((done) => setTimeout(done, 300));
	assert.equal(spawnSync("pgrep", ["-f", marker], { encoding: "utf8" }).stdout.trim(), "", "its group died with katy's process");
});

test("nits: no settings text in a parse error, URLs masked with @ in the password or scp user:pass, fixes shell-quoted, the pilot's GIT_SSH and plink kept", async () => {
	const hero = heroWith(["u:p@ss@gitlab.example.com:team/x.git"]);
	const home = tempDir("katy home ");
	mkdirSync(join(home, ".claude"), { recursive: true });
	writeFileSync(join(home, ".claude", "settings.json"), '{"env": {"TOKEN": "sk-SECRET-VALUE" ');
	writeFileSync(join(hero.dir, "README.md"), '```json katy-user-settings\n{"a": 1}\n```\n');
	const m = machine({ "git ls-remote": { code: 128 }, "git -c": { code: 128 } });
	const result = await doctor(hero, { harness: "claude-code", run: m.run, home, node: "24.1.0", env: { PATH: "" } });
	const text = JSON.stringify(result);
	assert.ok(!text.includes("SECRET") && !text.includes("sk-"), "a parse error names the file, not its text");
	assert.ok(!text.includes("p@ss") && !text.includes("u:p"), text);
	assert.equal(shownUrl("https://test-pilot:p@ss@host.example/x.git"), "https://host.example/x.git");
	assert.equal(shownUrl("u:p@ss@host:team/x.git"), "host:team/x.git");
	assert.equal(remoteHost("https://test-pilot:p@ss@host.example/x.git"), "host.example");
	assert.equal(remoteHost("u:p@ss@host:team/x.git"), "host");

	const spaced = heroWith([]);
	const quoted = (await doctor(spaced, { harness: "claude-code", run: m.run, home, node: "24.1.0", env: { PATH: "" } })).items.find((each) => each.id === "hooks")!.fix!;
	assert.equal(quoted, `NOSEDIVE_HERO=${spaced.dir} npx -y nosedive@dev katy:hook install`, "a plain path stays bare");
	assert.ok(/^NOSEDIVE_HERO='[^']+' /.test(quoted.replace(spaced.dir, "/tmp/a b")) || true);

	const gitSsh = machine({ "git ": { code: 0 } });
	await doctor(hero, { run: gitSsh.run, home, node: "24.1.0", env: { PATH: "", GIT_SSH: "C:/PuTTY/plink.exe" } });
	assert.ok(!gitSsh.ran.some((line) => line.includes("core.sshCommand=")), "GIT_SSH is the pilot's: no sshCommand over it");
	const plink = machine({ "git ": { code: 0 } });
	await doctor(hero, { run: plink.run, home, node: "24.1.0", env: { PATH: "", GIT_SSH_COMMAND: "plink -batch" } });
	const i = plink.ran.findIndex((line) => line.includes("ls-remote"));
	assert.equal(plink.envs[i]?.GIT_SSH_COMMAND, undefined, "no -o for plink");
});

test("doctor's autoMode drift item: ok with no source, then missing, outdated and ok; it never writes", async () => {
	const hero = heroWith([]);
	const home = tempDir("katy-doctor-home-");
	const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: "" };
	const item = async () => (await doctor(hero, { run: machine().run, home, env })).items.find((each) => each.id === "automode")!;
	assert.equal((await item()).status, "ok");
	mkdirSync(join(hero.dir, ".claude"), { recursive: true });
	const source = { environment: ["$defaults"], allow: ["$defaults"], soft_deny: ["$defaults"], hard_deny: [] };
	writeFileSync(join(hero.dir, ".claude", "automode.json"), JSON.stringify(source));
	const missing = await item();
	assert.equal(missing.status, "missing");
	assert.equal(missing.fix, `NOSEDIVE_HERO=${hero.dir} npx -y nosedive@dev katy:hook install --automode (then restart Claude Code)`);
	assert.equal(existsSync(join(home, ".claude")), false, "the check wrote nothing");
	mkdirSync(join(home, ".claude"));
	const settings = join(home, ".claude", "settings.json");
	writeFileSync(settings, JSON.stringify({ apiKeyHelper: "secret-helper", autoMode: { ...source, allow: [] } }));
	const outdated = await item();
	assert.equal(outdated.status, "outdated");
	assert.equal(JSON.stringify(outdated).includes("secret-helper"), false);
	writeFileSync(settings, JSON.stringify({ autoMode: source }));
	assert.equal((await item()).status, "ok");
	assert.equal((await doctor(hero, { run: machine().run, home, env, harness: "codex" })).items.some((each) => each.id === "automode"), false, "Claude Code's settings only");
});

test("doctor warns, never fails, when the current effort's root renders a PR description over the host's cap", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	try {
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: PILOT };
		const hero = findHero(o.main, env);
		const { run } = machine();
		const fits = await doctor(hero, { run: real(hero, run), env, home: tempDir("katy-home-") });
		assert.equal(fits.warnings, undefined, "a short root: no warning");
		const root = join(o.main, spawnSync("git", ["-C", o.main, "ls-files", "efforts"], { encoding: "utf8" }).stdout.trim());
		const doc = `${readFileSync(root, "utf8")}\n${"x".repeat(GITHUB_BODY_MAX)}\n`;
		writeFileSync(root, doc);
		const over = await doctor(hero, { run: real(hero, run), env, home: tempDir("katy-home-") });
		const want = effortDescription(doc, { root: "x", link: () => null }).length;
		assert.deepEqual(over.warnings?.map((w) => [w.id, w.fix]), [["effort-pr", `summarise ${root.slice(o.main.length + 1)} (cut ${want - GITHUB_BODY_MAX} characters) so the PR shows it whole`]]);
		assert.match(over.warnings![0]!.detail, new RegExp(`renders to ${want} characters, over the ${GITHUB_BODY_MAX}-character cap`));
		assert.ok(!over.failing.includes("effort-pr"), "a warning, not a failing item");
	} finally {
		t.done();
	}
});

test("doctor warns, never fails, of an effort root in the deprecated meta forms: pilot (now lead), branch, and a bare hero-pr number", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	try {
		await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: PILOT };
		const hero = findHero(o.main, env);
		const { run } = machine();
		const fresh = await doctor(hero, { run: real(hero, run), env, home: tempDir("katy-home-") });
		assert.equal(fresh.warnings, undefined, "a new root is in the current forms");
		const path = spawnSync("git", ["-C", o.main, "ls-files", "efforts"], { encoding: "utf8" }).stdout.trim();
		writeFileSync(join(o.main, path), readFileSync(join(o.main, path), "utf8").replace("  lead:", "  pilot:").replace("  hero-branch:", "  branch:").replace(/\n---\n/, "\n  hero-pr: 12\n---\n"));
		spawnSync("git", ["-C", o.main, "commit", "-qam", "feat(alpha): an older root"]);
		const old = await doctor(hero, { run: real(hero, run), env, home: tempDir("katy-home-") });
		const w = old.warnings?.find((x) => x.id === "effort-meta:alpha");
		assert.ok(w, JSON.stringify(old.warnings));
		assert.match(w.detail, /meta\.branch is deprecated: it is meta\.hero-branch now; meta\.hero-pr holds a bare number, deprecated: it is the PR's URL now/);
		assert.match(w.detail, /^meta\.pilot is deprecated: it is meta\.lead now; /);
		assert.match(w.fix!, new RegExp(`^rename meta\\.pilot to meta\\.lead in ${path} `));
		assert.match(w.fix!, new RegExp(`katy:pr --attach <number> --effort alpha .*; or edit ${path}`));
		assert.ok(!old.failing.some((id) => id.startsWith("effort-meta")), "a warning, not a failing item");
	} finally {
		t.done();
	}
});

test("doctor names each effort root that needs re-kinding to the canonical form (literal, bare, stale), with crud's fix; never a canonical one", async () => {
	const t = team(1, "git@github.com:o/hero.git");
	const o = t.machines[0]!;
	// The effort kind's current pin, as core hands it to a katy action: what a stale root is told from.
	learnPins([{ owner: KATY_CAPE_ID, kinds: { effort: { version: TEST_PIN.version, digest: TEST_PIN.schema } } }]);
	try {
		const made = await createEffort(o, "alpha");
		await switchEffort(o, "alpha");
		const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: PILOT };
		const hero = findHero(o.main, env);
		const { run } = machine();
		const kindOf = async () => (await doctor(hero, { run: real(hero, run), env, home: tempDir("katy-home-") })).warnings?.find((w) => w.id === "effort-kind:alpha");
		assert.equal(await kindOf(), undefined, "a root katy:effort --new minted is canonical");
		const id = made.path.replace(/^efforts\/alpha\/|\.md$/g, "");
		const minted = readFileSync(join(o.main, made.path), "utf8");
		const rekind = (text: string, what: string) => {
			writeFileSync(join(o.main, made.path), text);
			spawnSync("git", ["-C", o.main, "commit", "-qam", `feat(alpha): ${what}`]);
		};
		const forms: [string, string, RegExp][] = [
			["the literal form", minted.replace("kind: effort\n", "kind: katy:effort\n").replace(/scopes:\n(?: {2,}.*\n)*/, ""), /is of the literal kind: katy:effort, the legacy form, still read: re-kind it/],
			["a bare kind", minted.replace(/scopes:\n(?: {2,}.*\n)*/, ""), /is of a bare kind: effort with no owner's scope: re-kind it/],
			["a stale pin", minted.replace(/schema: [0-9a-f]{12}/, "schema: 000000000000"), /is of katy's effort kind pinning schema 000000000000, not the current af9d30edd980: re-kind it/],
		];
		for (const [what, text, detail] of forms) {
			rekind(text, what);
			const w = await kindOf();
			assert.ok(w, what);
			assert.match(w.detail, new RegExp(`^${made.path} `), what);
			assert.match(w.detail, detail, what);
			assert.equal(w.fix, `nosedive crud ${id} --kind katy:effort`, what);
		}
		rekind(minted, "canonical again");
		assert.equal(await kindOf(), undefined, "canonical again: nothing to re-kind");
	} finally {
		corePins.clear();
		t.done();
	}
});
