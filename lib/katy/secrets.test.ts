import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createKatyChannel, KATY_DIR, type KatyChannel, type KatyEvent } from "./channel.ts";
import { findSecrets, redactCertain, redactCredentials, removeSecrets } from "./secrets.ts";
import { scrubEvents } from "./state.ts";
import { tempDir } from "./test-hero.ts";

/**
 * Katy's one credential scrubber (secrets.ts), and every text katy writes to its log as someone's words going through it:
 * katy:say, katy:ask (question, title, hints), katy:propose, katy:close --finding and its follow-ups, and the app's tell.
 * Every secret here is fake, built from pieces so no scanner mistakes it for a real one.
 */

const PEM_BODY = "MIIEfakeFAKEfakeFAKEfakeKEYbody0123456789";
const BEGIN = `-----BEGIN ${"RSA PRIVATE"} KEY-----`;
const END = `-----END ${"RSA PRIVATE"} KEY-----`;
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJmYWtlIn0", "ZmFrZXNpZ25hdHVyZQ"].join(".");

/** Each class: a text carrying a fake secret, the secret that must go, and what the text must read as after. */
const CLASSES: Array<{ name: string; text: string; secret: string; after: string }> = [
	{ name: "GitHub token", text: `use ghp_${"f".repeat(36)} now`, secret: `ghp_${"f".repeat(36)}`, after: "use <redacted> now" },
	{ name: "fine-grained GitHub token", text: `github_pat_${"F1".repeat(20)}`, secret: `github_pat_${"F1".repeat(20)}`, after: "<redacted>" },
	{ name: "Slack token", text: `xoxb-${"1".repeat(12)}-fake`, secret: `xoxb-${"1".repeat(12)}-fake`, after: "<redacted>" },
	{ name: "OpenAI-style key", text: `key sk-${"x".repeat(24)}.`, secret: `sk-${"x".repeat(24)}`, after: "key <redacted>." },
	{ name: "npm token", text: `npm_${"N".repeat(36)}`, secret: `npm_${"N".repeat(36)}`, after: "<redacted>" },
	{ name: "AWS access key id", text: `id AKIA${"Q".repeat(16)}`, secret: `AKIA${"Q".repeat(16)}`, after: "id <redacted>" },
	{ name: "Google API key", text: `AIza${"g".repeat(35)}`, secret: `AIza${"g".repeat(35)}`, after: "<redacted>" },
	{ name: "JWT", text: `session ${JWT} expired`, secret: JWT, after: "session <redacted> expired" },
	{ name: "Authorization header", text: "Authorization: Basic ZmFrZTpmYWtl", secret: "ZmFrZTpmYWtl", after: "Authorization: Basic <redacted>" },
	{ name: "bearer value", text: "send Bearer fakeBearerValue123 along", secret: "fakeBearerValue123", after: "send Bearer <redacted> along" },
	{ name: "password=", text: "password=not-a-real-pass1 then", secret: "not-a-real-pass1", after: "password=<redacted> then" },
	{ name: "client_secret:", text: "client_secret: \"fakeClientSecret9\"", secret: "fakeClientSecret9", after: "client_secret: \"<redacted>\"" },
	{ name: "private key", text: `here:\n${BEGIN}\n${PEM_BODY}\n${END}\nthanks`, secret: PEM_BODY, after: "here:\n<redacted private key>\nthanks" },
	{ name: "Azure storage connection string", text: "DefaultEndpointsProtocol=https;AccountName=fakeacct;AccountKey=ZmFrZUtleQ+fake/key==;EndpointSuffix=core.windows.net", secret: "ZmFrZUtleQ+fake/key==", after: "DefaultEndpointsProtocol=https;AccountName=fakeacct;AccountKey=<redacted>;EndpointSuffix=core.windows.net" },
	{ name: "Service Bus connection string", text: "Endpoint=sb://fake.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccessKey=fakeSasKey0123=", secret: "fakeSasKey0123=", after: "Endpoint=sb://fake.servicebus.windows.net/;SharedAccessKeyName=root;SharedAccessKey=<redacted>" },
	{ name: "SQL connection string", text: "Server=db.example.com;User Id=app;Password=fakeDbPass77;", secret: "fakeDbPass77", after: "Server=db.example.com;User Id=app;Password=<redacted>;" },
	{ name: "Azure SAS URL", text: "https://fake.blob.core.windows.net/c/b.txt?sv=2024-01-01&se=2030-01-01&sp=r&sig=ZmFrZVNpZw%3D%3D done", secret: "ZmFrZVNpZw%3D%3D", after: "https://fake.blob.core.windows.net/c/b.txt?sv=2024-01-01&se=2030-01-01&sp=r&sig=<redacted> done" },
	{ name: "AWS presigned URL", text: "https://b.s3.amazonaws.com/k?X-Amz-Credential=FAKECRED%2F20300101&X-Amz-Signature=fakesig0123abcd", secret: "fakesig0123abcd", after: "https://b.s3.amazonaws.com/k?X-Amz-Credential=<redacted>&X-Amz-Signature=<redacted>" },
	{ name: "OAuth token in a query", text: "https://api.example.com/cb?state=ok&access_token=fakeAccessTok1", secret: "fakeAccessTok1", after: "https://api.example.com/cb?state=ok&access_token=<redacted>" },
	{ name: "URL with credentials", text: "clone https://someone:fakeUrlPass1@git.example.com/repo.git", secret: "fakeUrlPass1", after: "clone https://<redacted>@git.example.com/repo.git" },
	{ name: "database URL with credentials", text: "postgres://app:fakePgPass2@db.example.com:5432/main", secret: "fakePgPass2", after: "postgres://<redacted>@db.example.com:5432/main" },
	{ name: "URL with a long password", text: `https://u:${"L".repeat(400)}@host.example.com/x`, secret: "L".repeat(400), after: "https://<redacted>@host.example.com/x" },
	{ name: "quoted connection key", text: "AccountKey=\"ZmFrZVF1b3RlZEtleQ==\";", secret: "ZmFrZVF1b3RlZEtleQ==", after: "AccountKey=\"<redacted>\";" },
	{ name: "env-style password", text: "DB_PASSWORD=fakeEnvPass1", secret: "fakeEnvPass1", after: "DB_PASSWORD=<redacted>" },
	{ name: "env-style token", text: "export GITHUB_TOKEN=fakeEnvToken22", secret: "fakeEnvToken22", after: "export GITHUB_TOKEN=<redacted>" },
	{ name: "env-style cloud secret", text: `AWS_SECRET_ACCESS_KEY=${"w".repeat(40)}`, secret: "w".repeat(40), after: "AWS_SECRET_ACCESS_KEY=<redacted>" },
	{ name: "Stripe key", text: `pay with sk_${"live"}_${"s".repeat(24)} ok`, secret: "s".repeat(24), after: "pay with <redacted> ok" },
	{ name: "Stripe webhook secret", text: `wh${"sec"}_${"w".repeat(32)}`, secret: "w".repeat(32), after: "<redacted>" },
	{ name: "SendGrid key", text: `SG.${"a".repeat(22)}.${"b".repeat(43)}`, secret: "b".repeat(43), after: "<redacted>" },
	{ name: "Hugging Face token", text: `hf_${"h".repeat(34)}`, secret: "h".repeat(34), after: "<redacted>" },
	{ name: "DigitalOcean token", text: `dop_v1_${"a1".repeat(32)}`, secret: "a1".repeat(32), after: "<redacted>" },
	{ name: "Shopify token", text: `shp${"at"}_${"c3".repeat(16)}`, secret: "c3".repeat(16), after: "<redacted>" },
];

