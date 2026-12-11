import assert from "node:assert/strict";
import { test } from "node:test";
import { runCommand } from "../lib/katy/commands.ts";
import { makeHero, runImpl, startApp } from "../lib/katy/test-hero.ts";
import { ifb37dc3372d3561c94e9ed582508641b as connect } from "./ifb37dc3372d3561c94e9ed582508641b.ts";
import { i44d8057f990f562eb156a2a4abc74341 as tell } from "./i44d8057f990f562eb156a2a4abc74341.ts";
import { id23890af49fc5bb3af71a979f80a99b0 as wait } from "./id23890af49fc5bb3af71a979f80a99b0.ts";
import { i4ceec6f90aee5882a32e6fd78f785d5f as withdraw } from "./i4ceec6f90aee5882a32e6fd78f785d5f.ts";

test("withdraw <id>", async () => {
	const hero = makeHero();
	startApp(hero);
	await runImpl(connect, hero, { session: "s1", mode: "hook" });
	const a = (await runImpl(tell, hero, { text: "oops", pilot: "test-pilot" })).json.id;
	assert.equal((await runImpl(withdraw, hero, { id: a })).json.withdrawn, true);
	assert.deepEqual((await runImpl(wait, hero, { session: "s1", timeout: "0" })).json.inbound, [], "a withdrawn message is never handed over");
	// Delivered but not heard: retracted, and katy's next wait hands over a retract.
	const b = (await runImpl(tell, hero, { text: "take this back", pilot: "test-pilot" })).json.id;
	await runImpl(wait, hero, { session: "s1", timeout: "1" });
	const retracted = (await runImpl(withdraw, hero, { id: b })).json;
	assert.deepEqual([retracted.withdrawn, retracted.retracted], [true, true]);
	const told = (await runImpl(wait, hero, { session: "s1", timeout: "1" })).json.inbound;
	assert.deepEqual(told.map((item: { kind: string; message: string }) => [item.kind, item.message]), [["retract", b]]);
	// Heard: refused with read.
	const c = (await runImpl(tell, hero, { text: "keep", pilot: "test-pilot" })).json.id;
	await runImpl(wait, hero, { session: "s1", timeout: "1" });
	await runCommand("ack", { session: "s1", ids: [c] }, { cwd: hero });
	assert.equal((await runImpl(withdraw, hero, { id: c })).json.code, "read");
});
