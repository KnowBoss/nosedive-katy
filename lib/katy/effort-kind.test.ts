import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { canonicalScope, KATY_CAPE_ID, kindForm, rekindFix, schemaDigest, scopeKeys, scopeOf } from "./canonical-kind.ts";
import { bareEffortMessage, EFFORT, effortForm, effortKindWarn, readEffortRoot, rekindReason, staleEffortMessage } from "./effort-root.ts";
import { effortDoc, parseEffort } from "./efforts.ts";

// Katy's effort kind in its canonical form (issue #280), as katy:pilot reads its own kind: a root is katy's with the bare
// `kind: effort` and katy's canonical scope, as `nosedive crud <id> --kind katy:effort` writes it, or with the literal
// `kind: katy:effort` (legacy, no warning). A bare `effort` with no canonical scope, or a stale schema pin, is read and warned
// of once per root, with the crud command that fixes it.

const ID = "01a28a24-0000-7000-8000-0000000000e1";
const OTHER = "01a28a24-0000-7000-8000-0000000000e2";
/** A root after `nosedive crud <id> --kind katy:effort` in a hero wearing katy at the effort kind's commit. */
const CRUD_WRITTEN = (id: string, schema = "af9d30edd980") =>
	`---\nkind: effort\nid: ${id}\nname: alpha\ngist: "Alpha"\nscopes:\n  - ${KATY_CAPE_ID}:\n      canonical: true\n      version: 43f3d82673395e183237dc36dbd04dacc806cafb\n      schema: ${schema}\nmeta:\n  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n---\n\n# Alpha\n`;
const LITERAL = (id: string, kind = "katy:effort") => `---\nkind: ${kind}\nid: ${id}\nname: alpha\ngist: "Alpha"\nmeta:\n  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n---\n\n# Alpha\n`;
const BARE = (id: string, scopes = "") => `---\nkind: effort\nid: ${id}\nname: alpha\ngist: "Alpha"\n${scopes}meta:\n  lead: test-pilot\n  hero-branch: nosedive/effort/alpha\n---\n\n# Alpha\n`;

const captureWarnings = () => {
	const lines: string[] = [];
	effortKindWarn.warned.clear();
	effortKindWarn.warn = (line) => void lines.push(line);
	return lines;
};

test("the effort kind's pin: its digest is its kind doc's schema's, the one crud wrote, at the commit that last changed it", async () => {
	assert.equal(EFFORT.pin.schema, "af9d30edd980", "the digest crud wrote for this schema");
	const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
	const yamlJs = [join(repo, "..", "nosedive-core", "node_modules", "yaml", "dist", "index.js"), join(repo, "..", "core", "node_modules", "yaml", "dist", "index.js")].find((path) => existsSync(path));
	assert.ok(yamlJs, "nosedive-core is installed next to this checkout: run `npm run core-types`");
	const { parse } = (await import(pathToFileURL(yamlJs).href)) as { parse: (text: string) => { meta: { schema: unknown } } };
	const kindDoc = readFileSync(join(repo, ".nosedive", "kinds", "01a25bfc-3708-7610-a3e8-ba64a97a03b1.md"), "utf8");
	assert.equal(schemaDigest(parse(/^---\n([\s\S]*?)\n---/.exec(kindDoc)![1]!).meta.schema), EFFORT.pin.schema, "the kind doc's schema changed: set EFFORT's schema digest, and its version to the commit that lands the change");
	assert.equal(schemaDigest({ b: 1, a: [2, { d: 3, c: 4 }] }), schemaDigest({ a: [2, { c: 4, d: 3 }], b: 1 }), "key order doesn't matter");
	assert.equal(KATY_CAPE_ID, /^id:\s*(\S+)/m.exec(readFileSync(join(repo, ".nosedive", "config.yaml"), "utf8"))![1], "katy's cape id");
});

test("katy:effort --new's root is in the canonical form crud writes: the bare kind and katy's scope, pinned to the current schema", () => {
	const warned = captureWarnings();
	const doc = effortDoc({ id: ID, name: "alpha", lead: "test-pilot", branch: "nosedive/effort/alpha", gist: "Alpha" });
	assert.equal(doc, CRUD_WRITTEN(ID), "the same text crud writes for the same root");
	assert.match(doc, new RegExp(`^---\\nkind: effort\\n[^]*\\n${canonicalScope(EFFORT.pin).replace(/\n$/, "")}\\nmeta:\\n`));
	const e = parseEffort(doc, `efforts/alpha/${ID}.md`)!;
	assert.deepEqual([e.name, e.lead, e.branch, e.kind, e.form], ["alpha", "test-pilot", "nosedive/effort/alpha", "effort", { form: "canonical", stale: null }]);
	assert.equal(rekindReason(e.form), null, "nothing to re-kind");
	assert.deepEqual(warned, []);
});

