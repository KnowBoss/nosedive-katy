import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { ic362d20718265326b9c19190e92f3c7c as doctor } from "./ic362d20718265326b9c19190e92f3c7c.ts";

test("doctor [--harness <name>]", async () => {
	const hero = makeHero();
	const { json, failed } = await runImpl(doctor, hero, { harness: "claude-code" });
	assert.equal(failed, false, json.error);
	const ids = json.doctor.items.map((each: { id: string }) => each.id);
	assert.deepEqual(ids, ["node", "nosedive", "skill", "hooks", "user-settings", "automode"], "a hero with no remotes: no host checks");
	for (const each of json.doctor.items) assert.ok(["ok", "missing", "outdated", "unknown"].includes(each.status), each.id);
	assert.deepEqual(json.doctor.failing, json.doctor.items.filter((each: { status: string }) => each.status !== "ok").map((each: { id: string }) => each.id));
	assert.equal(json.doctor.items.find((each: { id: string }) => each.id === "hooks").fix, `NOSEDIVE_HERO=${hero} npx -y nosedive@dev katy:hook install`);
	assert.ok(!(await runImpl(doctor, hero, { harness: "codex" })).json.doctor.items.some((each: { id: string }) => each.id === "hooks"));
});
