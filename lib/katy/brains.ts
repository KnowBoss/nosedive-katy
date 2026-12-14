import { KatyError } from "./channel.ts";
import { type Effort, modeOf, readEfforts } from "./efforts.ts";
import type { Hero } from "./hero.ts";
import { isHeroMode } from "./hero-mode.ts";
import { type BrainEntry, HERO_BRAIN_KEY, listBrains, read, scrubText } from "./live-state.ts";
import { secretsOf } from "./state.ts";
import { pilotOf } from "./team.ts";

// The pilot's brains, keyed by effort id (issue: brains by effort id): the live BRAIN.md and every parked one, as
// `katy:status` lists them (`brains`) and `katy:brain <brain>` reads one. Both only read: an older katy's name-keyed
// folder, and the hero mode's under its old key `main`, is resolved in memory, and moved only by a switch or a save, under their lock.

/** The efforts a brain is matched by, and the live brain's key when no switch recorded one (the mode's effort, else the hero's). */
async function effortsOf(hero: Hero, env: NodeJS.ProcessEnv): Promise<{ efforts: Effort[]; fallback: string }> {
	const o = { main: hero.dir, pilot: await pilotOf(hero, env).catch(() => "") };
	const efforts = await readEfforts(o).catch(() => [] as Effort[]);
	const mode = await modeOf(o, efforts).catch(() => null);
	return { efforts, fallback: mode?.mode === "effort" ? mode.effort.id || mode.effort.name : HERO_BRAIN_KEY };
}

/** Every brain on this machine: the live one first, then the parked ones newest first. Read only. */
export async function brainsOf(hero: Hero, env: NodeJS.ProcessEnv): Promise<BrainEntry[]> {
	const { efforts, fallback } = await effortsOf(hero, env);
	return listBrains(hero, efforts, fallback);
}

/**
 * One brain's text by its key (as `brains` lists it: the live one first when a parked one shares its key), scrubbed as a
 * state save scrubs it: no machine-local section, no line naming a pid, a port, a localhost address or a /tmp/ path, no
 * app token (brij's or a bridge's, as a state save redacts them). Read only. An unknown or malformed key fails with
 * `no-brain`. A brain a concurrent switch moves while it is read is looked up once more, where it went.
 */
export async function readBrain(hero: Hero, env: NodeJS.ProcessEnv, key: string): Promise<{ key: string; effort: string | null; text: string }> {
	for (let attempt = 0; attempt < 2; attempt++) {
		const brains = key ? await brainsOf(hero, env) : [];
		// `main`, the hero mode's old key: while a leftover `main/` copy is kept (its text differs from the hero's), `brain main`
		// reads that copy, by its own key; else the hero's brain (`brain hero` always reads the hero's).
		const brain = brains.find((one) => one.key === key) ?? (isHeroMode(key) ? brains.find((one) => one.key === HERO_BRAIN_KEY) : undefined);
		if (!brain) break;
		const text = read(brain.path);
		if (text !== null) return { key: brain.key, effort: brain.effort, text: scrubText(text, secretsOf(hero)) };
	}
	throw new KatyError(`There is no brain under ${JSON.stringify(key)}: katy:status lists them (brains).`, 404, "no-brain");
}
