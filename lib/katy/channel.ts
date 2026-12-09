import { randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { appendFile, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_APP, runningApps, START_HINT, type RunningApp } from "./apps.ts";

/** Windows refuses to rename over (or read) a file another process has open for a moment: retry those briefly. */
const BUSY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
export async function retryBusy<T>(work: () => Promise<T>, tries = 8, delay = 25): Promise<T> {
	for (let attempt = 1; ; attempt++) {
		try {
			return await work();
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (attempt >= tries || !code || !BUSY_CODES.has(code)) throw error;
			await new Promise((resolve) => setTimeout(resolve, delay * attempt));
		}
	}
}

/**
 * Katy's channel with the pilot: an append-only log in the hero's `.nosedive/local/katy/`, written by the session that
 * is katy (connect, wait, say, ask) and by the apps the pilot talks through (helm, the bridge: tell, answer, withdraw).
 * Everything needs only the hero's folder. The log's order decides every race: a pilot's message is read or withdrawn
 * by whichever comes first.
 */
export const KATY_DIR = "katy";
/** A waiting katy renews its claim to be listening this often; a lapsed claim means it is busy, or gone. */
export const LISTEN_RENEW = 10_000;
/** A connected katy that has not been heard from for this long is shown as gone. */
export const STALE_AFTER = 30 * 60_000;
const MAX_TEXT = 16_384;
const MAX_OPTIONS = 8;
const MAX_LABEL = 80;
const SESSION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * How katy talks to the pilot: `chat` (the default) in the agent session itself, with no app; `hook` only through an app
 * such as brij, over katy's commands (wait, say, ask, word).
 */
export type KatyMode = "chat" | "hook";
export const MODES: readonly KatyMode[] = ["chat", "hook"];

/** Who holds katy: the agent session that connected last, in which harness, on which host, in which mode (chat when absent). */
export type KatyClaim = { session: string; harness: string; host: string; connectedAt: string; seenAt: string; listeningUntil?: number; mode?: KatyMode };
export type KatyOption = { id: string; label: string };
/** Who spoke for the pilot: the app's own name for the signed-in user, and the device they used. */
export type Pilot = { user: string; device?: string; via?: string };

export type KatyEvent =
	| { kind: "connect"; at: string; session: string; harness: string; host: string; tookOver?: string; mode?: KatyMode }
	| { kind: "mode"; at: string; session: string; mode: KatyMode; from: KatyMode; reason?: string }
	| { kind: "disconnect"; at: string; session: string }
	| { kind: "message"; id: string; at: string; from: "pilot"; text: string; thread?: string; user: string; device?: string; via?: string }
	| { kind: "message"; id: string; at: string; from: "katy"; text: string; thread?: string; session: string }
	| { kind: "question"; id: string; at: string; text: string; options: KatyOption[]; thread?: string; session: string }
	| { kind: "answer"; id: string; at: string; question: string; option: string; user: string; device?: string; via?: string }
	| { kind: "read"; at: string; ids: string[] }
	| { kind: "withdraw"; at: string; id: string };

/** What an app shows the pilot: the log folded into items, each pilot item queued, read or withdrawn. */
export type KatyItem =
	| { kind: "message"; id: string; at: string; from: "pilot"; text: string; thread?: string; status: "queued" | "read" | "withdrawn" }
	| { kind: "message"; id: string; at: string; from: "katy"; text: string; thread?: string }
	| { kind: "question"; id: string; at: string; text: string; options: KatyOption[]; thread?: string; answer?: string }
	| { kind: "answer"; id: string; at: string; question: string; option: string; label: string; thread?: string; status: "queued" | "read" }
	| { kind: "connect"; at: string; session: string; harness: string; mode: KatyMode }
	| { kind: "mode"; at: string; session: string; mode: KatyMode; from: KatyMode; reason?: string }
	| { kind: "disconnect"; at: string; session: string };

/** What a waiting katy is handed: the pilot's messages, and the pilot's word on its questions. */
export type KatyInbound =
	| { kind: "message"; id: string; at: string; text: string; thread?: string }
	| { kind: "answer"; id: string; at: string; question: string; questionText: string; option: string; label: string; thread?: string }
	| { kind: "mode"; at: string; mode: KatyMode; from: KatyMode; reason: string; hint: string };

/** katy's connection as an app shows it: connected, and if so listening (in a wait) or busy (working). */
export type KatyPresence =
	| { state: "disconnected" }
	| { state: "listening" | "busy" | "stale"; session: string; harness: string; host: string; connectedAt: string; seenAt: string; mode: KatyMode };

export class KatyError extends Error {
	readonly status: number;
	readonly code: string;

	constructor(message: string, status = 409, code = "conflict") {
		super(message);
		this.status = status;
		this.code = code;
	}
}

function fold(events: readonly KatyEvent[]): KatyItem[] {
	const items: KatyItem[] = [];
	const byId = new Map<string, KatyItem>();
	const questions = new Map<string, Extract<KatyItem, { kind: "question" }>>();
	for (const event of events) {
		if (event.kind === "read") {
			for (const id of event.ids) {
				const item = byId.get(id);
				if (item && "status" in item && item.status === "queued") item.status = "read";
			}
		} else if (event.kind === "withdraw") {
			const item = byId.get(event.id);
			if (item?.kind === "message" && item.from === "pilot" && item.status === "queued") item.status = "withdrawn";
		} else if (event.kind === "message") {
			const thread = event.thread ? { thread: event.thread } : {};
			const item: KatyItem = event.from === "pilot"
				? { kind: "message", id: event.id, at: event.at, from: "pilot", text: event.text, status: "queued", ...thread }
				: { kind: "message", id: event.id, at: event.at, from: "katy", text: event.text, ...thread };
			items.push(item);
			byId.set(event.id, item);
		} else if (event.kind === "question") {
			const item: KatyItem = { kind: "question", id: event.id, at: event.at, text: event.text, options: event.options, ...(event.thread ? { thread: event.thread } : {}) };
			items.push(item);
			questions.set(event.id, item);
		} else if (event.kind === "answer") {
			const question = questions.get(event.question);
			const option = question?.options.find(({ id }) => id === event.option);
			if (!question || !option || question.answer) continue;
			question.answer = option.id;
			const item: KatyItem = { kind: "answer", id: event.id, at: event.at, question: question.id, option: option.id, label: option.label, status: "queued", ...(question.thread ? { thread: question.thread } : {}) };
			items.push(item);
			byId.set(event.id, item);
		} else if (event.kind === "connect") items.push({ kind: "connect", at: event.at, session: event.session, harness: event.harness, mode: event.mode ?? "chat" });
		else if (event.kind === "mode") items.push({ kind: "mode", at: event.at, session: event.session, mode: event.mode, from: event.from, ...(event.reason ? { reason: event.reason } : {}) });
		else items.push({ kind: "disconnect", at: event.at, session: event.session });
	}
	return items;
}

function cleanText(value: unknown, what: string): string {
	const text = typeof value === "string" ? value.trim() : "";
	if (!text) throw new KatyError(`Give ${what}.`, 400, "invalid");
	if (text.length > MAX_TEXT) throw new KatyError(`This ${what} is too long (at most ${MAX_TEXT} characters).`, 413, "invalid");
	return text;
}

function cleanThread(value: unknown): { thread?: string } {
	if (value === undefined || value === null || value === "") return {};
	if (typeof value !== "string" || !ID.test(value)) throw new KatyError("A thread is named by the id of the message that started it.", 400, "invalid");
	return { thread: value };
}

function cleanPilot(pilot: Pilot): Pilot {
	const user = typeof pilot?.user === "string" ? pilot.user.trim() : "";
	if (!user || user.length > 200) throw new KatyError("Name the pilot who speaks (--pilot <user>).", 400, "invalid");
	return { user, ...(pilot.device ? { device: String(pilot.device).slice(0, 200) } : {}), ...(pilot.via ? { via: String(pilot.via).slice(0, 40) } : {}) };
}

function cleanMode(value: unknown): KatyMode {
	if (value === undefined || value === null || value === "") return "chat";
	if (value === "chat" || value === "hook") return value;
	throw new KatyError(`A mode is chat or hook, not ${JSON.stringify(value)}.`, 400, "invalid");
}

export function createKatyChannel(localDir: string, options: { now?: () => number; mint?: () => string; host?: string; apps?: () => RunningApp[] } = {}) {
	const dir = join(localDir, KATY_DIR);
	const logPath = join(dir, "log.jsonl");
	const claimPath = join(dir, "claim.json");
	const now = options.now ?? Date.now;
	const mint = options.mint ?? randomUUID;
	const iso = () => new Date(now()).toISOString();
	const apps = options.apps ?? (() => runningApps(localDir));

	/** Hook mode needs an app to talk through: refused with `no-app`, saying how to start brij, when none runs. */
	function needApp(): RunningApp[] {
		const up = apps();
		if (up.length === 0) throw new KatyError(`No app is running for hook mode (${DEFAULT_APP} is the usual one). ${START_HINT}`, 409, "no-app");
		return up;
	}

	async function append(event: KatyEvent) {
		await mkdir(dir, { recursive: true });
		await appendFile(logPath, JSON.stringify(event) + "\n", { mode: 0o600 });
	}

	async function events(): Promise<KatyEvent[]> {
		let text: string;
		try {
			text = await readFile(logPath, "utf8");
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
			throw error;
		}
		const out: KatyEvent[] = [];
		for (const line of text.split("\n")) {
			if (!line) continue;
			try {
				out.push(JSON.parse(line) as KatyEvent);
			} catch { /* a line cut short by a crash is skipped */ }
		}
		return out;
	}

	async function claim(): Promise<KatyClaim | null> {
		let text: string;
		try {
			text = await retryBusy(() => readFile(claimPath, "utf8"));
		} catch {
			return null;
		}
		try {
			return JSON.parse(text) as KatyClaim;
		} catch {
			return null;
		}
	}

	async function saveClaim(value: KatyClaim) {
		await mkdir(dir, { recursive: true });
		const temp = `${claimPath}.${process.pid}.${randomUUID()}.tmp`;
		await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
		try {
			await retryBusy(() => rename(temp, claimPath));
		} catch (error) {
			await unlink(temp).catch(() => {});
			throw error;
		}
	}

	/** The connected session, which must be `session`. */
	async function holder(session: string): Promise<KatyClaim> {
		const current = await claim();
		if (!current) throw new KatyError(`Session ${session} is not katy: run katy:connect first.`, 409, "not-connected");
		if (current.session !== session) throw new KatyError(`Session ${current.session} (${current.harness} on ${current.host}) is katy now, not ${session}. Ask the pilot before taking over with katy:connect --take-over.`, 409, "taken-over");
		return current;
	}

	async function touch(session: string, listeningUntil?: number) {
		const { listeningUntil: _was, ...current } = await holder(session);
		await saveClaim({ ...current, seenAt: iso(), ...(listeningUntil ? { listeningUntil } : {}) });
	}

	async function presence(): Promise<KatyPresence> {
		const current = await claim();
		if (!current) return { state: "disconnected" };
		const at = now();
		const state = current.listeningUntil && current.listeningUntil > at ? "listening" : at - Date.parse(current.seenAt) > STALE_AFTER ? "stale" : "busy";
		return { state, session: current.session, harness: current.harness, host: current.host, connectedAt: current.connectedAt, seenAt: current.seenAt, mode: current.mode ?? "chat" };
	}

	async function take(session: string, listeningUntil?: number): Promise<KatyInbound[]> {
		await touch(session, listeningUntil);
		const before = fold(await events());
		const queued = before.flatMap((item) => "status" in item && item.status === "queued" ? [item.id] : []);
		if (queued.length === 0) return [];
		await append({ kind: "read", at: iso(), ids: queued });
		const items = fold(await events());
		const questions = new Map(items.flatMap((item) => item.kind === "question" ? [[item.id, item.text] as const] : []));
		const ids = new Set(queued);
		return items.flatMap((item): KatyInbound[] => {
			if (!ids.has((item as { id?: string }).id ?? "")) return [];
			const thread = "thread" in item && item.thread ? { thread: item.thread } : {};
			if (item.kind === "message" && item.from === "pilot" && item.status === "read") return [{ kind: "message", id: item.id, at: item.at, text: item.text, ...thread }];
			if (item.kind === "answer") return [{ kind: "answer", id: item.id, at: item.at, question: item.question, questionText: questions.get(item.question) ?? "", option: item.option, label: item.label, ...thread }];
			return [];
		});
	}

	/** The app a hooked katy talked through stopped: back to chat mode, said in the session by the inbound this returns. */
	async function appGone(session: string): Promise<KatyInbound> {
		const { listeningUntil: _was, ...rest } = await holder(session);
		await saveClaim({ ...rest, seenAt: iso(), mode: "chat" });
		const at = iso();
		await append({ kind: "mode", at, session, mode: "chat", from: "hook", reason: "no-app" });
		return { kind: "mode", at, mode: "chat", from: "hook", reason: "no-app", hint: `The app stopped, so katy is back in chat mode: tell the pilot so in the session and talk there. ${START_HINT}` };
	}

	return {
		dir,
		claim,
		apps,
		presence,
		async items(limit = 200): Promise<KatyItem[]> {
			return fold(await events()).slice(-limit);
		},

		/**
		 * Makes `session` katy. One session at a time: a different one already connected (and not stale) is refused unless
		 * `takeOver`, so two harnesses never answer the pilot at once. Reconnecting the same session is a no-op.
		 */
		async connect(session: string, harness: string, takeOver = false, mode?: unknown) {
			if (!SESSION.test(session)) throw new KatyError(`katy:connect takes the agent's chat session id: ${JSON.stringify(session)} is not one.`, 400, "invalid");
			const wanted = cleanMode(mode);
			const clean = (harness || "unknown").trim().slice(0, 40) || "unknown";
			const current = await claim();
			const live = await presence();
			if (current && current.session !== session && live.state !== "stale" && !takeOver) {
				throw new KatyError(`Session ${current.session} (${current.harness} on ${current.host}) is katy now. Ask the pilot whether to take over; on their yes run katy:connect again with --take-over.`, 409, "taken");
			}
			const up = wanted === "hook" ? needApp() : apps();
			const host = options.host ?? "unknown";
			const same = current?.session === session;
			const was = current?.mode ?? "chat";
			if (current && !same) await append({ kind: "disconnect", at: iso(), session: current.session });
			await saveClaim({ session, harness: clean, host, connectedAt: same ? current.connectedAt : iso(), seenAt: iso(), mode: wanted });
			if (!same) await append({ kind: "connect", at: iso(), session, harness: clean, host, mode: wanted, ...(current ? { tookOver: current.session } : {}) });
			else if (was !== wanted) await append({ kind: "mode", at: iso(), session, mode: wanted, from: was });
			return { session, harness: clean, host, mode: wanted, apps: up, tookOver: current && !same ? current.session : null, reconnected: same };
		},

		/**
		 * Switches the connected session between chat and hook mode without reconnecting. Hook mode needs a running app
		 * (`no-app` otherwise). Leaving hook mode says so in the app, while one is up, so the pilot knows where katy went.
		 */
		async mode(session: string, mode: unknown) {
			const wanted = cleanMode(mode);
			const current = await holder(session);
			const up = wanted === "hook" ? needApp() : apps();
			const from = current.mode ?? "chat";
			if (from === wanted) return { mode: wanted, from, changed: false, apps: up };
			const { listeningUntil: _was, ...rest } = current;
			await saveClaim({ ...rest, seenAt: iso(), mode: wanted });
			await append({ kind: "mode", at: iso(), session, mode: wanted, from });
			if (wanted === "chat" && up.length > 0) {
				await append({ kind: "message", id: mint(), at: iso(), from: "katy", text: "I've left this app and gone back to the agent session (chat mode). Messages you leave here wait for me until I join again.", session });
			}
			return { mode: wanted, from, changed: true, apps: up };
		},

		async disconnect(session: string) {
			await holder(session);
			await unlink(claimPath).catch(() => undefined);
			await append({ kind: "disconnect", at: iso(), session });
		},

		async say(session: string, text: unknown, thread?: unknown) {
			await touch(session);
			const event = { kind: "message", id: mint(), at: iso(), from: "katy", text: cleanText(text, "a message"), session, ...cleanThread(thread) } as const;
			await append(event);
			return { id: event.id, at: event.at };
		},

		/** Asks the pilot a question whose options are buttons, each with an id minted for it alone. */
		async ask(session: string, text: unknown, labels: readonly unknown[], thread?: unknown) {
			await touch(session);
			const question = cleanText(text, "a question");
			const clean = labels.map((label) => typeof label === "string" ? label.trim() : "");
			if (clean.length < 1 || clean.length > MAX_OPTIONS) throw new KatyError(`A question takes 1 to ${MAX_OPTIONS} options.`, 400, "invalid");
			if (clean.some((label) => !label || label.length > MAX_LABEL)) throw new KatyError(`Each option is a short label of at most ${MAX_LABEL} characters.`, 400, "invalid");
			if (new Set(clean).size !== clean.length) throw new KatyError("Each option needs a label of its own.", 400, "invalid");
			const event = { kind: "question", id: mint(), at: iso(), text: question, options: clean.map((label) => ({ id: mint(), label })), session, ...cleanThread(thread) } as const;
			await append(event);
			return { id: event.id, at: event.at, options: event.options };
		},

		/** The pilot's message, queued for katy's next wait. It is queued even with no katy connected: katy reads it on connecting. */
		async tell(text: unknown, pilot: Pilot, thread?: unknown) {
			const who = cleanPilot(pilot);
			const event = { kind: "message", id: randomUUID(), at: iso(), from: "pilot", text: cleanText(text, "a message"), ...cleanThread(thread), ...who } as const;
			await append(event);
			return { id: event.id, at: event.at };
		},

		/** Withdraws a queued message of the pilot's: true unless katy read it first. */
		async withdraw(id: unknown) {
			if (typeof id !== "string") throw new KatyError("Name the message to withdraw.", 400, "invalid");
			const pilots = (item: KatyItem | undefined) => item?.kind === "message" && item.from === "pilot" && item.id === id ? item : undefined;
			const before = fold(await events()).map(pilots).find(Boolean);
			if (!before) throw new KatyError("There is no such message.", 404, "missing");
			if (before.status === "queued") await append({ kind: "withdraw", at: iso(), id });
			const withdrawn = fold(await events()).map(pilots).find(Boolean)?.status === "withdrawn";
			if (!withdrawn) throw new KatyError("Katy has already read this message.", 409, "read");
			return { withdrawn };
		},

		/** The pilot's word: one of an open question's options, recorded with who chose it. */
		async answer(question: unknown, option: unknown, pilot: Pilot) {
			const who = cleanPilot(pilot);
			const asked = fold(await events()).find((item) => item.kind === "question" && item.id === question);
			if (!asked || asked.kind !== "question") throw new KatyError("There is no such question.", 404, "missing");
			if (asked.answer) throw new KatyError("This question is already answered.", 409, "answered");
			const chosen = asked.options.find(({ id }) => id === option);
			if (!chosen) throw new KatyError("That is not one of the question's options.", 400, "invalid");
			await append({ kind: "answer", id: randomUUID(), at: iso(), question: asked.id, option: chosen.id, ...who });
			const after = fold(await events()).find((item) => item.kind === "question" && item.id === asked.id);
			if (after?.kind !== "question" || after.answer !== chosen.id) throw new KatyError("This question is already answered.", 409, "answered");
			return { question: asked.id, option: chosen.id, label: chosen.label };
		},

		take,

		/** Waits up to `timeoutMs` for the pilot, saying it is listening meanwhile. Resolves [] when nothing came. */
		async wait(session: string, timeoutMs: number, signal?: AbortSignal): Promise<KatyInbound[]> {
			const current = await holder(session);
			if ((current.mode ?? "chat") !== "hook") {
				throw new KatyError("Katy is in chat mode: the session's own turns are the loop, so there is nothing to wait on. Talk with the pilot in the session, or join an app first (katy:mode <session> hook).", 409, "invalid");
			}
			const deadline = now() + timeoutMs;
			await mkdir(dir, { recursive: true });
			let wake: () => void = () => {};
			let watcher: FSWatcher | undefined;
			try {
				watcher = watch(dir, { persistent: false }, () => wake());
				watcher.on("error", () => watcher?.close());
			} catch { /* the poll below still notices */ }
			try {
				let renewAt = 0;
				for (;;) {
					if (now() >= renewAt) {
						if (apps().length === 0) return [await appGone(session)];
						await touch(session, Math.min(deadline, now() + LISTEN_RENEW * 2));
						renewAt = now() + LISTEN_RENEW;
					}
					const items = fold(await events());
					if (items.some((item) => "status" in item && item.status === "queued")) {
						const got = await take(session, Math.min(deadline, now() + LISTEN_RENEW * 2));
						if (got.length > 0) return got;
					}
					if (now() >= deadline || signal?.aborted) return [];
					await new Promise<void>((resolve) => {
						const timer = setTimeout(resolve, Math.min(1_000, Math.max(0, deadline - now())));
						wake = () => {
							clearTimeout(timer);
							resolve();
						};
						signal?.addEventListener("abort", wake, { once: true });
					});
				}
			} finally {
				watcher?.close();
				await touch(session).catch(() => undefined);
			}
		},

		/** The pilot's word on `option`, if they chose it: what katy asked, what the option meant, who and when. */
		async word(option: unknown) {
			const items = fold(await events());
			const answer = items.find((item) => item.kind === "answer" && item.option === option);
			if (answer?.kind !== "answer") return undefined;
			const question = items.find((item) => item.kind === "question" && item.id === answer.question);
			return { question: answer.question, questionText: question?.kind === "question" ? question.text : "", option: answer.option, label: answer.label, at: answer.at };
		},
	};
}

export type KatyChannel = ReturnType<typeof createKatyChannel>;

/**
 * Calls `onChange` when what an app shows changes: the log grows, katy connects or disconnects, or starts or stops
 * listening. A waiting katy renews its claim every few seconds, which alone changes nothing an app shows.
 */
export async function watchKatyChannel(channel: KatyChannel, onChange: () => void): Promise<() => void> {
	await mkdir(channel.dir, { recursive: true });
	let last: string | undefined;
	let running = false;
	const check = (): Promise<void> => {
		if (running) return Promise.resolve();
		running = true;
		return Promise.all([channel.presence(), stat(join(channel.dir, "log.jsonl")).then(({ size }) => size, () => 0)]).then(([presence, size]) => {
			const signature = JSON.stringify([size, presence.state, "session" in presence ? presence.session : null]);
			if (last !== undefined && signature !== last) onChange();
			last = signature;
		}).catch(() => undefined).finally(() => { running = false; });
	};
	// The first look sets what counts as a change, before anything the caller does next.
	await check();
	let watcher: FSWatcher | undefined;
	try {
		watcher = watch(channel.dir, { persistent: false }, () => void check());
		watcher.on("error", () => watcher?.close());
	} catch { /* the poll below still notices */ }
	// A lapsed listening claim changes no file, and a watcher may miss a change: poll too.
	const tick = setInterval(() => void check(), 1_000);
	tick.unref();
	return () => {
		clearInterval(tick);
		watcher?.close();
	};
}
