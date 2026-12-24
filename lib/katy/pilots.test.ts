import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runCommand } from "./commands.ts";
import { doctor } from "./doctor.ts";
import { findHero } from "./hero.ts";
import { barePilot, barePilotMessage, isBarePilotDoc, KATY_CAPE_ID, PILOT_SCHEMA, PILOT_SCHEMA_DIGEST, pilotForm, scopeOf, schemaDigest, stalePilotMessage } from "./pilot-kind.ts";
import { barePilotDocs, currentPilotDoc, heroPilots, pilotDocFile, pilotPronouns, PRONOUNS_NOT_GIVEN, readPilotDocTimeZone } from "./pilots.ts";
import { stateConfig } from "./state.ts";
import { KATY_PILOT_SCOPE, makeHero, tempDir } from "./test-hero.ts";

const doc = (head: string, body = "# A pilot\n") => `---\nkind: pilot\nid: 01a25325-0000-7000-8000-0000000000aa\nname: pilot-a\n${KATY_PILOT_SCOPE}${head}---\n\n${body}`;

test("a pilot doc's pronouns come from its meta, a Pronouns line, its gist or its body, in that order", () => {
	assert.equal(pilotPronouns(doc("gist: Pilot A (he/him)\nmeta:\n  pronouns: she/her\n")), "she/her", "meta first");
	assert.equal(pilotPronouns(doc("meta:\n  pronouns: \"ze / zir\"\n")), "ze/zir");
	assert.equal(pilotPronouns(doc("meta:\n  pronouns: any\n")), "any", "a value with no slash pair is taken as written");
	assert.equal(pilotPronouns(doc("gist: Pilot A (he/him)\n", "# Pilot A\n\nPronouns: they/she\n")), "they/she", "a Pronouns line before the gist");
	assert.equal(pilotPronouns(doc("gist: Pilot A, she/her, builds things\n")), "she/her");
	assert.equal(pilotPronouns(doc("gist: Pilot A\n", "# Pilot A\n\nWorks on the tools (He/Him).\n")), "he/him");
	assert.equal(pilotPronouns(doc("gist: Pilot A\n", "# Pilot A\n\n- **Pronouns:** xe/xem/xyr\n")), "xe/xem/xyr");
});

test("a pilot doc that gives no pronouns gives none: never a guess from the name", () => {
	assert.equal(pilotPronouns(doc("gist: Pilot A, a builder\n")), null);
	// A name that reads as gendered changes nothing.
	assert.equal(pilotPronouns("---\nkind: pilot\nname: jane-doe\ngist: Jane Doe\n---\n\n# Jane Doe\n"), null);
	assert.equal(pilotPronouns(doc("meta:\n  pronouns:\n")), null, "an empty meta.pronouns gives none");
	assert.equal(pilotPronouns(doc("gist: Pilot A, input/output\n")), null, "a slash pair that isn't pronouns doesn't count");
});

test("heroPilots lists each pilot doc in kb/ by name, with its pronouns or they/them", () => {
	const hero = tempDir("katy-pilots-");
	mkdirSync(join(hero, "kb"));
	writeFileSync(join(hero, "kb", "a.md"), doc("gist: Pilot A (she/her)\n", "# Pilot A\n"));
	writeFileSync(join(hero, "kb", "b.md"), `---\nkind: pilot\nname: pilot-b\n${KATY_PILOT_SCOPE}gist: Pilot B\n---\n\n# Pilot B\n`);
	writeFileSync(join(hero, "kb", "c.md"), "---\nkind: feat\nname: not-a-pilot\ngist: she/her\n---\n\n# Feat\n");
	writeFileSync(join(hero, "kb", "d.md"), `---\nkind: pilot\n${KATY_PILOT_SCOPE}gist: no name (he/him)\n---\n`);
	assert.deepEqual(heroPilots(hero), [
		{ name: "pilot-a", title: "Pilot A", pronouns: "she/her", given: true },
		{ name: "pilot-b", title: "Pilot B", pronouns: PRONOUNS_NOT_GIVEN, given: false },
	]);
	assert.equal(PRONOUNS_NOT_GIVEN, "not given, use they/them");
	assert.deepEqual(heroPilots(tempDir("katy-pilots-none-")), [], "no kb: no pilots");
});

