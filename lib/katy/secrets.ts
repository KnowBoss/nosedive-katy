/**
 * Katy's one credential scrubber: every text katy writes to its log as someone's words (a pasted prompt, an echoed reply,
 * a message, question, finding, title or hint said through a command or the app) goes through {@link redactCredentials}
 * first, so a credential pasted into it is never kept nor pushed with the state. Each value becomes `<redacted>` (a PEM
 * block `<redacted private key>`); the rest of the text is kept as it was.
 *
 * The pilot's own words can be checked instead of scrubbed silently: {@link findSecrets} says what a text holds, and where,
 * from the same rules, so what an app shows the pilot and what the scrubber removes never drift apart.
 *
 * Every shape is linear on any input: literal prefixes, bounded runs, and the JWT finder ({@link jwtSpans}) by hand.
 */

const JWT_CHAR = (c: number) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
const WORD_CHAR = (c: number) => c !== 45 && JWT_CHAR(c);

/**
 * Where `text` holds a JWT, as `[start, end)` ranges: exactly where `/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g`
 * would match, in linear time. As a regex it backtracks quadratically on a run like `-eyJ-eyJ-eyJ…`: each `eyJ` rescans
 * the whole run. Here each run of JWT characters is measured once or twice: every `eyJ` in a run ends its first part at
 * the run's end, so a first part that fails once fails for them all.
 */
export function jwtSpans(text: string): Array<[number, number]> {
	const spans: Array<[number, number]> = [];
	const runEnd = (i: number) => {
		let end = i;
		while (end < text.length && JWT_CHAR(text.charCodeAt(end))) end++;
		return end;
	};
	let run = -1;
	let tried = -1;
	for (let i = text.indexOf("eyJ"); i >= 0; i = text.indexOf("eyJ", i + 1)) {
		if (i > 0 && WORD_CHAR(text.charCodeAt(i - 1))) continue;
		if (i >= run) run = runEnd(i);
		const first = run;
		if (first - (i + 3) < 5 || text[first] !== "." || first === tried) continue;
		tried = first;
		const second = runEnd(first + 1);
		if (second - (first + 1) < 5 || text[second] !== ".") continue;
		const third = runEnd(second + 1);
		if (third - (second + 1) < 5) continue;
		spans.push([i, third]);
		i = third - 1;
	}
	return spans;
}

/** How sure a match is: `certain` has a credential's own format; `maybe` reads like one, and only the pilot knows. */
export type SecretLevel = "certain" | "maybe";
/** One credential found in a text: what it looks like and where (`[start, end)`), never its value. */
export type SecretMatch = { kind: string; level: SecretLevel; start: number; end: number };

/** A shape: its credential is the group `v`, or the whole match. `ask`: too loose to scrub silently, only ever asked about. */
type Rule = { kind: string | ((value: string) => string); level: SecretLevel; re: RegExp; ask?: true };

/** Credentials known by their prefix, as one pattern: the leftmost wins, so one key inside another is one match. */
const PREFIXED = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36}|[sr]k_(?:live|test)_[A-Za-z0-9]{16,}|whsec_[A-Za-z0-9]{24,}|SG\.[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]{32,}|hf_[A-Za-z0-9]{30,}|do[opr]_v1_[a-f0-9]{64}|shp(?:at|ca|pa|ss)_[a-fA-F0-9]{32})\b/dg;
const PREFIX_KINDS: Array<[RegExp, string]> = [
	[/^gh|^github_pat_/, "GitHub token"], [/^glpat-/, "GitLab token"], [/^xox/, "Slack token"], [/^sk-ant-/, "Anthropic API key"],
	[/^sk-/, "API key"], [/^A[KS]IA/, "AWS access key"], [/^AIza/, "Google API key"], [/^npm_/, "npm token"],
	[/^[sr]k_|^whsec_/, "Stripe key"], [/^SG\./, "SendGrid key"], [/^hf_/, "Hugging Face token"], [/^do/, "DigitalOcean token"], [/^shp/, "Shopify token"],
];

