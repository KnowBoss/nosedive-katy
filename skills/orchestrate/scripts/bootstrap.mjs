#!/usr/bin/env node
// Bootstraps the git repo this runs in to wear nosedive's helm: installs the latest nosedive, seeds the repo as a hero,
// registers and attaches the helm cape, and refreshes the agent surface. Safe to run again: each step skips what is done.
//
//   node bootstrap.mjs [--no-install] [--root-kind <kind>] [--helm-remote <url>]
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const HELM = { name: "nosedive-helm", url: "https://github.com/KnowBoss/nosedive-helm", trunk: "main" };
const HELM_REMOTES = [`${HELM.url}.git`, "git@github.com:KnowBoss/nosedive-helm.git"];
const CORE_USAGE = "Usage: nosedive [--at <target>] <action>";
const windows = process.platform === "win32";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name) => {
	const at = args.indexOf(name);
	return at >= 0 ? args[at + 1] : undefined;
};

function run(cmd, cmdArgs, { cwd = process.cwd(), quiet = false, allowFail = false } = {}) {
	const result = spawnSync(cmd, cmdArgs, { cwd, encoding: "utf8", shell: windows, stdio: quiet ? "pipe" : ["ignore", "pipe", "pipe"] });
	const out = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
	if (!quiet && out) console.log(out.replace(/^/gm, "    "));
	if (result.status !== 0 && !allowFail) fail(`\`${cmd} ${cmdArgs.join(" ")}\` failed${result.error ? `: ${result.error.message}` : ""}`);
	return { ok: result.status === 0, out };
}

function fail(message) {
	console.error(`katy: ${message}`);
	process.exit(1);
}

const step = (message) => console.log(`\n• ${message}`);

// 1. A main checkout of a git repo, not a linked worktree.
step("checking the repo");
const top = run("git", ["rev-parse", "--show-toplevel"], { quiet: true, allowFail: true });
if (!top.ok) fail("not inside a git repo: run this from the repo katy should orchestrate");
const root = resolve(top.out);
const gitDir = resolve(root, run("git", ["rev-parse", "--git-dir"], { cwd: root, quiet: true }).out);
const commonDir = resolve(root, run("git", ["rev-parse", "--git-common-dir"], { cwd: root, quiet: true }).out);
if (gitDir !== commonDir) fail(`${root} is a linked worktree; katy only bootstraps a repo's main checkout (${resolve(commonDir, "..")})`);
const branch = run("git", ["branch", "--show-current"], { cwd: root, quiet: true }).out || "(detached)";
console.log(`    ${root} on ${branch}`);

// 2. The latest nosedive core, unless the machine runs its own build: an `npm link`ed checkout, or a shim on PATH that npm
// did not install. Installing over either would replace or shadow the pilot's build.
const own = ownBuild();
if (flag("--no-install")) step("skipping the nosedive install (--no-install)");
else if (own) step(`keeping this machine's own nosedive (${own}); not installing from npm`);
else {
	step("installing the latest nosedive");
	run("npm", ["install", "--global", "nosedive@latest"]);
}
const help = run("nosedive", ["help"], { cwd: root, quiet: true, allowFail: true });
if (!help.ok) fail("nosedive is not on PATH after the install: check npm's global bin directory (`npm prefix -g`)");
if (!help.out.startsWith(CORE_USAGE)) fail("this nosedive is legacy, not nosedive core: ask the pilot to install nosedive core");

// 3. Seed: a new bridge as a hero, or an existing one brought up to date.
const config = join(root, ".nosedive", "config.yaml");
if (existsSync(config)) {
	step("bringing the existing bridge up to date");
	run("nosedive", ["seed"], { cwd: root });
} else {
	const kind = option("--root-kind") ?? "hero";
	step(`seeding ${root} as a ${kind}`);
	run("nosedive", ["seed", "--root-kind", kind], { cwd: root });
}

// 4. Register helm, a private repo, unless the hero already has a repo doc of that name.
const reposDir = join(root, ".nosedive", "repos");
const registered = existsSync(reposDir) && readdirSync(reposDir).some((file) => file.endsWith(".md") && new RegExp(`^name: ${HELM.name}\\s*$`, "m").test(readFileSync(join(reposDir, file), "utf8")));
if (registered) step(`${HELM.name} is already registered`);
else {
	step(`registering ${HELM.name}`);
	const wanted = option("--helm-remote");
	const remote = wanted ?? HELM_REMOTES.find((url) => run("git", ["ls-remote", "--exit-code", url, "HEAD"], { cwd: root, quiet: true, allowFail: true }).ok);
	if (!remote) fail(`cannot read ${HELM.url}: it is private, so this machine's git needs access to it (gh auth login, or an SSH key on the pilot's GitHub account)`);
	run("nosedive", ["crud", "core:repo", "Helm, nosedive's host for cape apps and Git and action administration", "--name", HELM.name, "--meta:url", HELM.url, "--meta:trunk", HELM.trunk, "--meta:remotes.origin", remote], { cwd: root });
}

// 5. Attach (or re-attach, which rebuilds and repins) the helm cape.
step(`attaching ${HELM.name}`);
run("nosedive", ["pass", "--attach-cape", HELM.name], { cwd: root });

// 6. Seed again so the agent surface (AGENTS.md) lists helm's actions.
step("refreshing the agent surface");
run("nosedive", ["seed"], { cwd: root });

step("katy is wearing the helm");
run("nosedive", ["help"], { cwd: root });

/** Why the nosedive on PATH is the pilot's own build, or undefined when it is missing or npm's registry install. */
function ownBuild() {
	const listed = run("npm", ["ls", "--global", "--json", "--depth=0", "nosedive"], { quiet: true, allowFail: true });
	let installed;
	try {
		installed = JSON.parse(listed.out || "{}").dependencies?.nosedive;
	} catch {
		installed = undefined;
	}
	const resolved = String(installed?.resolved ?? "");
	if (resolved.startsWith("file:") || installed?.link) return `npm global nosedive links to ${resolved.replace(/^file:/, "") || "a local checkout"}`;
	const onPath = run("nosedive", ["help"], { quiet: true, allowFail: true }).ok;
	if (onPath && !installed) return "nosedive is on PATH but npm did not install it";
	return undefined;
}
