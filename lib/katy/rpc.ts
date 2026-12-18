import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { renameBusySync, type BusyRenameSyncOptions } from "./busy-rename.ts";
import { KatyError, PRESENCE_LABELS, watchKatyChannel } from "./channel.ts";
import { watchEffort } from "./efforts.ts";
import { COMMANDS, failure, runCommand, type Env } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";
import { hashToken, mintToken, slotHolder, writerFromEnv } from "./guard.ts";
import { withGitDetached, withGitTimeout } from "./gitx.ts";
import { takeoverConfig, takeoverTick } from "./takeover.ts";
import { breakConfig, breakTick } from "./breaktime.ts";
import { currentPilotDoc, pilotDocLookup, readPilotDocTimeZone } from "./pilots.ts";
import { withPilotZone } from "./timezone.ts";
import { wrapUpCompact, windDownStep } from "./winddown.ts";
import { approvalReview, rosterView } from "./roster.ts";
import { statSync as statLog } from "node:fs";
import { docRef } from "./asker.ts";
import { APPROVER, approvalsDir, expireApprovals, newSigner, pendingApprovals, qualifiedApp, type Signer } from "./approvals.ts";
import { watch as watchDir } from "node:fs";
import { startWatchPoller, WATCH_TICK_MS } from "./pr-watch.ts";

/** A kb doc's `name:` in the hero (a feat's, for End of day's in-flight lines), or null. */
const docName = (dir: string, id: string): string | null => (/^[0-9a-f-]{36}$/.test(id) ? docRef(id, [dir]).name || null : null);

/** How often an app's rpc runs the idle takeover's clock (KATY_TAKEOVER_TICK_MS overrides it, for tests). */
export const TAKEOVER_TICK_MS = 15_000;
/** How often the clock finds the pilot's doc again once it has one (lib/katy/timezone.ts): another pilot's counts within it. */
export const PILOT_DOC_RECHECK_MS = 60_000;

/**
 * katy:rpc's public contract, versioned semver-style: a new command, param or field is a minor; anything an app built for
 * this version could break on is a major. An app states the major it was built for (`--protocol <version>`, or a `hello`
 * request) and another major is refused with code `version`.
 */
export const RPC_PROTOCOL = "katy-rpc";
export const RPC_VERSION = "1.28.18";
const MAJOR = Number(RPC_VERSION.split(".")[0]);

/**
 * Writes an app's rpc slot whole: a temp file beside it, renamed over it, so a reader (the app, katy's permission hook,
 * another rpc checking the holder) never sees it empty or half-written. The temp name doesn't end in .json, so nothing
 * listing the slots takes it for one, and a failed write or rename removes it. A rename another process holds busy (on
 * Windows an antivirus or indexer, or a reader) is retried by `renameBusySync`, as katy's other state files are. `busy`
 * stands in for its rename, clock and platform in tests.
 */
