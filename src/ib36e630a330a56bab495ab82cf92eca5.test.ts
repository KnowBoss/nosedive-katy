import assert from "node:assert/strict";
import { test } from "node:test";
import { searchLines } from "./ib36e630a330a56bab495ab82cf92eca5.ts";

test("search output is one stable line-oriented block per document", () => {
	const rows = searchLines([
		{ repo: "home", repoQuid: "repo-1", quid: "doc-1", path: "kb/doc-1.md", kind: "memo", name: "one", gist: "first", title: "One", excerpt: "hit one" },
		{ repo: "data", repoQuid: "repo-2", quid: "doc-2", path: "notes/doc-2.md", kind: "memo", name: "two", gist: "second", title: "Two", excerpt: "hit two" },
	]);
	assert.deepEqual(rows, [
		"repo home (repo-1)", "quid doc-1", "path kb/doc-1.md", "gist first", "excerpt hit one",
		"", "repo data (repo-2)", "quid doc-2", "path notes/doc-2.md", "gist second", "excerpt hit two",
	]);
});
