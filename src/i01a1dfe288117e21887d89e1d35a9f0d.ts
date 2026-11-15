/** How long an instance may go unused before it is stopped; the guest's is never. @see kb/01a1dfe2-8811-7e21-887d-89e1d35a9f0d.md */
export const IDLE_MS = 30 * 60 * 1000;

/** What a started OpenCode offers the manager: where it listens, how to end it and its tree, and when it ended by itself or otherwise. */
export type RunningInstance = { port: number; stop(): Promise<void>; exited: Promise<void> };
export type StartInstance = (key: string) => Promise<RunningInstance>;

export type InstanceOptions = {
	idleMs?: number;
	now?: () => number;
	/** One line for stderr per start, stop and death. */
	log?: (line: string) => void;
	/** An instance that is never stopped for being idle. */
	keepAlive?: (key: string) => boolean;
};

export type Instances = {
	/** The port of the key's instance, starting it first when it is not up; a request that finds it starting waits for that start. */
	port(key: string): Promise<number>;
	/** The port of the key's instance when it is up now, and never starts one. */
	running(key: string): number | undefined;
	/** Marks a request in flight for the key, which counts as use now and when it ends; returns what ends it. */
	begin(key: string): () => void;
	/** Stops every instance that has been unused for the idle time and has no request in flight; says which. */
	sweep(): Promise<string[]>;
	/** Stops every instance, and refuses to start another. */
	stopAll(): Promise<void>;
};

type Entry = { starting: Promise<RunningInstance>; run?: RunningInstance; lastUsed: number; active: number };

/**
 * Keeps one running OpenCode per key.
 *
 * Starting is injected, so the manager needs no OpenCode. Two requests for one key share one start, and a failed start is forgotten so the next request tries again. An instance that exits by itself is forgotten, and the next request starts it again; one stopped here is not counted as having died. Time is whatever `now` says, so tests need no waiting.
 *
 * @see kb/01a1dfe2-8811-7e21-887d-89e1d35a9f0d.md
 */
export function i01a1dfe288117e21887d89e1d35a9f0d(start: StartInstance, options: InstanceOptions = {}): Instances {
	const idleMs = options.idleMs ?? IDLE_MS;
	const now = options.now ?? Date.now;
	const log = options.log ?? (() => undefined);
	const keepAlive = options.keepAlive ?? (() => false);
	const entries = new Map<string, Entry>();
	let closed = false;

	const launch = (key: string): Entry => {
		const entry: Entry = { lastUsed: now(), active: 0, starting: undefined as unknown as Promise<RunningInstance> };
		entry.starting = start(key).then(
			(run) => {
				entry.run = run;
				run.exited.then(() => {
					if (entries.get(key) !== entry) return;
					entries.delete(key);
					log(`katy: OpenCode for ${key} ended by itself; the next request starts it again`);
				});
				log(`katy: started OpenCode for ${key} on 127.0.0.1:${run.port}`);
				return run;
			},
			(error) => {
				if (entries.get(key) === entry) entries.delete(key);
				throw error;
			},
		);
		// A start nobody is waiting on any more must not be an unhandled rejection.
		entry.starting.catch(() => undefined);
		entries.set(key, entry);
		return entry;
	};

	const stop = async (key: string, why: string): Promise<void> => {
		const entry = entries.get(key);
		if (!entry) return;
		entries.delete(key);
		try {
			await (await entry.starting).stop();
		} catch {
			// It never started, or had gone.
		}
		log(`katy: stopped OpenCode for ${key} (${why})`);
	};

	return {
		async port(key) {
			if (closed) throw new Error("katy is stopping");
			const entry = entries.get(key) ?? launch(key);
			entry.lastUsed = now();
			return (await entry.starting).port;
		},
		running: (key) => entries.get(key)?.run?.port,
		begin(key) {
			const entry = entries.get(key);
			if (!entry) return () => undefined;
			entry.active += 1;
			entry.lastUsed = now();
			return () => {
				entry.active -= 1;
				entry.lastUsed = now();
			};
		},
		async sweep() {
			const idle = [...entries].filter(([key, entry]) => entry.run && !keepAlive(key) && entry.active === 0 && now() - entry.lastUsed >= idleMs).map(([key]) => key);
			await Promise.all(idle.map((key) => stop(key, "idle")));
			return idle;
		},
		async stopAll() {
			closed = true;
			await Promise.all([...entries.keys()].map((key) => stop(key, "katy is stopping")));
		},
	};
}

export const createInstances = i01a1dfe288117e21887d89e1d35a9f0d;
