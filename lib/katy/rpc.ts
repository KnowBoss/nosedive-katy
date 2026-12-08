import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { watchKatyChannel } from "./channel.ts";
import { COMMANDS, failure, runCommand, type Env } from "./commands.ts";
import { findHero, heroChannel } from "./hero.ts";

/**
 * `katy:rpc`: katy's commands as JSON lines over stdio, for an app that keeps one katy process (helm, the bridge) instead
 * of starting one per call. Each request is one line, `{"id":<any>,"method":"<command>","params":{...}}`, answered by one
 * line `{"id":<same>,"ok":true,"result":{...}}` (what `nosedive katy:<command>` prints, less its `ok`) or `{"id":<same>,"ok":false,"error","code","status"}`; requests run concurrently, so
 * a `wait` does not hold up a `status`. Katy also writes events with no id: `{"event":"ready","hero","commands"}` first,
 * then `{"event":"changed","katy":<presence>}` whenever what an app shows may have changed (the log grew, katy connected,
 * disconnected, started or stopped listening). The process ends when stdin ends.
 */
export async function serveRpc(input: Readable, output: Writable, env: Env): Promise<void> {
	const write = (value: unknown) => void output.write(JSON.stringify(value) + "\n");
	const hero = findHero(env.cwd, env.env);
	const channel = heroChannel(hero, env.now);
	const unwatch = await watchKatyChannel(channel, () => {
		void channel.presence().then((katy) => write({ event: "changed", katy }), () => undefined);
	});
	write({ event: "ready", hero: { id: hero.id, name: hero.name, title: hero.title }, katy: await channel.presence(), commands: COMMANDS.map(({ name, usage, side, gist }) => ({ name, usage, side, gist })) });
	const lines = createInterface({ input, terminal: false });
	const pending = new Set<Promise<void>>();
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
		const job = (typeof request?.method === "string"
			? runCommand(request.method, params, env)
			: Promise.reject(Object.assign(new Error("A request names its method."), { code: "invalid", status: 400 })))
			.then(({ ok: _ok, ...result }) => write({ id, ok: true, result }), (error: unknown) => write({ id, ...failure(error) }))
			.finally(() => pending.delete(job));
		pending.add(job);
	}
	await Promise.allSettled(pending);
	unwatch();
}
