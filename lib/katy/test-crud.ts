import { KATY_CAPE_ID, type KindPin } from "./canonical-kind.ts";
import { effortMint } from "./effort-mint.ts";
import { uuid7 } from "./efforts.ts";

// Tests make efforts with no nosedive core to run, so core's crud is stood in for: this writes an effort root as
// `nosedive crud katy:effort <gist> --name <name> --meta <lead, hero-branch>` writes it in a hero wearing katy (the text a
// real run printed: effort-mint.test.ts), and installs itself as katy:effort --new's minter for every test that imports
// the test helpers. Production katy never writes this text: core does.

/** The pin crud wrote for katy's effort kind in a real run: the version and schema digest core recorded for it. */
export const TEST_PIN: KindPin = { version: "43f3d82673395e183237dc36dbd04dacc806cafb", schema: "af9d30edd980" };

/** An effort root as core's crud mints it, pinned to `pin`. */
export function effortDoc(e: { id: string; name: string; lead: string; branch: string; gist: string }, pin: KindPin = TEST_PIN): string {
	return `---\nkind: effort\nid: ${e.id}\nname: ${e.name}\ngist: ${JSON.stringify(e.gist)}\nscopes:\n  - ${KATY_CAPE_ID}:\n      canonical: true\n      version: ${pin.version}\n      schema: ${pin.schema}\nmeta:\n  lead: ${e.lead}\n  hero-branch: ${e.branch}\n---\n\n# ${e.name[0]!.toUpperCase()}${e.name.slice(1).replace(/-/g, " ")}\n`;
}

effortMint.mint = async (_main, seed) => {
	const id = uuid7();
	return { id, text: effortDoc({ id, ...seed }) };
};