// katy's pilot kind (katy-rpc 1.28.14). A doc is katy's pilot as nosedive core writes a canonical kind: `kind: pilot`
// and a scope pinning katy's cape. CRUD_WRITTEN is a scratch hero's doc after `nosedive crud <id> --kind katy:pilot`,
// with the hero wearing katy at this kind's commit: crud kept the kind bare and wrote katy's canonical scope.
const ADA = "01a289cd-0000-7000-8000-0000000000a1";
const BO = "01a289cd-0000-7000-8000-0000000000b2";
const CRUD_WRITTEN = (id: string, name: string, email: string, schema = "bc5e653ae191") =>
	`---\nkind: pilot\nid: ${id}\nname: ${name}\ngist: "Reviews the tools."\nscopes:\n  - 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1:\n      canonical: true\n      version: bf458b707d6112c7675ad22cc4b47b6c39b32050\n      schema: ${schema}\nmeta:\n  git-name: ${name}\n  git-email: ${email}\n  pronouns: they/them\n  timezone: Asia/Kolkata\n---\n\n# ${name}\n`;
const HERO_OWN = (id: string, name: string, email: string) => `---\nkind: pilot\nid: ${id}\nname: ${name}\ngist: A pilot\nmeta:\n  git-name: ${name}\n  git-email: ${email}\n  pronouns: he/him\n---\n\n# ${name}\n`;
const captureWarnings = () => {
	const lines: string[] = [];
	barePilot.warned.clear();
	barePilot.warn = (line) => void lines.push(line);
	return lines;
};
const heroWith = (email: string, docs: Record<string, string>) => {
	const dir = makeHero();
	spawnSync("git", ["-C", dir, "config", "user.email", email]);
	for (const [id, text] of Object.entries(docs)) writeFileSync(join(dir, "kb", `${id}.md`), text);
	return { dir, hero: findHero(dir, { NOSEDIVE_HERO: "" }), env: { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" } };
};

test("the pilot kind's schema in code is its kind doc's, and its digest is the one crud pins", async () => {
	assert.equal(PILOT_SCHEMA_DIGEST, "bc5e653ae191", "the digest crud wrote for this schema");
	const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
	const yamlJs = [...(process.env.NOSEDIVE_CORE_DIR ? [join(process.env.NOSEDIVE_CORE_DIR, "node_modules", "yaml", "dist", "index.js")] : []), join(repo, "..", "nosedive-core", "node_modules", "yaml", "dist", "index.js"), join(repo, "..", "core", "node_modules", "yaml", "dist", "index.js")].find((path) => existsSync(path));
	assert.ok(yamlJs, "nosedive-core is installed next to this checkout: run `npm run core-types`");
	const { parse } = (await import(pathToFileURL(yamlJs).href)) as { parse: (text: string) => { meta: { schema: unknown } } };
	const kindDoc = readFileSync(join(repo, ".nosedive", "kinds", "01a289cd-a98a-7659-900a-a683d3b76f6a.md"), "utf8");
	assert.deepEqual(parse(/^---\n([\s\S]*?)\n---/.exec(kindDoc)![1]!).meta.schema, PILOT_SCHEMA, "edit both together");
	assert.equal(schemaDigest({ b: 1, a: [2, { d: 3, c: 4 }] }), schemaDigest({ a: [2, { c: 4, d: 3 }], b: 1 }), "key order doesn't matter");
	assert.equal(KATY_CAPE_ID, /^id:\s*(\S+)/m.exec(readFileSync(join(repo, ".nosedive", "config.yaml"), "utf8"))![1], "katy's cape id");
});

test("a crud-written katy pilot (kind: pilot with katy's canonical scope) resolves the pilot, with no warning", async () => {
	const warned = captureWarnings();
	const { dir, hero, env } = heroWith("BO@example.com", { [BO]: CRUD_WRITTEN(BO, "bo", "bo@example.com"), feat: "---\nkind: feat\nname: bo\nmeta:\n  git-email: bo@example.com\n---\n\n# Not a pilot\n" });
	assert.deepEqual(pilotForm(CRUD_WRITTEN(BO, "bo", "bo@example.com")), { form: "canonical", stale: null });
	assert.deepEqual(scopeOf(CRUD_WRITTEN(BO, "bo", "bo@example.com"), KATY_CAPE_ID), { canonical: "true", version: "bf458b707d6112c7675ad22cc4b47b6c39b32050", schema: "bc5e653ae191" });
	assert.equal((await stateConfig(hero, env)).pilot, "bo");
	assert.equal(await currentPilotDoc(hero, env), join(dir, "kb", `${BO}.md`));
	assert.deepEqual(heroPilots(dir).map((p) => p.name), ["bo"], "a feat with a pilot's meta is no pilot");
	assert.deepEqual(barePilotDocs(dir), []);
	assert.deepEqual(warned, [], "a crud-written pilot is never warned of");
	// The flow forms of the same scope read the same: a flow mapping in a block sequence, and a flow sequence.
	assert.deepEqual(pilotForm(`kind: pilot\nscopes:\n  - ${KATY_CAPE_ID}: {canonical: true, version: abc, schema: ${PILOT_SCHEMA_DIGEST}}\n`), { form: "canonical", stale: null });
	assert.deepEqual(pilotForm(`kind: pilot\nscopes: [{${KATY_CAPE_ID}: {canonical: true, version: abc, schema: ${PILOT_SCHEMA_DIGEST}}}]\n`), { form: "canonical", stale: null });
	assert.deepEqual(pilotForm(`kind: pilot\nscopes: [{"${KATY_CAPE_ID}": {"canonical": true, "schema": "000000000000"}}]\n`), { form: "canonical", stale: "000000000000" });
	assert.deepEqual(pilotForm("kind: pilot\nscopes: [{01a1336b-c0b8-7cde-b7c6-285196062297: {canonical: true}}]\n"), { form: "bare" }, "another owner's flow scope");
	assert.deepEqual(pilotForm("kind: pilot\nscopes: []\n"), { form: "bare" });
});

test("the literal kind: katy:pilot still reads, with no warning", async () => {
	const warned = captureWarnings();
	const literal = `---\nkind: katy:pilot\nid: ${ADA}\nname: ada\nmeta:\n  git-name: ada\n  git-email: ada@example.com\n  pronouns: she/her\n---\n\n# Ada\n`;
	const { dir, hero, env } = heroWith("ada@example.com", { [ADA]: literal });
	assert.deepEqual(pilotForm(literal), { form: "literal" });
	assert.equal((await stateConfig(hero, env)).pilot, "ada");
	assert.deepEqual(heroPilots(dir).map((p) => [p.name, p.pronouns]), [["ada", "she/her"]]);
	assert.deepEqual(barePilotDocs(dir), []);
	assert.deepEqual(warned, []);
});

test("a hero's own bare kind: pilot (no canonical katy scope) still reads, warned of once per doc; doctor names the fix", async () => {
	const warned = captureWarnings();
	const { dir, hero, env } = heroWith("bo@example.com", { [ADA]: CRUD_WRITTEN(ADA, "ada", "ada@example.com"), [BO]: HERO_OWN(BO, "bo", "bo@example.com") });
	assert.equal((await stateConfig(hero, env)).pilot, "bo", "the hero's own pilot doc still resolves the pilot");
	assert.equal((await stateConfig(hero, env)).pilot, "bo");
	assert.equal(pilotDocFile(dir, "bo"), join(dir, "kb", `${BO}.md`));
	assert.deepEqual(heroPilots(dir).map((p) => [p.name, p.pronouns]), [["ada", "they/them"], ["bo", "he/him"]]);
	assert.deepEqual(warned, [barePilotMessage(join("kb", `${BO}.md`), BO)], "once per doc, however often it is read; never the crud-written one");
	assert.match(warned[0]!, /is of the hero's own kind pilot, which is deprecated: make it katy's \(nosedive crud 01a289cd-0000-7000-8000-0000000000b2 --kind katy:pilot; a later katy drops the fallback\)/);
	assert.deepEqual(barePilotDocs(dir), [{ path: join("kb", `${BO}.md`), id: BO, name: "bo", issue: "bare" }]);
	const checked = await doctor(hero, { env: { ...env, KATY_DOCTOR_RUN: "off" } });
	assert.equal(checked.warnings?.find((w) => w.id === "pilot-kind:bo")?.fix, `nosedive crud ${BO} --kind katy:pilot`);
	assert.equal(checked.warnings?.some((w) => w.id === "pilot-kind:ada"), false, "never of a crud-written pilot");
	// A scope that isn't katy's canonical one doesn't make a doc katy's.
	assert.equal(isBarePilotDoc(`kind: pilot\nscopes:\n  - ${KATY_CAPE_ID}:\n      canonical: false\n`), true);
	assert.equal(isBarePilotDoc("kind: pilot\nscopes:\n  - 01a1336b-c0b8-7cde-b7c6-285196062297:\n      canonical: true\n"), true);
	assert.equal(pilotForm("kind: bridge:pilot").form, "none", "another cape's pilot kind isn't katy's");
});

test("a katy pilot pinning a stale schema still reads, warned of once; doctor names the re-pin", async () => {
	const warned = captureWarnings();
	const stale = CRUD_WRITTEN(BO, "bo", "bo@example.com", "000000000000");
	const { dir, hero, env } = heroWith("bo@example.com", { [BO]: stale });
	assert.deepEqual(pilotForm(stale), { form: "canonical", stale: "000000000000" });
	assert.equal((await stateConfig(hero, env)).pilot, "bo");
	heroPilots(dir);
	assert.deepEqual(warned, [stalePilotMessage(join("kb", `${BO}.md`), "000000000000", BO)]);
	assert.match(warned[0]!, /pins katy's pilot schema 000000000000, not the current bc5e653ae191: re-pin it \(nosedive crud 01a289cd-0000-7000-8000-0000000000b2 --kind katy:pilot\)/);
	assert.deepEqual(barePilotDocs(dir), [{ path: join("kb", `${BO}.md`), id: BO, name: "bo", issue: "stale", pinned: "000000000000" }]);
	const checked = await doctor(hero, { env: { ...env, KATY_DOCTOR_RUN: "off" } });
	const warning = checked.warnings?.find((w) => w.id === "pilot-kind:bo");
	assert.match(warning?.detail ?? "", /pins katy's pilot schema 000000000000, not the current bc5e653ae191/);
	assert.equal(warning?.fix, `nosedive crud ${BO} --kind katy:pilot`);
});

test("pronouns and timezone are read from a crud-written katy pilot's meta", async () => {
	captureWarnings();
	const { dir, hero, env } = heroWith("bo@example.com", { [BO]: CRUD_WRITTEN(BO, "bo", "bo@example.com") });
	assert.deepEqual(heroPilots(dir), [{ name: "bo", title: "bo", pronouns: "they/them", given: true }]);
	const file = await currentPilotDoc(hero, env);
	assert.equal(readPilotDocTimeZone(file!), "Asia/Kolkata");
	const status = (await runCommand("status", {}, { cwd: dir, env })) as { timeZone: { zone: string; source: string } };
	assert.deepEqual(status.timeZone, { zone: "Asia/Kolkata", source: "pilot-doc" });
});
