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
 * A harness name as katy keys it: lowercase, trimmed, spaces and underscores as dashes, and `claude` is Claude Code (as
 * harness.ts reads it): `Claude Code`, `claude_code` and `claude` are all `claude-code`.
 */
export function harnessKey(name: string | null | undefined): string {
	return (name ?? "").trim().toLowerCase().replace(/[\s_]+/g, "-").replace(/^claude$/, "claude-code");
}

/**
 * A model name as katy compares it: lowercase; a provider prefix (`anthropic/`, `us.anthropic.`), a bracketed variant
 * (`[1m]`), a version suffix (`-v1:0`, `@20261101`) and a date suffix (`-20261101`) dropped; the word `claude` dropped;
 * a `latest` suffix dropped; then letters and digits only. `claude-opus-5-5`, `Opus 5.5`, `claude-opus-5-5-latest` and
 * `anthropic/claude-opus-5.5-20261101` are all `opus55`; so is the alias `opus`, while one opus is tested (an alias of a
 * family with none, or several, tested stays as said). Empty for no model.
 */
export function modelKey(name: string | null | undefined): string {
	let text = (name ?? "").trim().toLowerCase();
	text = text.replace(/\[[^\]]*\]/g, "");
	text = text.replace(/^.*\//, "");
	text = text.replace(/^(?:[a-z]{2,4}\.)?anthropic\./, "");
	text = text.replace(/[@:].*$/, "").replace(/-v\d+$/, "");
	text = text.replace(/[-_. ]?\d{8}$/, "");
	text = text.replace(/[-_. ]?latest$/, "");
	text = text.replace(/\bclaude\b/g, "");
	const key = text.replace(/[^a-z0-9]+/g, "");
	// A family alias (`opus`, `sonnet`, `haiku`, as a harness takes it) is the tested model of that family, when exactly one is.
	if (/^(?:opus|sonnet|haiku)$/.test(key)) {
		const tested = [...new Set(TESTED_SETUPS.map((setup) => modelKey(setup.model)).filter((each) => each.startsWith(key) && each !== key))];
		if (tested.length === 1) return tested[0]!;
	}
	return key;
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
	/** Only for an unknown one: what the session should do (rerun with its harness and model). */
	hint?: string;
};

/**
 * Whether katy has been tested on `harness` with `model`. A harness not given, or a tested harness with no model given,
 * is `unknown`: katy asks the session to say it, never the pilot. An untested harness, with or without a model, is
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
