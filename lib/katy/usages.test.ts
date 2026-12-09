import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { COMMANDS } from "./commands.ts";
import { frontMatter } from "./hero.ts";

const kb = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "kb");
const actions = readdirSync(kb).map((file) => readFileSync(join(kb, file), "utf8")).filter((text) => frontMatter(text, "kind") === "action");

test("each action doc's usages are the ones katy's command serves", () => {
	for (const text of actions) {
		const name = frontMatter(text, "name")!;
		const usages = [...text.matchAll(/^ {4}- (.+)$/gm)].map((match) => match[1]!);
		if (name === "rpc") continue;
		const command = COMMANDS.find((each) => each.name === name);
		assert.ok(command, `katy has a command ${name}`);
		assert.deepEqual(usages, command.usage.split(" | "), `${name}'s usages`);
	}
});

test("usages keep nosedive's grammar: `...` only after an <argument> or a --family:<key>", () => {
	for (const command of COMMANDS) {
		for (const usage of command.usage.split(" | ")) {
			for (const match of usage.matchAll(/(\S+)\.\.\./g)) {
				const before = match[1]!;
				const ok = /^<[a-z-]+>$/.test(before) || /^\[--[a-z-]+:<[a-z-]+> <[a-z-]+>\]$/.test(`${usage.slice(usage.lastIndexOf("[", match.index!), match.index! + before.length)}`);
				assert.ok(ok, `${usage}: \`...\` follows ${before}`);
			}
		}
	}
});
