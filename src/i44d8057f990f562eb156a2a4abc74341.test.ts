import assert from "node:assert/strict";
import { test } from "node:test";
import { makeHero, runImpl } from "../lib/katy/test-hero.ts";
import { i44d8057f990f562eb156a2a4abc74341 as tell } from "./i44d8057f990f562eb156a2a4abc74341.ts";
import { i46ef5f981c2b5f1e82f2c88ba4739227 as thread } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

test("tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>] [--effort <name>]", async () => {
	const hero = makeHero();
	const told = await runImpl(tell, hero, { text: "what's next?", pilot: "test-pilot", via: "bridge" });
	assert.equal(told.json.ok, true, "the pilot can tell katy something while katy is disconnected");
	const reply = await runImpl(tell, hero, { text: "and then?", pilot: "test-pilot", thread: told.json.id });
	assert.equal(reply.json.ok, true);
	const items = (await runImpl(thread, hero)).json.items;
	assert.deepEqual(items.map((i: { status: string }) => i.status), ["queued", "queued"]);
	assert.equal(items[1].thread, told.json.id);
	assert.equal((await runImpl(tell, hero, { text: "x" })).json.code, "invalid");
	assert.equal((await runImpl(tell, hero, { text: "tidy the kb", pilot: "test-pilot", effort: "main" })).json.effort, null, "--effort main starts a thread in main");
});

test("tell binds --images as one comma-separated value, as nosedive does", async () => {
	const { mkdirSync, writeFileSync } = await import("node:fs");
	const { join } = await import("node:path");
	const { hookedHero } = await import("../lib/katy/test-hero.ts");
	const setup = await hookedHero();
	const images = join(setup.hero, ".nosedive", "local", "katy", "images");
	mkdirSync(images, { recursive: true });
	writeFileSync(join(images, "a.png"), "a");
	writeFileSync(join(images, "b.webp"), "b");
	const { json } = await runImpl(tell, setup.hero, { text: "two shots", pilot: "test-pilot", images: "a.png,b.webp" });
	assert.equal(json.ok, true, json.error);
	const [got] = await setup.wait();
	assert.deepEqual(got!.images, [join(images, "a.png"), join(images, "b.webp")]);
});
