import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { declaredUserSettings, doctor, type DoctorRun, hostKind, missingSettings, remoteHost } from "./doctor.ts";
import { installClaudeHooks } from "./hooks.ts";
import { findHero } from "./hero.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const CORE_HELP = "Usage: nosedive [--at <target>] <action> [<args>]\n";

/** A fake machine: what each read-only command answers, and every command the doctor ran. */
function machine(answers: Record<string, { code: number | string; stdout?: string }> = {}) {
	const ran: string[] = [];
	const run: DoctorRun = async (cmd, args) => {
		const line = [cmd, ...args].join(" ");
		ran.push(line);
		const key = Object.keys(answers).find((prefix) => line.startsWith(prefix));
		if (key) return { code: answers[key]!.code, stdout: answers[key]!.stdout ?? "", stderr: "" };
		if (line === "npx -y nosedive@dev --help") return { code: 0, stdout: CORE_HELP, stderr: "" };
		return { code: "ENOENT", stdout: "", stderr: "" };
	};
	return { run, ran };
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
	const { run, ran } = machine({ "git -c core.sshCommand=ssh -o BatchMode=yes -o ConnectTimeout=15 ls-remote --quiet -- git@gitlab.com:team/hero.git HEAD": { code: 0 } });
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
	const hero = heroWith(["https://github.com/org/app.git", "ssh://ablcode@vs-ssh.visualstudio.com/v3/ablcode/Lucid/repo", "git@bitbucket.org:team/lib.git"]);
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
	assert.deepEqual(status(before.items), { node: "missing", nosedive: "ok", skill: "missing", hooks: "missing", "user-settings": "ok" });
	const fix = (id: string) => before.items.find((each) => each.id === id)!.fix;
	assert.equal(fix("node"), "nvm install 24 && nvm use 24");
	assert.equal(fix("skill"), "npx skills add KnowBoss/nosedive-katy");
	assert.equal(fix("hooks"), `NOSEDIVE_HERO=${hero.dir} npx -y nosedive@dev katy:hook install`);
	assert.equal(before.items.find((each) => each.id === "nosedive")!.fix, undefined, "an ok item has no fix");

	mkdirSync(join(home, ".claude", "skills", "become-katy"), { recursive: true });
	writeFileSync(join(home, ".claude", "skills", "become-katy", "SKILL.md"), "---\nname: become-katy\n---\n");
	installClaudeHooks(hero);
	const after = await doctor(hero, { harness: "claude-code", run, home, node: "24.1.0", env: { PATH: "" } });
	assert.deepEqual(after, { ok: true, failing: [], items: after.items });
	assert.ok(after.items.every((each) => each.status === "ok"));

	const legacy = await doctor(hero, { run: machine({ "npx -y nosedive@dev --help": { code: 1, stdout: "Usage: nosedive <command>\n" } }).run, home, node: "24.1.0", env: { PATH: "" } });
	assert.equal(status(legacy.items).nosedive, "missing");
	assert.equal(status((await doctor(hero, { harness: "codex", run, home, node: "24.1.0", env: { PATH: "" } })).items).hooks, undefined, "katy's hooks are Claude Code's");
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
	assert.equal(remoteHost("ssh://ablcode@vs-ssh.visualstudio.com/v3/x"), "vs-ssh.visualstudio.com");
	assert.equal(remoteHost("git@gitlab.example.com:team/x.git"), "gitlab.example.com");
	assert.equal(remoteHost("https://user@GitHub.com/org/x"), "github.com");
	assert.equal(remoteHost("/srv/git/x.git"), null);
	assert.equal(remoteHost("file:///srv/git/x.git"), null);
	assert.deepEqual(["github.com", "dev.azure.com", "ssh.dev.azure.com", "ablcode.visualstudio.com", "gitlab.com"].map(hostKind), ["github", "azure", "azure", "azure", "other"]);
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