for (const each of CLASSES) {
	test(`scrubber: ${each.name} is redacted, the rest of the text kept`, () => {
		const out = redactCredentials(each.text);
		assert.ok(!out.includes(each.secret), `${each.secret} must go: ${out}`);
		assert.equal(out, each.after);
	});
}

test("ids, git shas, ordinary URLs and plain words survive the scrubber unchanged", () => {
	const keep = [
		"019fc860-8718-77d3-9554-731b964e6b15",
		"quid 3a9e1c0b7d2f4e68 and id 0d7f1b2c-0000-7000-8000-123456789abc",
		"fixed in 6c152f3 (full sha 6c152f3a1b2c3d4e5f60718293a4b5c6d7e8f901)",
		"https://github.com/example/repo/pull/12?tab=files#diff-1",
		"https://example.com/search?q=token+rotation&page=2&sort=asc",
		"http://localhost:4317/v1/traces and https://example.com:8443/path/@user",
		"git@github.com:example/repo.git and ssh://git@github.com/example/repo.git",
		"mail someone@example.com about the password policy and a token of thanks",
		"the signature on the design doc, and a key decision",
		"Bearer of bad news, and sk-short",
		"FEATURE_TOKENS_ENABLED=true and the PASSWORD_POLICY doc",
	];
	for (const text of keep) assert.equal(redactCredentials(text), text, text);
});