/**
 * The shapes, in the order the scrubber applies them (JWTs, found by hand, come after {@link PREFIXED}). A URL's
 * `user:password@` starts only at a scheme (at most 31 characters) and `://`, its user stops at the first `:` and its
 * password at the first `/`, so each run after a `://` is scanned once.
 */
const PEM: Rule = { kind: "private key", level: "certain", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/dg };
const KEYS: Rule = { kind: (value) => PREFIX_KINDS.find(([re]) => re.test(value))?.[1] ?? "API key", level: "certain", re: PREFIXED };
const RULES: readonly Rule[] = [
	{ kind: "Authorization value", level: "maybe", re: /\bauthorization\s*[:=]\s*(?:(?:bearer|basic|token|bot)\s+)?(?<v>[^\s"'`,;]+)/dgi },
	{ kind: "bearer token", level: "maybe", re: /\bbearer\s+(?<v>[A-Za-z0-9._~+/=-]{8,})/dgi },
	{ kind: "password in a URL", level: "certain", re: /\b[a-z][a-z0-9+.-]{0,30}:\/\/(?<v>[^\s/?#@:"'`<>]+:[^\s/?#@"'`<>]+)@/dgi },
	// A signed URL's signature or credential parameter (Azure SAS, AWS and GCS presigned, OAuth tokens in a query).
	{ kind: "signed link", level: "maybe", re: /[?&](?:sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|access_token|refresh_token|id_token|client_secret)=(?<v>[^&\s#"'`<>]+)/dgi },
	// A connection string's key (Azure storage, Service Bus, Event Hubs, IoT Hub). `Password=` is a credential pair below.
	{ kind: "connection string key", level: "certain", re: /\b(?:AccountKey|SharedAccessKey|SharedAccessSignature|SharedSecret)\s*=\s*["']?(?<v>[^;\s"'`]+)/dgi },
	// The name may end an env-style one (`DB_PASSWORD=`, `GITHUB_TOKEN=`, `AWS_SECRET_ACCESS_KEY=`): `_` before it, not `\b`.
	{ kind: "password or key", level: "maybe", re: /(?<![A-Za-z0-9])(?:password|passwd|pwd|passphrase|secret|client[_-]?secret|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|token|auth[_-]?token)\b["']?\s*[:=]\s*["']?(?<v>[^\s"'`,;&]+)/dgi },
	// "my password is hunter22": only a value with a digit and something else in it, so "the password is wrong" isn't one.
	{ kind: "password or key", level: "maybe", ask: true, re: /\b(?:password|passphrase|passcode|passwd|(?:api|access|secret) key|token)\s+(?:is|was)\s{0,4}:?\s{0,4}["'`]?(?<v>(?=[^\s"'`]{0,200}\d)(?=[^\s"'`]{0,200}[^\d\s"'`.,;:!?])[^\s"'`]{4,200})/dgi },
	{ kind: "PIN", level: "maybe", ask: true, re: /\b(?:pin|pin code|passcode)\s+(?:is|was)\s{0,4}:?\s{0,4}(?<v>\d{4,8})\b/dgi },
];
/** A card number: 15 or 16 digits, grouped or not, that a card's own check digit fits ({@link cardFits}). */
const CARD = /(?<![\w.-])(?:\d[ -]?){14,15}\d(?![\w-])/g;

/** What stands for a credential rather than being one: what the scrubber leaves, a variable's name, stars. */
const PLACEHOLDER = /^(?:<redacted.*|\$[A-Z_][A-Z0-9_]*|\$\{[A-Z_][A-Z0-9_]*\}|\*{3,})$/;
const REDACTED = "<redacted>";
const REDACTED_PEM = "<redacted private key>";

type Span = [start: number, end: number];

/** Where a rule's credentials are in `text`. */
function spansOf(rule: Rule, text: string): Span[] {
	const spans: Span[] = [];
	for (const match of text.matchAll(rule.re)) {
		const [start, end] = match.indices!.groups?.v ?? match.indices![0]!;
		if (!PLACEHOLDER.test(text.slice(start, end))) spans.push([start, end]);
	}
	return spans;
}

/** `text` with each span replaced; the spans are in order and apart. */
function splice(text: string, spans: readonly Span[], by: string): string {
	let out = "";
	let at = 0;
	for (const [start, end] of spans) {
		out += text.slice(at, start) + by;
		at = end;
	}
	return at ? out + text.slice(at) : text;
}

/** The scrubber over the rules `use` picks, each over what the one before left. */
function scrub(text: string, use: (rule: Rule) => boolean): string {
	let out = splice(text, spansOf(PEM, text), REDACTED_PEM);
	out = splice(out, spansOf(KEYS, out), REDACTED);
	out = splice(out, jwtSpans(out), REDACTED);
	for (const rule of RULES) if (use(rule)) out = splice(out, spansOf(rule, out), REDACTED);
	return out;
}

/**
 * Credential shapes a text may carry, each value replaced by `<redacted>` before anything is written: API keys and tokens
 * by their prefixes, JWTs, Authorization and Bearer values, `password=` style pairs, PEM private-key blocks, connection
 * string keys, signed URLs' signatures and a URL's `user:password@`. Ids, git shas and ordinary URLs are kept.
 */
export function redactCredentials(text: string): string {
	return scrub(text, (rule) => !rule.ask);
}

/** Only the certain shapes: for a text the pilot was shown the maybes of and said to send as it is. */
export function redactCertain(text: string): string {
	return scrub(text, (rule) => rule.level === "certain");
}

/** Whether a run of digits is a card number: a card scheme's first digits and length, and its check digit (Luhn). */
function cardFits(digits: string): boolean {
	if (!(digits.length === 15 ? /^3[47]/ : /^(?:4|5[1-5]|2[2-7]|6)/).test(digits)) return false;
	let sum = 0;
	for (let at = 0; at < digits.length; at++) {
		const digit = digits.charCodeAt(digits.length - 1 - at) - 48;
		sum += at % 2 ? (digit * 2 > 9 ? digit * 2 - 9 : digit * 2) : digit;
	}
	return sum % 10 === 0;
}

/**
 * What in `text` looks like a credential, in order, overlapping matches as one (certain if any of them is). It finds all
 * that {@link redactCredentials} would change, and what is only worth asking about: "my password is …", PINs and card
 * numbers. With nothing found, the scrubber leaves the text as it is.
 */
export function findSecrets(text: string): SecretMatch[] {
	const found: SecretMatch[] = [];
	for (const rule of [PEM, KEYS, ...RULES])
		for (let [start, end] of spansOf(rule, text)) {
			// The end of the sentence isn't part of the password.
			if (rule.ask) while (end > start && ".,;:!?)".includes(text[end - 1]!)) end--;
			found.push({ kind: typeof rule.kind === "string" ? rule.kind : rule.kind(text.slice(start, end)), level: rule.level, start, end });
		}
	for (const [start, end] of jwtSpans(text)) found.push({ kind: "signed token", level: "certain", start, end });
	for (const match of text.matchAll(CARD)) if (cardFits(match[0].replace(/\D/g, ""))) found.push({ kind: "card number", level: "maybe", start: match.index, end: match.index + match[0].length });
	found.sort((a, b) => a.start - b.start || b.end - a.end);
	const out: SecretMatch[] = [];
	for (const each of found) {
		const last = out.at(-1);
		if (!last || each.start >= last.end) {
			out.push({ ...each });
			continue;
		}
		if (each.level === "certain" && last.level === "maybe") Object.assign(last, { kind: each.kind, level: each.level });
		last.end = Math.max(last.end, each.end);
	}
	return out;
}

/**
 * `text` with everything {@link findSecrets} finds replaced by `<redacted>`, and again until nothing is left to find:
 * taking one out can uncover another that ran up against it.
 */
export function removeSecrets(text: string): string {
	let out = text;
	for (let found = findSecrets(out), pass = 0; found.length && pass < 8; found = findSecrets(out), pass++)
		for (const each of found.reverse()) out = out.slice(0, each.start) + (each.kind === "private key" ? REDACTED_PEM : REDACTED) + out.slice(each.end);
	return redactCredentials(out);
}