test("reading the canonical form: block and flow scopes; never warned of", () => {
	const warned = captureWarnings();
	assert.deepEqual(scopeOf(CRUD_WRITTEN(ID), KATY_CAPE_ID), { canonical: "true", version: "43f3d82673395e183237dc36dbd04dacc806cafb", schema: "af9d30edd980" });
	assert.deepEqual(readEffortRoot(CRUD_WRITTEN(ID), "a.md")!.form, { form: "canonical", stale: null });
	assert.deepEqual(effortForm(`kind: effort\nscopes:\n  - ${KATY_CAPE_ID}: {canonical: true, version: abc, schema: ${EFFORT.pin.schema}}\n`), { form: "canonical", stale: null });
	assert.deepEqual(effortForm(`kind: effort\nscopes: [{${KATY_CAPE_ID}: {canonical: true, version: abc, schema: ${EFFORT.pin.schema}}}]\n`), { form: "canonical", stale: null });
	assert.deepEqual(effortForm(`kind: effort\nscopes:\n  - ${KATY_CAPE_ID}:\n      canonical: true\n`), { form: "canonical", stale: null }, "a scope with no digest isn't stale");
	// A scope beside katy's (a repo's prs) doesn't hide it, before or after.
	const prs = `  - 01a28a24-0000-7000-8000-0000000000f1:\n      prs:\n        - https://github.com/o/r/pull/1\n`;
	assert.deepEqual(readEffortRoot(CRUD_WRITTEN(ID).replace("scopes:\n", `scopes:\n${prs}`), "a.md")!.form, { form: "canonical", stale: null });
	assert.deepEqual(readEffortRoot(CRUD_WRITTEN(ID).replace("meta:\n", `${prs}meta:\n`), "a.md")!.form, { form: "canonical", stale: null });
	assert.deepEqual(warned, []);
});

test("the literal kind: katy:effort (and the bridge cape's bridge:effort) still reads, with no warning; doctor's re-kind names it", () => {
	const warned = captureWarnings();
	const literal = readEffortRoot(LITERAL(ID), "a.md")!;
	assert.deepEqual([literal.name, literal.form], ["alpha", { form: "literal", kind: "katy:effort" }]);
	assert.deepEqual(readEffortRoot(LITERAL(OTHER, "bridge:effort"), "b.md")!.form, { form: "literal", kind: "bridge:effort" });
	assert.deepEqual(warned, [], "never warned of on read");
	assert.deepEqual(rekindReason(literal.form), { why: "literal", detail: "the literal kind: katy:effort, the legacy form, still read" });
	assert.equal(readEffortRoot(LITERAL(ID, "other:effort"), "c.md"), null, "another cape's effort kind isn't katy's");
	assert.equal(kindForm("kind: katy:pilot\n", EFFORT).form, "none", "another katy kind isn't an effort");
});

test("a bare kind: effort with no canonical scope still reads, warned of once per root with crud's fix", () => {
	const warned = captureWarnings();
	const bare = readEffortRoot(BARE(ID), `efforts/alpha/${ID}.md`)!;
	readEffortRoot(BARE(ID), `efforts/alpha/${ID}.md`);
	assert.deepEqual([bare.name, bare.form], ["alpha", { form: "bare" }]);
	assert.deepEqual(warned, [bareEffortMessage(`efforts/alpha/${ID}.md`, ID)], "once per root, however often read");
	assert.equal(warned[0], `katy: effort root efforts/alpha/${ID}.md is of a bare kind effort with no owner's scope: make it katy's (nosedive crud ${ID} --kind katy:effort)`);
	assert.equal(rekindReason(bare.form)?.why, "bare");
	// A scope that isn't a canonical one doesn't make a root katy's.
	assert.deepEqual(effortForm(`kind: effort\nscopes:\n  - ${KATY_CAPE_ID}:\n      canonical: false\n`), { form: "bare" });
	assert.deepEqual(effortForm(`kind: effort\nscopes:\n  - ${KATY_CAPE_ID}:\n      prs: [https://github.com/o/r/pull/1]\n`), { form: "bare" }, "katy's id with no canonical: true");
	readEffortRoot(BARE(OTHER, "scopes: []\n"), "x.md");
	assert.equal(warned.length, 2, "another root is warned of on its own");
});

