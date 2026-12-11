import { KatyError } from "./channel.ts";
import { type Effort, modeOf, readEfforts } from "./efforts.ts";
import type { Hero } from "./hero.ts";
import { type BrainEntry, listBrains, MAIN_KEY, read, scrubText } from "./live-state.ts";
import { secretsOf } from "./state.ts";
import { pilotOf } from "./team.ts";

// The pilot's brains, keyed by effort id (issue: brains by effort id): the live BRAIN.md and every parked one, as
// `katy:status` lists them (`brains`) and `katy:brain <key>` reads one.

/** The efforts a brain is matched by, and the live brain's key when no switch recorded one (the mode's effort, else main). */
async function effortsOf(hero: Hero, env: NodeJS.ProcessEnv): Promise<{ efforts: Effort[]; fallback: string }> {
	const o = { main: hero.dir, pilot: await pilotOf(hero, env).catch(() => "") };
	const efforts = await readEfforts(o).catch(() => [] as Effort[]);
	const mode = await modeOf(o, efforts).catch(() => null);
	return { efforts, fallback: mode?.mode === "effort" ? mode.effort.id || mode.effort.name : MAIN_KEY };
}

/** Every brain on this machine: the live one first, then the parked ones newest first; older name-keyed ones migrate first. */
export async function brainsOf(hero: Hero, env: NodeJS.ProcessEnv): Promise<BrainEntry[]> {
	const { efforts, fallback } = await effortsOf(hero, env);
	return listBrains(hero, efforts, fallback);
}

/**
 * One brain's text by its key (as `brains` lists it: the live one first when a parked one shares its key), scrubbed as a
 * state save scrubs it: no machine-local section, no line naming a pid, a port, a localhost address or a /tmp/ path, no
 * token. Read only. An unknown key fails with `no-brain`.
 */
export async function readBrain(hero: Hero, env: NodeJS.ProcessEnv, key: string): Promise<{ key: string; effort: string | null; text: string }> {
	const brain = (await brainsOf(hero, env)).find((one) => one.key === key);
	const text = brain ? read(brain.path) : null;
	if (!brain || text === null) throw new KatyError(`There is no brain under ${JSON.stringify(key)}: katy:status lists them (brains).`, 404, "no-brain");
	return { key: brain.key, effort: brain.effort, text: scrubText(text, secretsOf(hero)) };
}