test("the new shapes stay linear: long runs that almost match redact in under a second", () => {
	const size = 200_000;
	const adversarial = [
		"a.".repeat(size / 2),
		"a+".repeat(size / 2),
		`x://${"u".repeat(size)}`,
		`x://u:${":".repeat(size)}`,
		"x://u:p".repeat(size / 7),
		"&sig=".repeat(size / 5),
		`?sig=${"s".repeat(size)}`,
		"AccountKey=".repeat(size / 11),
		`AccountKey= ${" ".repeat(size)}`,
		`x://${"u".repeat(size / 2)}:${"p".repeat(size / 2)}`,
		"x://u:p:".repeat(size / 8),
		"_token".repeat(size / 6),
		`_password${"=".repeat(size)}`,
		"password is ".repeat(size / 12),
		`password is ${" ".repeat(size)}`,
		"4 ".repeat(size / 2),
		"SG.a".repeat(size / 4),
		"<redacted".repeat(size / 9),
	];
	for (const text of adversarial) {
		const start = Date.now();
		redactCredentials(text);
		findSecrets(text);
		const took = Date.now() - start;
		assert.ok(took < 1000, `${JSON.stringify(text.slice(0, 24))}… took ${took} ms`);
	}
});

/** What only the pilot can settle: asked about, never scrubbed silently. */
const ASKED: Array<{ text: string; kind: string; after: string }> = [
	{ text: "my password is hunter22.", kind: "password or key", after: "my password is <redacted>." },
	{ text: "the api key is \"abc-123-def\"", kind: "password or key", after: "the api key is \"<redacted>\"" },
	{ text: "PIN is 4821, thanks", kind: "PIN", after: "PIN is <redacted>, thanks" },
	{ text: "card 4111 1111 1111 1111 exp 12/30", kind: "card number", after: "card <redacted> exp 12/30" },
	{ text: "amex 378282246310005", kind: "card number", after: "amex <redacted>" },
];

test("findSecrets finds every class the scrubber knows, says where, and never holds its value", () => {
	for (const each of CLASSES) {
		const found = findSecrets(each.text);
		assert.ok(found.some((match) => each.text.slice(match.start, match.end).includes(each.secret)), each.name);
		assert.ok(!JSON.stringify(found).includes(each.secret), each.name);
		assert.equal(removeSecrets(each.text), each.after, each.name);
	}
	assert.deepEqual(findSecrets(`a ghp_${"f".repeat(36)} b`), [{ kind: "GitHub token", level: "certain", start: 2, end: 42 }]);
	assert.deepEqual(findSecrets(`token=ghp_${"f".repeat(36)}`), [{ kind: "GitHub token", level: "certain", start: 6, end: 46 }], "one match, the surer kind");
});

