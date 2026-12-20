import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { KATY_CAPE_ID, scopeOf } from "./canonical-kind.ts";
import { cmdSafe, coreMint, effortMint, mintEnv, type MintRun } from "./effort-mint.ts";
import { createEffort, parseEffort } from "./efforts.ts";
import { effortDoc } from "./test-crud.ts";
import { sh, team } from "./test-team.ts";

// katy:effort --new mints its root through nosedive core's crud (`crud katy:effort`), never writing the canonical form
// itself: what it commits is byte for byte what crud wrote. Core can't run here, so a fake run answers as crud does,
// with the text a real `nosedive --at <dir> crud katy:effort "The alpha effort: say what it is for" --name alpha --meta
// <lead, hero-branch>` wrote in a hero wearing katy. Set KATY_CORE_HERO to such a hero to mint with the real core too.

/** What core's crud wrote, in a real run, for an effort root (its id aside). */
const CRUD_TEXT = (id: string, name = "alpha", lead = "test-pilot", branch = `nosedive/katy/effort/${name}`) =>
	`---\nkind: effort\nid: ${id}\nname: ${name}\ngist: "The ${name} effort: say what it is for"\nscopes:\n  - ${KATY_CAPE_ID}:\n      canonical: true\n      version: 43f3d82673395e183237dc36dbd04dacc806cafb\n      schema: af9d30edd980\nmeta:\n  lead: ${lead}\n  hero-branch: ${branch}\n---\n\n# ${name[0]!.toUpperCase()}${name.slice(1).replace(/-/g, " ")}\n`;

type Call = { cmd: string; args: string[]; cwd: string; env: Record<string, string>; meta: unknown };

/** A run that answers as core's crud does: writes the root into `--at`'s directory and prints its path from the hero. */
function fakeCrud(calls: Call[], answer?: (call: Call) => { code: number; stdout: string; stderr: string } | undefined): MintRun {
	let n = 0;
	return async (cmd, args, options) => {
		const meta = JSON.parse(readFileSync(args[args.indexOf("--meta") + 1]!, "utf8")) as { lead: string; "hero-branch": string };
		const call = { cmd, args, cwd: options.cwd, env: options.env, meta };
		calls.push(call);
		const given = answer?.(call);
		if (given) return given;
		const at = args[args.indexOf("--at") + 1]!;
		const name = args[args.indexOf("--name") + 1]!;
		const id = `01a28a5a-0000-7000-8000-${String(++n).padStart(12, "0")}`;
		mkdirSync(at, { recursive: true });
		writeFileSync(join(at, `${id}.md`), CRUD_TEXT(id, name, meta.lead, meta["hero-branch"]));
		return { code: 0, stdout: `${relative(options.env.NOSEDIVE_HERO!, join(at, `${id}.md`))}\n`, stderr: "" };
	};
}

test("coreMint runs core's crud katy:effort into a scratch repo, its meta from a file, and returns what crud wrote", async () => {
	const t = team(1);
	try {
		const o = t.machines[0]!;
		const calls: Call[] = [];
		const root = await coreMint(fakeCrud(calls))(o.main, { name: "alpha-two", gist: "The alpha-two effort: say what it is for", lead: "yes", branch: "nosedive/katy/effort/alpha-two" });
		assert.equal(calls.length, 1);
		const [call] = calls;
		const at = call!.args[call!.args.indexOf("--at") + 1]!;
		assert.deepEqual(call!.args.slice(call!.args.indexOf("crud")), ["crud", "katy:effort", "The alpha-two effort: say what it is for", "--name", "alpha-two", "--meta", call!.args.at(-1)!], "crud katy:effort <gist> --name <name> --meta <file>");
		assert.equal([call!.cmd, ...call!.args.slice(0, call!.args.indexOf("--at"))].join(" "), "npx -y nosedive@dev", "katy's nosedive");
		assert.ok(at.startsWith(join(o.main, ".nosedive", "local", "katy", "mint-")), "a scratch repo in the hero's machine-local dir");
		assert.deepEqual(call!.meta, { lead: "yes", "hero-branch": "nosedive/katy/effort/alpha-two" }, "meta from JSON: a lead of yes stays a string");
		assert.equal(call!.env.NOSEDIVE_HERO, o.main);
		assert.equal(call!.cwd, o.main);
		assert.equal(call!.env.GIT_AUTHOR_EMAIL, "katy@nosedive.invalid", "the scratch commit needs no git identity of the pilot's");
		assert.equal(root.id, "01a28a5a-0000-7000-8000-000000000001");
		assert.equal(root.text, CRUD_TEXT(root.id, "alpha-two", "yes"), "byte for byte what crud wrote");
		assert.equal(existsSync(at), false, "the scratch repo goes again");
		assert.deepEqual(readdirSync(join(o.main, ".nosedive", "local", "katy")).filter((f) => f.startsWith("mint-")), []);
		assert.equal(sh(o.main, "status", "--porcelain"), "", "the hero's checkout is untouched");
	} finally {
		t.done();
	}
});

