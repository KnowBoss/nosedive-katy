import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { runCommand } from "./commands.ts";
import { doctor } from "./doctor.ts";
import { findHero } from "./hero.ts";
import { barePilot, barePilotMessage, isBarePilotDoc, PILOT_KIND } from "./pilot-kind.ts";
import { barePilotDocs, currentPilotDoc, heroPilots, pilotDocFile, pilotPronouns, PRONOUNS_NOT_GIVEN, readPilotDocTimeZone } from "./pilots.ts";
import { stateConfig } from "./state.ts";
import { makeHero, tempDir } from "./test-hero.ts";

const doc = (head: string, body = "# A pilot\n") => `---\nkind: katy:pilot\nid: 01a25325-0000-7000-8000-0000000000aa\nname: pilot-a\n${head}---\n\n${body}`;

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

test("heroPilots lists each katy:pilot doc in kb/ by name, with its pronouns or they/them", () => {
	const hero = tempDir("katy-pilots-");
	mkdirSync(join(hero, "kb"));
	writeFileSync(join(hero, "kb", "a.md"), doc("gist: Pilot A (she/her)\n", "# Pilot A\n"));
	writeFileSync(join(hero, "kb", "b.md"), "---\nkind: katy:pilot\nname: pilot-b\ngist: Pilot B\n---\n\n# Pilot B\n");
	writeFileSync(join(hero, "kb", "c.md"), "---\nkind: feat\nname: not-a-pilot\ngist: she/her\n---\n\n# Feat\n");
	writeFileSync(join(hero, "kb", "d.md"), "---\nkind: katy:pilot\ngist: no name (he/him)\n---\n");
	assert.deepEqual(heroPilots(hero), [
		{ name: "pilot-a", title: "Pilot A", pronouns: "she/her", given: true },
		{ name: "pilot-b", title: "Pilot B", pronouns: PRONOUNS_NOT_GIVEN, given: false },
	]);
	assert.equal(PRONOUNS_NOT_GIVEN, "not given, use they/them");
	assert.deepEqual(heroPilots(tempDir("katy-pilots-none-")), [], "no kb: no pilots");
});

// katy:pilot (katy-rpc 1.28.14): katy declares the pilot kind and finds pilots by it; a bare kind: pilot doc is its
// deprecated form, read the same and warned of once per doc.
const ADA = "01a289cd-0000-7000-8000-0000000000a1";
const BO = "01a289cd-0000-7000-8000-0000000000b2";
const pilotDoc = (kind: string, id: string, name: string, email: string, meta = "") =>
	`---\nkind: ${kind}\nid: ${id}\nname: ${name}\ngist: A pilot\nmeta:\n  git-name: ${name}\n  git-email: ${email}\n${meta}---\n\n# ${name}\n`;
const captureWarnings = () => {
	const lines: string[] = [];
	barePilot.warned.clear();
	barePilot.warn = (line) => void lines.push(line);
	return lines;
};

test("katy finds the pilot by their katy:pilot doc, with no warning", async () => {
	const warned = captureWarnings();
	const dir = makeHero();
	spawnSync("git", ["-C", dir, "config", "user.email", "Ada@Example.com"]);
	writeFileSync(join(dir, "kb", `${ADA}.md`), pilotDoc("katy:pilot", ADA, "ada", "ada@example.com"));
	writeFileSync(join(dir, "kb", "feat.md"), "---\nkind: feat\nname: ada\nmeta:\n  git-email: ada@example.com\n---\n\n# Not a pilot\n");
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	assert.equal((await stateConfig(hero, env)).pilot, "ada");
	assert.equal(await currentPilotDoc(hero, env), join(dir, "kb", `${ADA}.md`));
	assert.deepEqual(heroPilots(dir).map((p) => p.name), ["ada"], "a feat with a pilot's meta is no pilot");
	assert.deepEqual(warned, [], "a katy:pilot doc is never warned of");
	assert.equal(PILOT_KIND.test("kind: katy:pilot"), true);
	assert.equal(PILOT_KIND.test("kind: bridge:pilot"), false, "another cape's pilot kind isn't katy's");
});

test("a doc still of the bare kind: pilot keeps working, warned of once per doc; doctor names the fix", async () => {
	const warned = captureWarnings();
	const dir = makeHero();
	spawnSync("git", ["-C", dir, "config", "user.email", "bo@example.com"]);
	writeFileSync(join(dir, "kb", `${ADA}.md`), pilotDoc("katy:pilot", ADA, "ada", "ada@example.com"));
	writeFileSync(join(dir, "kb", `${BO}.md`), pilotDoc("pilot", BO, "bo", "bo@example.com", "  pronouns: he/him\n"));
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	assert.equal((await stateConfig(hero, env)).pilot, "bo", "the bare doc still resolves the pilot");
	assert.equal((await stateConfig(hero, env)).pilot, "bo");
	assert.equal(pilotDocFile(dir, "bo"), join(dir, "kb", `${BO}.md`));
	assert.deepEqual(heroPilots(dir).map((p) => [p.name, p.pronouns]), [["ada", PRONOUNS_NOT_GIVEN], ["bo", "he/him"]]);
	assert.equal(warned.length, 1, "once per doc, however often it is read");
	assert.equal(warned[0], barePilotMessage(join("kb", `${BO}.md`), BO));
	assert.match(warned[0]!, /is of kind pilot, which is deprecated: re-kind it katy:pilot \(nosedive crud 01a289cd-0000-7000-8000-0000000000b2 --kind katy:pilot; a later katy drops the fallback\)/);
	assert.deepEqual(barePilotDocs(dir), [{ path: join("kb", `${BO}.md`), id: BO, name: "bo" }], "only the bare one");
	const checked = await doctor(hero, { env: { ...env, KATY_DOCTOR_RUN: "off" } });
	const warning = checked.warnings?.find((w) => w.id === "pilot-kind:bo");
	assert.ok(warning, "doctor warns of it");
	assert.equal(warning.fix, `nosedive crud ${BO} --kind katy:pilot`);
	assert.equal(checked.warnings?.some((w) => w.id === "pilot-kind:ada"), false, "never of a katy:pilot doc");
	assert.equal(isBarePilotDoc("kind: katy:pilot"), false);
});

test("pronouns and timezone are read from a katy:pilot doc's meta", async () => {
	captureWarnings();
	const dir = makeHero();
	spawnSync("git", ["-C", dir, "config", "user.email", "ada@example.com"]);
	writeFileSync(join(dir, "kb", `${ADA}.md`), pilotDoc("katy:pilot", ADA, "ada", "ada@example.com", "  pronouns: she/her\n  timezone: America/New_York\n"));
	const hero = findHero(dir, { NOSEDIVE_HERO: "" });
	const env = { ...process.env, NOSEDIVE_HERO: "", KATY_STATE_PILOT: "" };
	assert.deepEqual(heroPilots(dir), [{ name: "ada", title: "ada", pronouns: "she/her", given: true }]);
	const file = await currentPilotDoc(hero, env);
	assert.equal(readPilotDocTimeZone(file!), "America/New_York");
	const status = (await runCommand("status", {}, { cwd: dir, env })) as { timeZone: { zone: string; source: string } };
	assert.deepEqual(status.timeZone, { zone: "America/New_York", source: "pilot-doc" });
});