test("passwords said in a sentence, PINs and card numbers are asked about, not scrubbed", () => {
	for (const each of ASKED) {
		assert.deepEqual(findSecrets(each.text).map(({ kind, level }) => ({ kind, level })), [{ kind: each.kind, level: "maybe" }], each.text);
		assert.equal(redactCredentials(each.text), each.text);
		assert.equal(removeSecrets(each.text), each.after);
	}
});

test("ordinary text is not asked about: ids, shas, numbers, talk of passwords, and a secret's stand-in", () => {
	for (const text of [
		"019fc860-8718-77d3-9554-731b964e6b15", "sha 6c152f3a1b2c3d4e5f60718293a4b5c6d7e8f901", "at 1767052800000 ms, order 4111111111111112",
		"the password is wrong", "my password is not working", "the token is expired", "the token is 2048", "the pin is missing", "phone +1 604 555 0199",
		"https://github.com/example/repo/pull/12?tab=files#diff-1", "Bearer of bad news",
		"GITHUB_TOKEN=$GITHUB_TOKEN", "password: ${DB_PASSWORD}", "password=***", "password=<redacted> and https://<redacted>@host.example.com", "key: <redacted private key>",
	]) assert.deepEqual(findSecrets(text), [], text);
});

test("nothing found means nothing scrubbed, and a text with its secrets removed holds none: 4000 random texts", () => {
	const pieces = [...CLASSES.map((each) => each.text), ...ASKED.map((each) => each.text), "<redacted>", "$TOKEN", "password", "token:", "authorization", "bearer ", "is ", "=", ": ", "\"", "&sig=", "://", "a:b@", "@", " ", "\n", ",", "x1", "eyJ", ".", "-----BEGIN PRIVATE KEY-----", "4111"];
	let seed = 7;
	const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
	let clean = 0;
	for (let n = 0; n < 4000; n++) {
		const text = Array.from({ length: 1 + Math.floor(random() * 6) }, () => pieces[Math.floor(random() * pieces.length)]).join("");
		const found = findSecrets(text);
		if (!found.length) {
			clean++;
			assert.equal(redactCredentials(text), text, JSON.stringify(text));
		}
		for (let at = 1; at < found.length; at++) assert.ok(found[at]!.start >= found[at - 1]!.end, "matches are in order and apart");
		const removed = removeSecrets(text);
		assert.deepEqual(findSecrets(removed), [], JSON.stringify([text, removed]));
	}
	assert.ok(clean > 100, `some texts held none (${clean})`);
});

const PILOT = { user: "test-pilot", via: "test-app" };

async function setup() {
	const local = tempDir("katy-secrets-");
	const app = { name: "test-app", pid: process.pid, port: 47124, since: null, url: "http://127.0.0.1:47124/" };
	const channel: KatyChannel = createKatyChannel(local, { apps: () => [app] });
	await channel.connect("s1", "claude-code", false, "hook");
	const log = () => readFileSync(join(local, KATY_DIR, "log.jsonl"), "utf8");
	return { channel, log };
}

test("say, ask, tell, close --finding and its follow-ups write no credential to katy's log", async () => {
	const { channel, log } = await setup();
	const leaks = CLASSES.map((each) => each.secret);
	const all = CLASSES.map((each) => each.text).join("\n");
	const told = await channel.tell(`deploy with ${CLASSES[0]!.text}`, PILOT);
	await channel.wait("s1", 0);
	const thread = told.thread!;
	await channel.say("s1", all, { thread });
	await channel.say("s1", `a new thread ${CLASSES[1]!.text}`, { title: `Rotate ${CLASSES[2]!.text}` });
	// A credential across a title's 120-character cut is redacted whole before the cut, not left as a stub.
	const straddle = `ghp_${"S".repeat(36)}`;
	await channel.say("s1", "a long title", { title: `${"t".repeat(100)} ${straddle}` });
	assert.ok(!log().includes(straddle.slice(0, 18)), "no stub of a cut credential");
	await channel.ask("s1", `Which one? ${CLASSES[3]!.text}`, ["A", "B"], { thread, hints: [`A=${CLASSES[4]!.text}`], recommended: "A" });
	await channel.closeByKaty("s1", thread, {
		finding: `Done: ${CLASSES[5]!.text} and ${CLASSES[19]!.text}`,
		followUps: [{ title: `Follow ${CLASSES[6]!.text}`, text: `Check ${CLASSES[7]!.text}` }],
	});
	// A retitle, Katy's or the pilot's, is a title too.
	await channel.retitle(thread, `Renamed ${CLASSES[8]!.text}`, { session: "s1" });
	await channel.retitle(thread, `Renamed again ${CLASSES[9]!.text}`, { pilot: PILOT });
	const text = log();
	for (const leaked of leaks) assert.ok(!text.includes(JSON.stringify(leaked).slice(1, -1)), `${leaked} must not reach log.jsonl`);
	assert.ok(text.includes("deploy with use <redacted> now"), "the rest of the message is kept");
});

