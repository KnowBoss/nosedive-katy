import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCmd, type Runner } from "./pr.ts";

// Diagrams as images (goal katy-pr-diagrams): Azure DevOps renders no mermaid in a PR description, so katy:pr --ensure
// draws each diagram to a PNG with mermaid-cli (`mmdc`) and uploads it to the PR. GitHub renders mermaid itself.

/** Draws a mermaid source to PNG bytes, or says why it couldn't; never throws. */
export type DiagramRenderer = (source: string) => Promise<{ ok: true; bytes: Buffer } | { ok: false; hint: string }>;

/** The hint when mmdc isn't installed. */
export const MMDC_MISSING = "mermaid-cli isn't installed (npm i -g @mermaid-js/mermaid-cli): Azure DevOps shows each diagram as a link to its doc until it is";

/** mermaid-cli on PATH (`mmdc`, or `KATY_MMDC`'s command), headless Chromium without its sandbox (a VM, CI). */
export function mmdcRenderer(run: Runner = runCmd, cmd = process.env.KATY_MMDC || "mmdc"): DiagramRenderer {
	return async (source) => {
		const dir = mkdtempSync(join(tmpdir(), "katy-mmdc-"));
		try {
			writeFileSync(join(dir, "in.mmd"), source);
			writeFileSync(join(dir, "puppeteer.json"), JSON.stringify({ args: ["--no-sandbox"] }));
			let r: Awaited<ReturnType<Runner>>;
			try {
				r = await run(cmd, ["-q", "-i", join(dir, "in.mmd"), "-o", join(dir, "out.png"), "-b", "white", "-s", "2", "-p", join(dir, "puppeteer.json")]);
			} catch (e) {
				r = { code: 1, stdout: "", stderr: (e as Error).message };
			}
			if (r.code === "ENOENT") return { ok: false, hint: MMDC_MISSING };
			if (r.code === "TIMEOUT") return { ok: false, hint: "mermaid-cli timed out drawing a diagram" };
			if (r.code !== 0) return { ok: false, hint: `mermaid-cli couldn't draw a diagram: ${(r.stderr || r.stdout).trim().split("\n").pop()?.slice(0, 200) ?? ""}` };
			try {
				return { ok: true, bytes: readFileSync(join(dir, "out.png")) };
			} catch {
				return { ok: false, hint: "mermaid-cli drew no image" };
			}
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	};
}
