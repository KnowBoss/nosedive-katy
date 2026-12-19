// katy:delegate's codex adapter (goal katy-delegate).
//
// `codex exec -m <model> -C <tree> -s workspace-write -c sandbox_workspace_write.network_access=true [--add-dir <dir>]...
// -o <report.md> "<brief>"`, stdin closed (codex would read it as more prompt). After a usage limit, the same session
// goes on with `codex exec resume --last -m <model> "<message>"`, run in the tree (resume --last picks the newest
// session started there).

import type { Adapter, AdapterJob } from "./delegate-harness.ts";

export const CODEX_RESUME = "The usage limit has reset: carry on with the brief where you left off, then finish with the report it asks for.";

const network = ["-c", "sandbox_workspace_write.network_access=true"];
const addDirs = (job: AdapterJob) => job.dirs.flatMap((dir) => ["--add-dir", dir]);

export const codex: Adapter = {
	name: "codex",
	defaultModel: "gpt-5.6-sol",
	start: (job) => ({
		cmd: "codex",
		args: ["exec", "-m", job.model, "-C", job.tree, "-s", "workspace-write", ...network, ...addDirs(job), "-o", job.reportFile, job.brief],
		env: {},
		cwd: job.tree,
	}),
	resume: (job) => ({
		cmd: "codex",
		args: ["exec", "resume", "--last", "-m", job.model, "-c", "sandbox_mode=workspace-write", ...network, "-o", job.reportFile, CODEX_RESUME],
		env: {},
		cwd: job.tree,
	}),
	// codex writes its final message to -o itself.
	report: () => null,
	// codex has no model list to ask: an unknown model fails its first turn, and the run's status says so.
	checkModel: async () => null,
};