test("a message with no credential is written as it was", async () => {
	const { channel, log } = await setup();
	const plain = "Landed 6c152f3 for 019fc860-8718-77d3-9554-731b964e6b15; see https://github.com/example/repo/pull/12?tab=files";
	const told = await channel.tell("hi", PILOT);
	await channel.wait("s1", 0);
	await channel.say("s1", plain, { thread: told.thread! });
	assert.ok(log().includes(plain));
});

test("a button label or a handoff label that looks like a credential is refused, and nothing is written", async () => {
	const { channel, log } = await setup();
	const told = await channel.tell("hi", PILOT);
	await channel.wait("s1", 0);
	const before = log();
	const token = `ghp_${"B".repeat(36)}`;
	await assert.rejects(channel.ask("s1", "Which one?", ["plain", token], { thread: told.thread! }), (error: Error & { code?: string }) => error.code === "invalid");
	await assert.rejects(channel.closeByKaty("s1", told.thread!, { finding: "done", followUps: [{ text: "pick", options: [token, "other"] }] }), (error: Error & { code?: string }) => error.code === "invalid");
	await assert.rejects(channel.handoff("notes", `from ${token}`), (error: Error & { code?: string }) => error.code === "invalid");
	assert.equal(log(), before, "nothing was written");
	assert.ok(!log().includes(token));
});

test("a handoff's notes are scrubbed by the channel itself, whatever the caller", async () => {
	const { channel, log } = await setup();
	await channel.handoff(`resume with ${CLASSES[10]!.text}`, "release work");
	assert.ok(!log().includes(CLASSES[10]!.secret));
	assert.ok(log().includes("resume with password=<redacted> then"));
});

test("the state save scrubs credentials from events logged before the gates did, value by value", () => {
	const old = [{ kind: "message", id: "m1", at: "2026-01-01T00:00:00.000Z", from: "katy", text: `old ${CLASSES[0]!.text}`, session: "s1" }] as unknown as KatyEvent[];
	const [scrubbed] = scrubEvents(old) as unknown as Array<{ id: string; text: string }>;
	assert.equal(scrubbed!.text, "old use <redacted> now");
	assert.equal(scrubbed!.id, "m1", "ids are kept");
});

type Refusal = Error & { code?: string; status?: number; details?: { matches: Array<{ kind: string; level: string; start: number; end: number }>; confirm?: string } };
const refusal = async (work: Promise<unknown>): Promise<Refusal> => work.then(() => assert.fail("it should be refused"), (error: Refusal) => error);

test("tell with secrets: ask refuses a credential, says what and where, never its value, and writes nothing", async () => {
	const { channel, log } = await setup();
	const before = log();
	const token = `ghp_${"A".repeat(36)}`;
	const text = `  use ${token} please`;
	const error = await refusal(channel.tell(text, PILOT, { secrets: "ask" }));
	assert.equal(error.code, "secret");
	assert.equal(error.details!.matches.length, 1);
	const [match] = error.details!.matches;
	assert.equal(text.slice(match!.start, match!.end), token, "the place is in the text as the app gave it");
	assert.equal(error.details!.confirm, undefined, "a certain one can't be sent as it is");
	assert.ok(!JSON.stringify([error.message, error.details]).includes(token));
	assert.equal(log(), before);
	const removed = await channel.tell(text, PILOT, { secrets: "remove" });
	assert.equal((removed as { redacted?: true }).redacted, true);
	assert.ok(log().includes("use <redacted> please") && !log().includes(token));
});