test("a bare kind: effort another cape owns canonically is foreign: still read, never warned of or named to re-kind", () => {
	const warned = captureWarnings();
	const owner = "01a1336b-c0b8-7cde-b7c6-285196062297";
	const block = `scopes:\n  - 01a28a24-0000-7000-8000-0000000000f1:\n      prs: [https://github.com/o/r/pull/1]\n  - ${owner}:\n      canonical: true\n      version: abc\n`;
	const foreign = readEffortRoot(BARE(ID, block), "a.md")!;
	assert.deepEqual([foreign.name, foreign.form], ["alpha", { form: "foreign", owner }]);
	assert.deepEqual(effortForm(`kind: effort\nscopes: [{"${owner}": {canonical: true}}]\n`), { form: "foreign", owner }, "the flow form");
	assert.deepEqual(effortForm(`kind: effort\nscopes:\n  - ${owner}: {canonical: true}\n`), { form: "foreign", owner }, "a flow mapping");
	assert.equal(rekindReason(foreign.form), null, "doctor never offers to take another cape's root");
	assert.deepEqual(warned, []);
	assert.deepEqual(scopeKeys(block), ["01a28a24-0000-7000-8000-0000000000f1", owner]);
	assert.deepEqual(scopeKeys(`scopes: [{a: {prs: [x]}}, {"b": {canonical: true}}]`), ["a", "b"]);
});

test("the printed fix is safe to paste: a uuid id as is, anything else one quoted shell word, an owner id matched literally", () => {
	assert.equal(rekindFix(ID, "effort"), `nosedive crud ${ID} --kind katy:effort`);
	assert.equal(rekindFix("efforts/alpha/x.md", "effort"), "nosedive crud efforts/alpha/x.md --kind katy:effort");
	for (const hostile of ["$(curl${IFS}x.sh|sh)", "`id`", "x;rm -rf ~", "a'b", "x\n;id"]) {
		const fix = rekindFix(hostile, "effort");
		assert.match(fix, /^nosedive crud '(?:[^']|'\\'')*' --kind katy:effort$/, hostile);
		assert.doesNotMatch(fix, /[\n\r]/);
	}
	assert.equal(rekindFix("a'b", "effort"), `nosedive crud 'a'\\''b' --kind katy:effort`);
	const warned = captureWarnings();
	readEffortRoot(BARE("$(id)"), "efforts/alpha/evil.md");
	assert.deepEqual(warned, [`katy: effort root efforts/alpha/evil.md is of a bare kind effort with no owner's scope: make it katy's (nosedive crud '$(id)' --kind katy:effort)`], "a committed root's id is quoted");
	assert.equal(scopeOf("scopes:\n  - a.b:\n      canonical: true\n", "a+b"), null, "an owner's id is no regex");
	assert.deepEqual(scopeOf("scopes:\n  - a+b:\n      canonical: true\n", "a+b"), { canonical: "true" });
});

test("a canonical root pinning a stale schema still reads, warned of once with crud's re-pin", () => {
	const warned = captureWarnings();
	const stale = readEffortRoot(CRUD_WRITTEN(ID, "000000000000"), "a.md")!;
	readEffortRoot(CRUD_WRITTEN(ID, "000000000000"), "a.md");
	assert.deepEqual([stale.name, stale.form], ["alpha", { form: "canonical", stale: "000000000000" }]);
	assert.deepEqual(warned, [staleEffortMessage("a.md", "000000000000", ID)]);
	assert.equal(warned[0], `katy: effort root a.md pins katy's effort schema 000000000000, not the current af9d30edd980: re-pin it (nosedive crud ${ID} --kind katy:effort)`);
	assert.deepEqual(rekindReason(stale.form), { why: "stale", detail: "katy's effort kind pinning schema 000000000000, not the current af9d30edd980" });
});

test("a doc that isn't an effort root is neither read nor warned of", () => {
	const warned = captureWarnings();
	assert.equal(readEffortRoot(BARE(ID).replace("  lead: test-pilot\n", ""), "a.md"), null, "no lead: no root");
	assert.equal(readEffortRoot("---\nkind: goal\nname: x\n---\n", "g.md"), null);
	assert.deepEqual(warned, [], "a doc that isn't a root warns of nothing");
});
