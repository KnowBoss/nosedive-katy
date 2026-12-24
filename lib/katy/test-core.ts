import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { useCore } from "./subjects.ts";

// Katy's tests reach core's commit-subjects functions (lib/katy/subjects.ts) as katy does when core runs it: through a
// built core, here the nosedive-core checkout next to this one that `npm run core-types` makes (tsconfig's paths name
// the same two), or the checkout NOSEDIVE_CORE_DIR names. With none, the tests that need it fail saying so.

const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** The nosedive-core checkout the tests use, built (its dist/core.js there), else null. */
export const CORE_DIR = [process.env.NOSEDIVE_CORE_DIR, join(repo, "..", "nosedive-core"), join(repo, "..", "core")].find((dir): dir is string => !!dir && existsSync(join(dir, "dist", "core.js"))) ?? null;

/** That core's built module: core's public entry, which katy passes as the running core. */
export const TEST_CORE: Record<string, unknown> | null = CORE_DIR ? ((await import(pathToFileURL(join(CORE_DIR, "dist", "core.js")).href)) as Record<string, unknown>) : null;

useCore(TEST_CORE);