test("a maybe is kept exactly with the refusal's confirm, for that text alone, through the state save too", async () => {
	const { channel, log } = await setup();
	const text = "The password: field is empty, my password is hunter22";
	const { details } = await refusal(channel.tell(text, PILOT, { secrets: "ask" }));
	assert.deepEqual(details!.matches.map((match) => match.level), ["maybe", "maybe"]);
	const confirm = details!.confirm!;
	assert.equal((await refusal(channel.tell(`${text}!`, PILOT, { secrets: "ask", confirm }))).code, "secret", "another text is asked about again");
	assert.equal((await refusal(channel.tell(`${text} ghp_${"C".repeat(36)}`, PILOT, { confirm }))).code, "secret");
	const told = await channel.tell(text, PILOT, { secrets: "ask", confirm });
	assert.equal((told as { redacted?: true }).redacted, undefined);
	const events = log().trim().split("\n").map((line) => JSON.parse(line) as KatyEvent);
	const mine = events.find((event) => "id" in event && event.id === told.id)!;
	assert.equal((mine as { text: string }).text, text);
	assert.equal((scrubEvents([mine])[0] as { text: string }).text, text, "the state save keeps it");
	const forged = { ...mine, text: `x ghp_${"D".repeat(36)}` } as KatyEvent;
	assert.equal((scrubEvents([forged])[0] as { text: string }).text, "x <redacted>", "never a certain one");
	const heard = await channel.wait("s1", 0);
	assert.ok(JSON.stringify(heard).includes("The password: field is empty"), "katy hears the exact words");
});

test("a command's instruction built from the same words follows the pilot's choice", async () => {
	const { channel, log } = await setup();
	const words = "my password is hunter22";
	const asked = { command: "new-effort", instruction: `Propose an effort from: ${words}` };
	const { details } = await refusal(channel.tell(words, PILOT, { ...asked, secrets: "ask" }));
	await channel.tell(words, PILOT, { ...asked, secrets: "remove" });
	assert.ok(!log().includes("hunter22"), "removed from both");
	await channel.tell(words, PILOT, { ...asked, secrets: "ask", confirm: details!.confirm });
	assert.ok(log().includes(`Propose an effort from: ${words}`), "kept in both");
});

test("an app that doesn't ask gets the scrubber as before, and is told; a plain message is untouched", async () => {
	const { channel, log } = await setup();
	const told = await channel.tell("password=not-a-real-pass1 then, my password is hunter22", PILOT);
	assert.equal((told as { redacted?: true }).redacted, true);
	assert.ok(log().includes("password=<redacted> then, my password is hunter22"));
	assert.ok(!("redacted" in await channel.tell("plain words", PILOT)));
	assert.ok(!("redacted" in await channel.tell("plain words", PILOT, { secrets: "ask" })));
	assert.equal((await refusal(channel.tell("hi", PILOT, { secrets: "yes" }))).code, "invalid");
	assert.equal(redactCertain("password=abc1 and AccountKey=abc1"), "password=abc1 and AccountKey=<redacted>");
});

test("the pilot's title is asked about too, and can only be edited or cleaned", async () => {
	const { channel, log } = await setup();
	const { thread } = await channel.tell("hi", PILOT);
	const before = log();
	const error = await refusal(channel.retitle(thread!, "Rotate password: hunter22", { pilot: PILOT, secrets: "ask" }));
	assert.equal(error.code, "secret");
	assert.equal(error.details!.confirm, undefined);
	assert.equal(log(), before);
	const named = await channel.retitle(thread!, "Rotate password: hunter22", { pilot: PILOT, secrets: "remove" });
	assert.equal(named.title, "Rotate password: <redacted>");
});