export function writeSlot(lock: string, slot: Record<string, unknown>, busy: BusyRenameSyncOptions = {}) {
	const tmp = join(dirname(lock), `.${basename(lock)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`);
	try {
		writeFileSync(tmp, JSON.stringify(slot), { mode: 0o600 });
		renameBusySync(tmp, lock, busy);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

export type RpcOptions = {
	/** The app's name: one rpc per app per hero, recorded in `.nosedive/local/katy/rpc/<app>.json` while it runs. */
	app?: string;
	/** The protocol version the app was built for; another major is refused before anything is served. */
	protocol?: string;
	/** Stop when the process that started this one is gone (the app exited without closing stdin). */
	watchParent?: boolean;
	/**
	 * The app's own pid (default: `KATY_APP_PID` from the environment), recorded in the slot: when a launcher (npx, a
	 * shell) stands between the app and this rpc, the parent isn't the app. Once the app is gone, its slot is stale for
	 * the next rpc, and this rpc stops as with `watchParent`.
	 */
	appPid?: number;
};

/**
 * The app pid an rpc records: `appPid`, else a positive integer `KATY_APP_PID`, else none. `KATY_APP_PID` is taken out
 * of `env` (and this process's environment) once read: it names this rpc's app, not that of a process the rpc starts.
 */
export function appPidOf(options: RpcOptions, env: NodeJS.ProcessEnv): number | undefined {
	const raw = env.KATY_APP_PID ?? "";
	delete env.KATY_APP_PID;
	delete process.env.KATY_APP_PID;
	const given = options.appPid ?? (/^\d+$/.test(raw) ? Number(raw) : undefined);
	return given !== undefined && Number.isInteger(given) && given > 0 ? given : undefined;
}

export { slotHolder };

/** Whether a request saves the pilot's state (`save-state`, `state save`): it runs to its end through a stop's signal. */
export function savesState(method: unknown, params: Record<string, unknown>): boolean {
	return method === "save-state" || (method === "state" && params.step === "save");
}

/** The deadline on a state save's git calls over the rpc, and on its shield: 6 s (inside brij's 8 s grace), or KATY_SAVE_GIT_TIMEOUT_MS. */
export function saveGitTimeout(env: NodeJS.ProcessEnv = process.env): number {
	const fromEnv = Number(env.KATY_SAVE_GIT_TIMEOUT_MS);
	return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 6000;
}

/** Why `version` is refused, or null when its major is this protocol's. */
export function versionMismatch(version: unknown): string | null {
	const text = typeof version === "number" ? String(version) : typeof version === "string" ? version.trim() : "";
	const major = /^v?(\d+)(?:\.\d+){0,2}$/.exec(text)?.[1];
	if (major === undefined) return `A protocol version is a number like ${MAJOR} or ${RPC_VERSION}, not ${JSON.stringify(version)}.`;
	if (Number(major) !== MAJOR) return `This katy speaks ${RPC_PROTOCOL} ${RPC_VERSION}; an app built for major ${major} can't use it. Update ${Number(major) < MAJOR ? "the app" : "the katy cape (nosedive pass --attach-cape katy --ref main)"}.`;
	return null;
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/**
 * `katy:rpc`: katy's commands as JSON lines over stdio, for an app that keeps one katy process (brij, helm) instead of
 * starting one per call. Each request is one line, `{"id":<any>,"method":"<command>","params":{...}}`, answered by one
 * line `{"id":<same>,"ok":true,"result":{...}}` (what `nosedive katy:<command>` prints, less its `ok`) or
 * `{"id":<same>,"ok":false,"error","code","status"}`; requests run concurrently, so a `wait` does not hold up a `status`.
 * Katy also writes events with no id: `{"event":"ready","protocol","version","hero","katy","commands"}` first, then
 * `{"event":"changed","katy":<presence>}` whenever what an app shows may have changed, `{"event":"effort",...}` when the
 * main checkout's effort did, and (1.11.0) `{"event":"effort-switch","thread","to","from","state":"preparing"|"ready"|
 * "failed","branch"?,"error"?,"code"?}` as a switchover an `effort-switch` started goes. A refused start writes one
 * `{"event":"refused","code","error"}` and ends. Requests over a named rpc (`--app`) are that app's own: while a session
 * holds katy's claim, katy takes their conversation writes only while the app runs (its `serve.json`, pid alive) and this
 * rpc holds its slot; an unnamed rpc writes as the CLI does (KATY_SESSION or KATY_TOKEN), and reads stay open to both. A named rpc's `ready` also carries `token`, for the app's other processes
 * (its approve hook) to pass as `KATY_TOKEN` to the CLI while this rpc runs; only its hash is written down. The process ends when stdin ends, or with `watchParent` when its parent is
 * gone, or when its app (`appPid`, `KATY_APP_PID`) is gone.
 */
export async function serveRpc(input: Readable, output: Writable, env: Env, options: RpcOptions = {}): Promise<{ refused?: string }> {
	// The app may be gone (brij exited: EPIPE): writes are best-effort then, so a switch in flight still finishes.
	let gone = false;
	output.on("error", () => {
		gone = true;
	});
	const write = (value: unknown) => {
		if (gone || output.destroyed || output.writableEnded) return;
		try {
			output.write(JSON.stringify(value) + "\n");
		} catch {
			gone = true;
		}
	};
	const refuse = (error: KatyError) => {
		write({ event: "refused", code: error.code, error: error.message });
		return { refused: error.code };
	};
	if (options.protocol !== undefined) {
		const why = versionMismatch(options.protocol);
		if (why) return refuse(new KatyError(why, 400, "version"));
	}
	const hero = findHero(env.cwd, env.env);
	const channel = heroChannel(hero, env.now);
	let lock: string | undefined;
	let token: string | undefined;
	const appPid = appPidOf(options, env.env ?? process.env);
	if (options.app !== undefined) {
		if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(options.app)) return refuse(new KatyError(`--app names the app in lowercase kebab, not ${JSON.stringify(options.app)}.`, 400, "invalid"));
		lock = join(channel.dir, "rpc", `${options.app}.json`);
		let held: { pid?: unknown; appPid?: unknown } = {};
		try {
			held = JSON.parse(readFileSync(lock, "utf8"));
		} catch { /* none */ }
		const holder = slotHolder(held);
		if (holder !== null) {
			return refuse(new KatyError(`${options.app} already runs katy:rpc (pid ${holder}): one per app. Use that one, or stop it first.`, 409, "rpc-running"));
		}
		mkdirSync(join(channel.dir, "rpc"), { recursive: true });
		token = mintToken();
		writeSlot(lock, { pid: process.pid, app: options.app, ...(appPid ? { appPid } : {}), since: new Date().toISOString(), version: RPC_VERSION, tokenHash: hashToken(token) });
	}
	const releaseSlot = () => {
		if (!lock) return;
		try {
			if (JSON.parse(readFileSync(lock, "utf8")).pid === process.pid) rmSync(lock, { force: true });
		} catch { /* gone */ }
	};
	// The pilot's presence (here, away, stop; shown as Ship, Tidy, Rest, whose names and meanings it carries as `labels`,
	// 1.26.57): a `presence` event whenever it changes, so an app's switch and banner follow;
	// and (1.26.37) whenever Stop's wind-down moves (`windDown`: winding-down, then safe; gone once Stop is left).
	const presenceKey = (p: { presence: string; windDown?: { state: string; thread: string } } | null | undefined) => (p ? JSON.stringify([p.presence, p.windDown?.state ?? null, p.windDown?.thread ?? null]) : undefined);
	let lastPresence = presenceKey(await channel.pilotPresence().catch(() => null));
	const unwatchChannel = await watchKatyChannel(channel, () => {
		void channel.presence().then((katy) => write({ event: "changed", katy }), () => undefined);
		void channel.pilotPresence().then((now) => {
			const key = presenceKey(now);
			if (key === lastPresence) return;
			lastPresence = key;
			write({ event: "presence", ...now, labels: PRESENCE_LABELS });
		}, () => undefined);
	});
	// A switch (katy:effort, brij's picker, or git switch in a terminal): apps re-read efforts, the PR and the threads.
	const unwatchEffort = watchEffort(hero.dir, (e) => write({ event: "effort", ...e }));
	// Approval cards (1.26.34): brij's named rpc (only brij's: `APPROVER`) sends the pending ones whenever they change, so
	// its page shows and drops them, but only once brij is qualified (running, this rpc's app pid its serve.json's, and a
	// page open: `hello` with `approvals: true`). The rpc signs the decisions brij makes with a key it keeps in memory
	// (`approval-decide`); the public half goes in its slot with that hello. Cards made for an earlier rpc's key can never
	// be answered here: they are ended at once (`stale`), so their hooks fall back to the terminal, and brij is told.
	const approver = options.app === APPROVER && lock !== undefined;
	const signer: Signer | undefined = approver ? newSigner() : undefined;
	const mine = (card: { appKey: string | null }) => Boolean(signer) && card.appKey === signer!.publicKey;
	const stale = approver ? expireApprovals(channel.dir, (card) => !mine(card), "stale") : [];
	let staleNote: string | null = stale.length ? `brij restarted: ${stale.length === 1 ? "a waiting prompt" : `${stale.length} waiting prompts`} went back to the terminal; answer ${stale.length === 1 ? "it" : "them"} there, or re-ask.` : null;
	let lastCards: string | null = null;
	let lastReview: boolean | null = null;
	const checkCards = () => {
		const q = approver ? qualifiedApp(hero.local, channel.dir) : null;
		if (!q || q.pub !== signer?.publicKey) {
			// brij stopped qualifying (its last page closed): the cards it holds ended, so say so with an empty list, or
			// brij would show them again when a page opens.
			if (lastCards !== null && lastCards !== "[]") write({ event: "approvals", approvals: [] });
			lastCards = null;
			return;
		}
		const cards = pendingApprovals(channel.dir);
		// 1.26.48: katy's recommendation on a card changes it too, so brij shows it as soon as it lands.
		const ids = JSON.stringify(cards.map((card) => [card.id, card.recommendation ?? null, card.reason ?? null, card.rule ?? null, card.recommendedBy ?? null]));
		// 1.28.12: the pilot's approval review setting, and whether katy reviewed each card (recommended on it); a
		// change of setting sends the cards again, so brij's toggle and its "Katy reviewing…" follow it.
		const review = approvalReview(hero).on;
		if (ids === lastCards && review === lastReview && !staleNote) return;
		lastCards = ids;
		lastReview = review;
		write({ event: "approvals", approvals: cards.map((card) => ({ ...card, reviewed: Boolean(card.recommendation) })), approvalReview: review, ...(staleNote ? { note: staleNote, stale: stale.map((card) => ({ id: card.id, summary: card.summary, askerShort: card.askerShort })) } : {}) });
		staleNote = null;
	};
	let cardWatch: ReturnType<typeof watchDir> | undefined;
	let cardTick: NodeJS.Timeout | undefined;
	if (approver) {
		try {
			mkdirSync(approvalsDir(channel.dir), { recursive: true });
			cardWatch = watchDir(approvalsDir(channel.dir), { persistent: false }, () => checkCards());
			cardWatch.on("error", () => cardWatch?.close());
		} catch { /* the poll still notices */ }
		// A card past its expiry changes no file, and the app may qualify later: poll too.
		cardTick = setInterval(checkCards, 1_000);
		cardTick.unref();
	}
	const unwatch = () => {
		unwatchChannel();
		unwatchEffort();
		cardWatch?.close();
		if (cardTick) clearInterval(cardTick);
		// This rpc's key goes with it: the cards made for it can't be answered any more, so their hooks fall back now.
		if (signer) expireApprovals(channel.dir, mine, "app-gone");
	};
	write({
		event: "ready", protocol: RPC_PROTOCOL, version: RPC_VERSION, ...(options.app ? { app: options.app } : {}), ...(token ? { token } : {}),
		hero: { id: hero.id, name: hero.name, title: hero.title }, katy: await channel.presence(), presence: { ...await channel.pilotPresence(), labels: PRESENCE_LABELS },
		commands: COMMANDS.map(({ name, usage, side, gist }) => ({ name, usage, side, gist })),
	});
	// The idle takeover's clock (lib/katy/takeover.ts) runs here, in an app's named rpc, not in katy's session: a session
	// mid-turn runs no wait loop, and in chat mode none at all, while the app's rpc runs as long as the app does. A tick
	// is idempotent under the log's lock, so two apps' clocks never act twice.
	let clock: NodeJS.Timeout | undefined;
	if (options.app) {
		const tickMs = Number(env.env?.KATY_TAKEOVER_TICK_MS ?? process.env.KATY_TAKEOVER_TICK_MS) || TAKEOVER_TICK_MS;
		let ticking = false;
		let breakSeen = -1;
		let breakAt = 0;
		// The pilot's doc (who the pilot is takes a git read) is found again on every tick while there is none, so a doc made
		// while katy runs counts at once, and at least every minute, so another pilot's doc does too; its meta.timezone is
		// read on every tick, so an edit counts at once (lib/katy/timezone.ts).
		const pilotDoc = pilotDocLookup(() => currentPilotDoc(hero, env.env ?? process.env), Date.now, PILOT_DOC_RECHECK_MS);
		clock = setInterval(() => {
			if (ticking) return;
			ticking = true;
			void channel.claim()
				.then(async (claim) => {
					const session = claim?.session ?? "katy-clock";
					const docFile = await pilotDoc();
					const zone = docFile ? readPilotDocTimeZone(docFile) : null;
					await takeoverTick(channel, withPilotZone(takeoverConfig(hero.local), zone), session).catch(() => undefined);
					// Stop's wind-down (lib/katy/winddown.ts): Safe to switch once a hold expired or a SubagentStop never came.
					await windDownStep(hero, channel).catch(() => undefined);
					// The end-of-day reminder (lib/katy/breaktime.ts) on the same clock: busy agents and their feats (by name) are what's in flight.
					// Every step of the reminder follows a pilot action, so it reads the log only when the log changed (or every 5 min).
					const mtime = (() => { try { return statLog(`${channel.dir}/log.jsonl`).mtimeMs; } catch { return 0; } })();
					if (mtime === breakSeen && Date.now() - breakAt < 300_000) return;
					breakSeen = mtime;
					breakAt = Date.now();
					await breakTick(channel, withPilotZone(breakConfig(hero.local), zone), session, () => rosterView(hero).roster.filter((r) => r.busy).map((r) => `${r.name}${r.worktree?.feat ? ` on ${docName(hero.dir, r.worktree.feat) ?? `feat ${r.worktree.feat.slice(-6)}`}` : ""}${r.worktree?.branch ? ` (${r.worktree.branch})` : ""}`), wrapUpCompact(hero)).catch(() => undefined);
				})
				.catch(() => undefined)
				.finally(() => { ticking = false; });
		}, tickMs);
		clock.unref();
	}
	// PR watches (lib/katy/pr-watch.ts, katy-rpc 1.27.0) are polled here too, in an app's named rpc, for the same reason:
	// it runs as long as the app does. Two apps' pollers never post a reply twice (checkWatches).
	const stopWatches = options.app ? startWatchPoller(hero, channel, { ...(env.run ? { run: env.run } : {}), ...(env.env ? { env: env.env } : {}), tickMs: Number(env.env?.KATY_PR_WATCH_TICK_MS ?? process.env.KATY_PR_WATCH_TICK_MS) || WATCH_TICK_MS }) : () => undefined;
	const lines = createInterface({ input, terminal: false });
	let parentWatch: NodeJS.Timeout | undefined;
	if (options.watchParent || appPid) {
		const parent = process.ppid;
		parentWatch = setInterval(() => {
			if (options.watchParent && (process.ppid !== parent || !alive(parent))) lines.close();
			// The app itself, behind a launcher's layers (its parent may outlive it).
			if (appPid && !alive(appPid)) lines.close();
		}, 1_000);
		parentWatch.unref();
	}
	const pending = new Set<Promise<unknown>>();
	// What a command runs on after its answer (the effort switchover): its events go out as it goes; stdin ending waits for
	// it, and so does a SIGTERM, SIGINT or SIGHUP (brij stopping kills its rpc after 2 s): the switch finishes on its own,
	// then the signal takes effect. Only a SIGKILL cuts it short, and then the next katy (an rpc, effort-switch or
	// katy:status) says so in its thread (reapSwitch).
	const deferred = new Set<Promise<unknown>>();
	let signalled: NodeJS.Signals | null = null;
	const SIGNALS: NodeJS.Signals[] = ["SIGTERM", "SIGINT", "SIGHUP"];
	let inputEnded = false;
	const onSignal = (signal: NodeJS.Signals) => {
		// A second one while stdin is still open (Ctrl-C twice at a terminal running katy:rpc) means it: exit now, the switch
		// cut short (the next effort-switch reaps it). After stdin ended (the app is stopping: a group-wide signal, then its
		// own SIGTERM), signals only wait for the switch.
		if (signalled && !inputEnded) process.exit(128 + (signal === "SIGINT" ? 2 : signal === "SIGHUP" ? 1 : 15));
		signalled = signal;
	};
	// Shielded from the request's arrival (before its first event) until its switch is done.
	let shields = 0;
	const shield = () => {
		if (shields++ === 0) for (const signal of SIGNALS) process.on(signal, onSignal);
		let off = false;
		return () => {
			if (off) return;
			off = true;
			if (--shields) return;
			for (const signal of SIGNALS) process.off(signal, onSignal);
			if (signalled) process.kill(process.pid, signalled);
		};
	};
	const served: Env = { ...env, ...(signer ? { approvalSigner: signer } : {}), emit: (event) => write(event), defer: (job) => {
		const unshield = shield();
		const held: Promise<unknown> = job.catch(() => undefined).finally(() => {
			pending.delete(held);
			deferred.delete(held);
			unshield();
		});
		pending.add(held);
		deferred.add(held);
	} };
	// A switch an earlier katy:rpc died in the middle of is reaped by the next effort-switch (guarded), never at an rpc's
	// start (before any guard): katy:status reports it meanwhile.
	try {
		for await (const line of lines) {
			if (!line.trim()) continue;
			let request: { id?: unknown; method?: unknown; params?: unknown };
			try {
				request = JSON.parse(line);
			} catch {
				write({ id: null, ...failure(Object.assign(new Error("Each line is one JSON request."), { code: "parse", status: 400 })) });
				continue;
			}
			const id = request?.id ?? null;
			const params = request?.params && typeof request.params === "object" && !Array.isArray(request.params) ? request.params as Record<string, unknown> : {};
			if (request?.method === "hello") {
				const why = versionMismatch(params.version);
				// 1.26.34: a named app says whether a page is open to show approval cards (`approvals: true` or false), recorded in
				// its slot with this rpc's public key, so katy's permission hook holds a harness prompt only for an app that shows it.
				let approvals: boolean | undefined;
				if (!why && lock && signer && typeof params.approvals === "boolean") {
					try {
						const held = JSON.parse(readFileSync(lock, "utf8")) as Record<string, unknown>;
						if (held.pid === process.pid) {
							writeSlot(lock, { ...held, approvals: params.approvals, approvalsKey: signer.publicKey });
							approvals = params.approvals;
							// A page opened: send it the cards again. None shows them any more: the ones waiting fall back to the
							// terminal now, not at their expiry, and checkCards tells brij its list is empty.
							if (params.approvals) lastCards = null;
							else expireApprovals(channel.dir, mine, "page-closed");
							checkCards();
						}
					} catch { /* the slot is gone: nothing to record */ }
				}
				write(why ? { id, ...failure(new KatyError(why, 400, "version")) } : { id, ok: true, result: { protocol: RPC_PROTOCOL, version: RPC_VERSION, ...(approvals !== undefined ? { approvals } : {}) } });
				continue;
			}
			// Shielded too: a state save (it pushes the pilot's state ref), so brij stopping never cuts a push short. Its git
			// runs in a process group of its own (an app's group-wide SIGTERM can't reach it) with a deadline on each call, and
			// the shield lifts at that deadline anyway, so a stalled push never holds a stop past it (brij waits 8 s).
			const saving = savesState(request?.method, params);
			const unshield = request?.method === "effort-switch" || (request?.method === "effort" && (params.name !== undefined)) || saving ? shield() : () => undefined;
			const saveMs = saving ? saveGitTimeout(env.env ?? process.env) : 0;
			const cap = saving ? setTimeout(unshield, saveMs) : undefined;
			cap?.unref();
			const run = (method: string) => runCommand(method, params, { ...served, writer: options.app ? { rpc: { app: options.app } } : { rpc: {}, ...writerFromEnv(env.env ?? process.env) } });
			const job = (typeof request?.method === "string"
				? saving ? withGitDetached(() => withGitTimeout(saveMs, () => run(request.method as string))) : run(request.method)
				: Promise.reject(Object.assign(new Error("A request names its method."), { code: "invalid", status: 400 })))
				.then(({ ok: _ok, ...result }) => write({ id, ok: true, result }), (error: unknown) => write({ id, ...failure(error) }))
				.finally(() => {
					pending.delete(job);
					if (cap) clearTimeout(cap);
					unshield();
				});
			pending.add(job);
		}
		inputEnded = true;
		// Requests first (their writes may need this rpc's app slot), then the slot goes, then the switches run on.
		await Promise.allSettled([...pending].filter((p) => !deferred.has(p)));
		releaseSlot();
		await Promise.allSettled(pending);
	} finally {
		if (parentWatch) clearInterval(parentWatch);
		if (clock) clearInterval(clock);
		stopWatches();
		unwatch();
		releaseSlot();
	}
	return {};
}
