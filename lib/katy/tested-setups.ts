/**
 * The setups katy has been tested on, vendored in katy like the zerostars list (Dan Stace, 2026-12-10: "katy has only been
 * tested with claude code and opus 5.5. should we add a hard ask if a pilot tries to run a different setup? since we
 * can't guarantee things will work"; then he chose "Hard ask once per session"). It changes only through a reviewed PR,
 * once katy has been run on a new setup end to end; katy never fetches it.
 *
 * `harness` is the name onboard and connect take (`--harness`); `model` is matched loosely (see `modelKey`), so a
 * session's own model id (`claude-opus-5-5`) and its marketing name (`Opus 5.5`) both match `opus 5.5`.
 */
export const TESTED_SETUPS: readonly { harness: string; model: string }[] = [
	{ harness: "claude-code", model: "opus 5.5" },
];

export const TESTED_SETUPS_FILE = "lib/katy/tested-setups.ts";

/**
 * A harness name as katy keys it, here and in harness.ts's notes: lowercase, trimmed, spaces and underscores as dashes,
 * and `claude` is Claude Code: `Claude Code`, `claude_code` and `claude` are all `claude-code`.
 */
export function harnessKey(name: string | null | undefined): string {
	return (name ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/^claude$/, "claude-code");
}

/**
 * A model name as katy compares it: lowercase; a provider prefix (`anthropic/`, `us.anthropic.`), a bracketed variant
 * (`[1m]`), a version suffix (`-v1:0`, `@20261101`) and a date suffix (`-20261101`) dropped; the word `claude` dropped;
 * then letters and digits only. `claude-opus-5-5`, `Opus 5.5` and `anthropic/claude-opus-5.5-20261101` are all `opus55`.
 * An alias (`opus`, `claude-opus-latest`) keeps its own key, which matches no tested model (see `isModelAlias`). Empty
 * for no model.
 */
export function modelKey(name: string | null | undefined): string {
	let text = (name ?? "").trim().toLowerCase();
	text = text.replace(/\[[^\]]*\]/g, "");
	text = text.replace(/^.*\//, "");
	text = text.replace(/^(?:[a-z]{2,4}\.)?anthropic\./, "");
	text = text.replace(/[@:].*$/, "").replace(/-v\d+$/, "");
	text = text.replace(/[-_. ]?\d{8}$/, "");
	text = text.replace(/\bclaude\b/g, "");
	return text.replace(/[^a-z0-9]+/g, "");
}

/**
 * Whether a model name is an alias, not an id: a bare family (`opus`, `sonnet`, `haiku`), with or without a variant
 * (`opus[1m]`) or provider prefix (`bedrock/opus`), or anything `latest`. What an alias runs on moves (a new Opus ships;
 * Bedrock, Vertex and `ANTHROPIC_DEFAULT_OPUS_MODEL` remap it), so it never counts as tested: the session is asked for
 * its exact id.
 */
export function isModelAlias(name: string | null | undefined): boolean {
	const key = modelKey(name);
	return /latest/.test(key) || /^(?:opus|sonnet|haiku)$/.test(key);
}

/** A setup's words for the pilot: "claude-code with claude-opus-5-5", or "codex with no model given". */
export function describeSetup(harness: string, model: string | null): string {
	return `${harness || "an unnamed harness"} with ${model ? model : "no model given"}`;
}

export type SetupCheck = {
	/**
	 * `tested`; `untested`, a harness or model katy hasn't been tested on (the pilot's hard ask); or `unknown`, the session
	 * didn't say its harness or model: katy asks the session to say it (`hint`), never the pilot, and refuses nothing.
	 */
	status: "tested" | "untested" | "unknown";
	tested: boolean;
	harness: string;
	model: string | null;
	/** The tested setups, for the pilot to see what katy knows. */
	known: { harness: string; model: string }[];
	/** Only for an untested setup: what katy asks the pilot first, word for word. */
	ask?: string;
	/** For an unknown one, and an untested alias: what the session should do (rerun with its harness and exact model id). */
	hint?: string;
};

/**
 * Whether katy has been tested on `harness` with `model`. A harness not given, or a tested harness with no model given,
 * is `unknown`: katy asks the session to say it, never the pilot. A model alias (`isModelAlias`) is `untested`, so the
 * pilot's hard ask and the gate hold, with a `hint` telling the session to give its exact id instead. An untested harness, with or without a model, is
 * `untested`, as is a tested harness with an untested model.
 */
export function checkSetup(harness: string | null | undefined, model: string | null | undefined): SetupCheck {
	const said = harnessKey(harness);
	const h = said === "unknown" || said === "<harness>" ? "" : said;
	const m = (model ?? "").trim() || null;
	const key = modelKey(m);
	const known = TESTED_SETUPS.map((setup) => ({ ...setup }));
	const harnessTested = TESTED_SETUPS.some((setup) => harnessKey(setup.harness) === h);
	// What the session didn't say isn't a setup katy can judge: a skill or a claim from before --model asks the session, never the pilot.
	if (harnessTested && key && isModelAlias(m)) {
		// Untested, so the hard ask and the gate hold as for any untested model; the hint lets the session clear it by giving its id.
		return { status: "untested", tested: false, harness: h, model: m, known, ask: `katy hasn't been tested on ${describeSetup(h, m)}; things may break. Continue?`, hint: `${m} is an alias, not a model id: what it runs on moves (a new release, Bedrock, Vertex, ANTHROPIC_DEFAULT_OPUS_MODEL). Rerun katy:onboard and katy:connect with --model <the exact model id your harness runs you as>; on a tested model the ask is gone.` };
	}
	if (!h || (harnessTested && !key)) {
		return { status: "unknown", tested: false, harness: h, model: m, known, hint: `Say what you run on: rerun katy:onboard (and katy:connect) with --harness <your harness>${m ? "" : " --model <the model id your harness runs you as>"}; it is a self-report, so give your own exact id. Don't ask the pilot.` };
	}
	if (harnessTested && TESTED_SETUPS.some((setup) => harnessKey(setup.harness) === h && modelKey(setup.model) === key)) return { status: "tested", tested: true, harness: h, model: m, known };
	return { status: "untested", tested: false, harness: h, model: m, known, ask: `katy hasn't been tested on ${describeSetup(h, m)}; things may break. Continue?` };
}

/** The pilot's yes to an untested setup, for one katy session: which setup, and when. */
export type SetupConfirm = { at: string; harness: string; model: string | null };

/** Whether `confirm` is the pilot's yes for this very setup (a later model or harness asks again). */
export function confirms(confirm: SetupConfirm | null | undefined, harness: string | null | undefined, model: string | null | undefined): boolean {
	if (!confirm) return false;
	return harnessKey(confirm.harness) === harnessKey(harness) && modelKey(confirm.model) === modelKey(model);
}