test("katy:effort --new commits the root crud minted, as crud wrote it, at efforts/<name>/<its id>.md", async () => {
	const t = team(1);
	const was = effortMint.mint;
	try {
		const o = t.machines[0]!;
		const calls: Call[] = [];
		effortMint.mint = coreMint(fakeCrud(calls));
		const c = await createEffort(o, "alpha");
		const id = "01a28a5a-0000-7000-8000-000000000001";
		assert.equal(c.path, `efforts/alpha/${id}.md`, "the id crud gave it");
		assert.equal(sh(o.main, "show", `${c.commit}:${c.path}`) + "\n", CRUD_TEXT(id, "alpha", o.pilot), "exactly what crud wrote");
		assert.deepEqual(calls[0]!.meta, { lead: o.pilot, "hero-branch": "nosedive/katy/effort/alpha" });
		const e = parseEffort(CRUD_TEXT(id, "alpha", o.pilot), c.path)!;
		assert.deepEqual([e.name, e.lead, e.branch, e.form], ["alpha", o.pilot, "nosedive/katy/effort/alpha", { form: "canonical", stale: null }]);
	} finally {
		effortMint.mint = was;
		t.done();
	}
});

test("when crud refuses, katy:effort --new says core's words and makes nothing", async () => {
	const t = team(1);
	const was = effortMint.mint;
	try {
		const o = t.machines[0]!;
		effortMint.mint = coreMint(fakeCrud([], () => ({ code: 1, stdout: "", stderr: "nosedive: katy:effort names no kind: `nosedive crud` lists the kinds there are\n" })));
		await assert.rejects(createEffort(o, "alpha"), /^Error: nosedive crud katy:effort didn't mint the root: katy:effort names no kind/);
		assert.equal(sh(o.main, "ls-remote", t.remote, "refs/heads/nosedive/katy/effort/alpha"), "", "no branch pushed");
		assert.equal(sh(o.main, "branch", "--list", "alpha"), "", "no local branch");
		effortMint.mint = coreMint(fakeCrud([], () => ({ code: 0, stdout: "kb/elsewhere.md\n", stderr: "" })));
		await assert.rejects(createEffort(o, "alpha"), /minted kb\/elsewhere\.md, not in its scratch repo/);
		// An id that isn't a uuid never names a file in the hero.
		for (const bad of ["../../x", "a b", "01a28a5a"]) {
			effortMint.mint = coreMint(fakeCrud([], ({ args, env }) => {
				const at = args[args.indexOf("--at") + 1]!;
				const file = join(at, "bad.md");
				mkdirSync(at, { recursive: true });
				writeFileSync(file, CRUD_TEXT(bad));
				return { code: 0, stdout: `${relative(env.NOSEDIVE_HERO!, file)}\n`, stderr: "" };
			}));
			await assert.rejects(createEffort(o, "alpha"), /with no uuid id katy can take/, bad);
		}
		assert.equal(sh(o.main, "branch", "--list", "alpha"), "", "still no local branch");
		assert.deepEqual(readdirSync(join(o.main, ".nosedive", "local", "katy")).filter((f) => f.startsWith("mint-")), [], "the scratch repo goes either way");
	} finally {
		effortMint.mint = was;
		t.done();
	}
});

test("crud runs with none of git's repository pointers, and on Windows only with arguments cmd.exe passes on as they are", () => {
	const env = mintEnv({ NOSEDIVE_HERO: "/h" }, { PATH: "/bin", GIT_DIR: "/hero/.git", GIT_WORK_TREE: "/hero", GIT_INDEX_FILE: "/hero/.git/index", GIT_COMMON_DIR: "/hero/.git", GIT_OBJECT_DIRECTORY: "/o", GIT_AUTHOR_NAME: "kept" });
	assert.deepEqual(env, { PATH: "/bin", GIT_AUTHOR_NAME: "kept", GIT_TERMINAL_PROMPT: "0", NOSEDIVE_HERO: "/h" }, "a hook's GIT_DIR can't point crud's scratch commit at the hero");
	for (const ok of ["The alpha effort: say what it is for", "C:\\Users\\a b\\hero\\.nosedive\\local\\katy\\mint-x\\repo", "katy:effort", "--meta"]) assert.ok(cmdSafe(ok), ok);
	for (const bad of ['a"b', "100%", "hi!", "a\nb", "a\rb"]) assert.ok(!cmdSafe(bad), bad);
});

test("the tests' stand-in for crud writes what the real core's crud writes", { skip: !process.env.KATY_CORE_HERO && "set KATY_CORE_HERO to a hero wearing katy to mint with the real core" }, async () => {
	const hero = process.env.KATY_CORE_HERO!;
	const seed = { name: "alpha-two", gist: "The alpha-two effort: say what it is for", lead: "test-pilot", branch: "nosedive/katy/effort/alpha-two" };
	const root = await coreMint()(hero, seed);
	const scope = scopeOf(root.text.split("\n---\n")[0]!, KATY_CAPE_ID)!;
	assert.equal(scope.canonical, "true");
	assert.equal(root.text, effortDoc({ id: root.id, ...seed }, { version: scope.version!, schema: scope.schema! }), "the stand-in is crud's text, pin and all");
});
