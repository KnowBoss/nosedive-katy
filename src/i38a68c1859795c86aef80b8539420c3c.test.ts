import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { i01a1336a958f71c7beec4db3195c7966 as launch, i01a135419cdf7f3ba72a31c4092c5bb5 as loadSourceCape } from "nosedive-core";

const CAPE = resolve(import.meta.dirname, "..");
const CAPE_ID = "01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1";

test("katy prints the hero it was run from", async (t) => {
	const hero = mkdtempSync(join(tmpdir(), "katy-hero-"));
	t.after(() => rmSync(hero, { recursive: true, force: true }));
	const out: string[] = [];
	const err: string[] = [];
	const cape = await loadSourceCape(CAPE, CAPE_ID, "nosedive-katy");
	const code = await launch(["katy"], { cwd: hero, capes: [cape], out: (line) => out.push(line), err: (line) => err.push(line), stdin: async () => "" });

	assert.equal(code, 0, err.join("\n"));
	assert.deepEqual(out, [`katy ran from ${hero}`]);
});
