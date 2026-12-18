import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createKatyChannel, KATY_DIR, type KatyChannel, type KatyEvent } from "./channel.ts";
import { redactCredentials } from "./secrets.ts";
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
	];
	for (const text of adversarial) {
		const start = Date.now();
		redactCredentials(text);
		const took = Date.now() - start;
		assert.ok(took < 1000, `${JSON.stringify(text.slice(0, 24))}… took ${took} ms`);
	}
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
