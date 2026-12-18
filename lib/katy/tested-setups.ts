/**
 * The setups katy has been tested on, vendored in katy like the zerostars list: katy can't guarantee things work on a
 * setup it hasn't been tested on, so a different setup gets a hard ask once per session. It changes only through a
 * reviewed PR, once katy has been run on a new setup end to end; katy never fetches it.
 *
 * `harness` is the name onboard and connect take (`--harness`); `model` is matched loosely (see `modelKey`), so a
 * session's own model id (`claude-opus-5-5`) and its marketing name (`Opus 5.5`) both match `opus 5.5`.
 */
export const TESTED_SETUPS: readonly { harness: string; model: string }[] = [
	{ harness: "claude-code", model: "opus 5.5" },
];

export const TESTED_SETUPS_FILE = "lib/katy/tested-setups.ts";

/** A harness name as katy keys it: lowercase, trimmed, and `claude` is Claude Code (as harness.ts reads it). */
export function harnessKey(name: string | null | undefined): string {
	return (name ?? "").trim().toLowerCase().replace(/^claude$/, "claude-code");
}

/**
 * A model name as katy compares it: lowercase; a provider prefix (`anthropic/`, `us.anthropic.`), a bracketed variant
 * (`[1m]`), a version suffix (`-v1:0`, `@20261101`) and a date suffix (`-20261101`) dropped; the word `claude` dropped;
 * then letters and digits only. `claude-opus-5-5`, `Opus 5.5` and `anthropic/claude-opus-5.5-20261101` are all `opus55`.
 * Empty for no model.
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
 * Whether katy has been tested on `harness` with `model`. No model given is untested: katy can't tell what it runs on.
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

/**
 * The model katy's hooks saw the session run on (katy-model-drift): read from the harness's transcript (Claude Code's
 * latest main-chain assistant entry), with when it was seen; `warning`, the id of katy's message telling the pilot about
 * it, while it differs from the claim's (or the claim says none and it is untested); `warned`, each model katy has told
 * the pilot about in this session (by `modelKey`) and its message's id, so none is told twice.
 */
export type ObservedModel = { model: string; at: string; warning?: string; warned?: Record<string, string> };

/**
 * A model katy doesn't know (katy issue #138): a same-session reconnect left out `--model`, so katy carries no model
 * forward. `at`, when; `was`, the working model before it (null for none), for the pilot's words only: it is never judged. The claim
 * keeps what the hooks observed before (its warnings, and so that a later `--model` can't talk past it), but judges
 * nothing by it until a connect says a model or the hooks observe one again.
 */
export type ModelUnknown = { at: string; was: string | null };

/** The model before an unknown one, in the pilot's words: "it ran on <was> before", or "no model was known before". */
export function ranBefore(unknown: ModelUnknown | null | undefined): string {
	return unknown?.was ? `it ran on ${unknown.was} before` : "no model was known before";
}

/**
 * Whether the claim's model is unknown since a reconnect that left out `--model` (`modelUnknown`), with nothing said or
 * observed since: the untested-setup gate refuses publishing until a connect says the model or the pilot says to continue.
 */
export function modelUnknown(claim: { modelUnknown?: ModelUnknown } | null | undefined): boolean {
	return Boolean(claim?.modelUnknown);
}

/** Whether an observed model differs from the self-reported one: both known and not the same model (`modelKey`). */
export function drifted(claimed: string | null | undefined, observed: string | null | undefined): boolean {
	const said = modelKey(claimed);
	const seen = modelKey(observed);
	return Boolean(said && seen && said !== seen);
}

/**
 * The model katy judges a session by: the one its hooks observed, else the one it said (`--model`); empty for none, and
 * while it is unknown since a reconnect that left out `--model` (`modelUnknown`).
 */
export function workingModel(claim: { model?: string; observed?: ObservedModel; modelUnknown?: ModelUnknown } | null | undefined): string {
	if (claim?.modelUnknown) return "";
	return claim?.observed?.model || claim?.model || "";
}

/**
 * The session's model as `katy:status` shows it (an app's /katy view): the harness, the self-reported (`claimed`) and the
 * observed model, the working one and where it comes from, and whether they differ (with the warning's id). Null with
 * no claim. A harness whose hooks read no transcript has no observed model, so its working model is self-reported.
 * `source` is `unknown` with no working model at all; `unknown` says since when and the model before it, while a
 * reconnect that left out `--model` is why (`modelUnknown`; `observed` is then the model seen before it, judged by nothing).
 */
export function modelView(claim: { harness: string; model?: string; observed?: ObservedModel; modelUnknown?: ModelUnknown } | null | undefined) {
	if (!claim) return null;
	const observed = claim.observed?.model || null;
	const working = workingModel(claim) || null;
	return {
		harness: claim.harness,
		claimed: claim.model || null,
		observed,
		observedAt: observed ? claim.observed!.at : null,
		working,
		source: !working ? "unknown" as const : observed ? "observed" as const : "self-reported" as const,
		drift: drifted(claim.model, observed),
		warning: claim.observed?.warning ?? null,
		unknown: claim.modelUnknown ? { at: claim.modelUnknown.at, was: claim.modelUnknown.was } : null,
	};
}
