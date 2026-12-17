import assert from "node:assert/strict";
import { test } from "node:test";
import { legacyLead, readEffortRoot } from "./effort-root.ts";
import { parseEffort as effortsParse } from "./efforts.ts";
import { parseEffort as findWorkParse } from "./find-work.ts";

// One parser for an effort root, shared by efforts.ts and find-work.ts: the lead rule, the deprecated names still read,
// and meta read from the `meta:` block only.

const doc = (id: string, meta: string, extra = "") => `---\nkind: katy:effort\nid: ${id}\nname: alpha\ngist: "g"\n${extra}meta:\n${meta}  hero-branch: nosedive/effort/alpha\n---\n\n# Alpha\n`;

const quiet = <T>(run: (warned: string[]) => T): T => {
	const warned: string[] = [];
	const sink = legacyLead.warn;
	legacyLead.warn = (line) => void warned.push(line);
	try {
		return run(warned);
	} finally {
		legacyLead.warn = sink;
	}
};

test("readEffortRoot: meta.lead, else the deprecated meta.pilot (warned once per doc), lead winning; no lead is no effort", () =>
	quiet((warned) => {
		assert.equal(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002a1", "  lead: sam\n"), "a.md")!.lead, "sam");
		const old = readEffortRoot(doc("01a25000-0000-7000-8000-0000000002a2", "  pilot: alex\n"), "b.md")!;
		assert.deepEqual([old.lead, old.deprecated], ["alex", ["pilot"]]);
		readEffortRoot(doc("01a25000-0000-7000-8000-0000000002a2", "  pilot: alex\n"), "b.md");
		assert.equal(warned.length, 1, "warned once for the doc, however often read");
		assert.match(warned[0]!, /b\.md \(01a25000-0000-7000-8000-0000000002a2\) names its lead as meta\.pilot/);
		const both = readEffortRoot(doc("01a25000-0000-7000-8000-0000000002a3", "  pilot: alex\n  lead: sam\n"), "c.md")!;
		assert.deepEqual([both.lead, both.deprecated], ["sam", []]);
		assert.equal(warned.length, 1, "a root with meta.lead is never warned of");
		assert.equal(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002a4", ""), "d.md"), null);
		readEffortRoot(doc("01a25000-0000-7000-8000-0000000002a5", "  pilot: alex\n"), "");
		assert.equal(warned.at(-1), "katy: effort root 01a25000-0000-7000-8000-0000000002a5 names its lead as meta.pilot, which is deprecated: rename it meta.lead (a later katy drops the fallback)", "with no path, the id alone");
	}));

test("readEffortRoot reads meta from the meta: block only: a lead, branch, stage or find-work list outside it is not meta", () =>
	quiet(() => {
		// A block-scalar gist and a links block whose indented lines look like meta keys.
		const decoy = "summary: |\n  lead: mallory\n  stage: verify\n  hero-pr: 99\nlinks:\n  - kb/x.md:\n      rel: parent.feat\n";
		const e = readEffortRoot(doc("01a25000-0000-7000-8000-0000000002b1", "  lead: sam\n", decoy), "e.md")!;
		assert.deepEqual([e.lead, e.stage, e.heroPr], ["sam", "design", null]);
		assert.equal(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002b2", "", "summary: |\n  lead: mallory\n"), "f.md"), null, "a lead outside meta names no lead");
		const listOutside = "other:\n  find-work:\n    - key: x\n      label: X\n      hint: h\n";
		assert.deepEqual(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002b3", "  lead: sam\n", listOutside), "g.md")!.findWork, [], "a find-work list outside meta isn't the effort's");
		const own = "  lead: sam\n  find-work:\n    - key: docs\n      label: Docs\n      hint: \"Write them\"\n";
		assert.deepEqual(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002b4", own), "h.md")!.findWork, [{ key: "docs", label: "Docs", hint: "Write them" }]);
		assert.deepEqual(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002b5", own.replace("find-work:", "other:")), "h.md")!.findWork, [], "rows under another meta key aren't find work's");
		const after = `${own}  other:\n    - key: x\n      label: X\n      hint: h\n`;
		assert.deepEqual(readEffortRoot(doc("01a25000-0000-7000-8000-0000000002b6", after), "h.md")!.findWork.map((c) => c.key), ["docs"], "the list ends at the next meta key");
	}));

test("readEffortRoot reads CRLF docs and only katy's or the bridge's effort kind", () =>
	quiet(() => {
		const text = doc("01a25000-0000-7000-8000-0000000002c1", "  lead: sam\n  stage: verify\n");
		assert.equal(readEffortRoot(text.replace(/\n/g, "\r\n"), "i.md")!.stage, "verify");
		for (const kind of ["katy:effort", "effort", "bridge:effort"]) assert.equal(readEffortRoot(text.replace("kind: katy:effort", `kind: ${kind}`), "i.md")?.name, "alpha", kind);
		assert.equal(readEffortRoot(text.replace("kind: katy:effort", "kind: other:effort"), "i.md"), null);
		assert.equal(readEffortRoot("no front matter", "i.md"), null);
	}));

test("efforts.ts and find-work.ts read a root alike: the same name, id, lead, branch, PR, stage and list", () =>
	quiet(() => {
		const url = "https://github.com/example-owner/example-hero/pull/7";
		const own = "  find-work:\n    - key: docs\n      label: Docs\n      hint: h\n";
		for (const meta of ["  lead: sam\n", "  pilot: alex\n", "  pilot: alex\n  lead: sam\n", ""]) {
			const text = doc("01a25000-0000-7000-8000-0000000002d1", `${meta}  stage: implement\n  hero-pr: ${url}\n${own}`);
			const a = effortsParse(text, "efforts/alpha/x.md");
			const b = findWorkParse(text, "efforts/alpha/x.md");
			assert.equal(!!a, !!b, `both or neither read ${JSON.stringify(meta)}`);
			if (!a || !b) continue;
			assert.deepEqual(b, { name: a.name, id: a.id, lead: a.lead, branch: a.branch, heroPr: a.heroPr, heroPrUrl: a.heroPrUrl, stage: a.stage, findWork: a.findWork });
		}
	}));
