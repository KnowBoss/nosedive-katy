/**
 * Katy's one credential scrubber: every text katy writes to its log as someone's words (a pasted prompt, an echoed reply,
 * a message, question, finding, title or hint said through a command or the app) goes through {@link redactCredentials}
 * first, so a credential pasted into it is never kept nor pushed with the state. Each value becomes `<redacted>` (a PEM
 * block `<redacted private key>`); the rest of the text is kept as it was.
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

/** `text` with each JWT replaced by `<redacted>`, where {@link jwtSpans} finds them. */
function redactJwts(text: string): string {
	let out = "";
	let at = 0;
	for (const [start, end] of jwtSpans(text)) {
		out += `${text.slice(at, start)}<redacted>`;
		at = end;
	}
	return at ? out + text.slice(at) : text;
}

/**
 * A URL's `user:password@`, any length. Linear: a match starts only at a scheme (at most 31 characters) and `://`, the
 * user part stops at the first `:` and the password at the first `/`, so each run after a `://` is scanned once.
 */
const URL_CREDENTIALS = /\b([a-z][a-z0-9+.-]{0,30}:\/\/)[^\s/?#@:"'`<>]+:[^\s/?#@"'`<>]+@/gi;
/** A signed URL's signature or credential parameter (Azure SAS, AWS and GCS presigned, OAuth tokens in a query). */
const SIGNED_PARAM = /([?&](?:sig|signature|x-amz-signature|x-amz-credential|x-amz-security-token|x-goog-signature|x-goog-credential|access_token|refresh_token|id_token|client_secret)=)[^&\s#"'`<>]+/gi;
/** A connection string's key (Azure storage, Service Bus, Event Hubs, IoT Hub). `Password=` is a credential pair below. */
const CONNECTION_KEY = /(\b(?:AccountKey|SharedAccessKey|SharedAccessSignature|SharedSecret)\s*=\s*["']?)[^;\s"'`]+/gi;

/**
 * Credential shapes a text may carry, each value replaced by `<redacted>` before anything is written: API keys and tokens
 * by their prefixes, JWTs, Authorization and Bearer values, `password=` style pairs, PEM private-key blocks, connection
 * string keys, signed URLs' signatures and a URL's `user:password@`. Ids, git shas and ordinary URLs are kept.
 */
export function redactCredentials(text: string): string {
	const keys = text
		.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g, "<redacted private key>")
		.replace(/\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35}|npm_[A-Za-z0-9]{36})\b/g, "<redacted>");
	return redactJwts(keys)
		.replace(/(\bauthorization\s*[:=]\s*)(?:(bearer|basic|token|bot)\s+)?[^\s"'`,;]+/gi, (_all, lead: string, scheme?: string) => `${lead}${scheme ? `${scheme} ` : ""}<redacted>`)
		.replace(/(\bbearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, "$1<redacted>")
		.replace(URL_CREDENTIALS, "$1<redacted>@")
		.replace(SIGNED_PARAM, "$1<redacted>")
		.replace(CONNECTION_KEY, "$1<redacted>")
		// The name may end an env-style one (`DB_PASSWORD=`, `GITHUB_TOKEN=`, `AWS_SECRET_ACCESS_KEY=`): `_` before it, not `\b`.
		.replace(/((?<![A-Za-z0-9])(?:password|passwd|pwd|passphrase|secret|client[_-]?secret|api[_-]?key|access[_-]?key|secret[_-]?key|private[_-]?key|token|auth[_-]?token)\b["']?\s*[:=]\s*["']?)[^\s"'`,;&]+/gi, "$1<redacted>");
}
