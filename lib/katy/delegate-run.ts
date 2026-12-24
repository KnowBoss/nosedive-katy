// `node lib/katy/delegate-run.ts <run dir>`: katy:delegate's runner (goal katy-delegate), started detached by the
// command, so it outlives it. It runs the harness to a report (resuming after usage limits), posts to the run's
// thread as katy when there is one, and frees its roster seat when it ends.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runCommand } from "./commands.ts";
import { runDelegate, type RunJob, seatOps } from "./delegate.ts";
import { findHero, heroChannel } from "./hero.ts";

const dir = process.argv[2] ?? "";
const job = JSON.parse(readFileSync(join(dir, "job.json"), "utf8")) as RunJob;
const hero = findHero(job.hero, { ...process.env, NOSEDIVE_HERO: job.hero });

/** Posts as katy (katy:say) in the run's thread, as katy's claiming session; nothing when no session claims katy. */
async function post(thread: string, text: string): Promise<unknown> {
	const presence = await heroChannel(hero).presence();
	if (!("session" in presence)) return null;
	return runCommand("say", { session: presence.session, text, thread }, { cwd: hero.dir, env: { ...process.env, NOSEDIVE_HERO: hero.dir } });
}

const status = await runDelegate(dir, { post, seat: seatOps(hero, job) });
console.log(JSON.stringify({ ok: true, run: status.run, state: status.state }));
