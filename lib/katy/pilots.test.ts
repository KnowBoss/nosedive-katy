import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { heroPilots, pilotPronouns, PRONOUNS_NOT_GIVEN } from "./pilots.ts";
import { tempDir } from "./test-hero.ts";

const doc = (head: string, body = "# A pilot\n") => `---\nkind: pilot\nid: 01a25325-0000-7000-8000-0000000000aa\nname: pilot-a\n${head}---\n\n${body}`;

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

test("heroPilots lists each kind: pilot doc in kb/ by name, with its pronouns or they/them", () => {
	const hero = tempDir("katy-pilots-");
	mkdirSync(join(hero, "kb"));
	writeFileSync(join(hero, "kb", "a.md"), doc("gist: Pilot A (she/her)\n", "# Pilot A\n"));
	writeFileSync(join(hero, "kb", "b.md"), "---\nkind: pilot\nname: pilot-b\ngist: Pilot B\n---\n\n# Pilot B\n");
	writeFileSync(join(hero, "kb", "c.md"), "---\nkind: feat\nname: not-a-pilot\ngist: she/her\n---\n\n# Feat\n");
	writeFileSync(join(hero, "kb", "d.md"), "---\nkind: pilot\ngist: no name (he/him)\n---\n");
	assert.deepEqual(heroPilots(hero), [
		{ name: "pilot-a", title: "Pilot A", pronouns: "she/her", given: true },
		{ name: "pilot-b", title: "Pilot B", pronouns: PRONOUNS_NOT_GIVEN, given: false },
	]);
	assert.equal(PRONOUNS_NOT_GIVEN, "not given, use they/them");
	assert.deepEqual(heroPilots(tempDir("katy-pilots-none-")), [], "no kb: no pilots");
});
