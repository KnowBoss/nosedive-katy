import type { KatyEvent } from "./channel.ts";

/**
 * The pilot's timezone (katy-rpc 1.28.13), so katy's wall-clock times ("since 09:28", "before 14:15") and "midnight" are
 * the pilot's, not the machine's katy runs on (a cloud dev box is often in UTC):
 *
 * 1. the pilot's own setting: `meta.timezone` on their `kind: pilot` doc (the pilot katy's state resolves, lib/katy/pilots.ts);
 * 2. else the zone an app sends (`Intl.DateTimeFormat().resolvedOptions().timeZone`) as `timeZone` with its presence and
 *    typing pings (`presence ... --time-zone <zone>`), kept on the signal katy logs, the latest valid one counting;
 * 3. else the machine's own zone, as before.
 *
 * A zone `Intl.DateTimeFormat` refuses is ignored, wherever it comes from; `katy:status` shows the zone in use, its
 * source, and a pilot doc's value it ignored. Durations (the 4 h day gap, Break after, the
 * idle timer) don't depend on it.
 */

/** `value` when it is a timezone `Intl.DateTimeFormat` accepts (an IANA name such as `America/Toronto`), else undefined. */
export function validTimeZone(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	const zone = value.trim();
	if (!zone || zone.length > 64) return undefined;
	try {
		new Intl.DateTimeFormat(undefined, { timeZone: zone });
		return zone;
	} catch {
		return undefined;
	}
}

/** The latest valid zone an app sent, on the pilot's presence, activity or timezone signals, or undefined. */
export function latestTimeZone(events: readonly KatyEvent[]): string | undefined {
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i]!;
		if (event.kind !== "signal" || (event.type !== "presence" && event.type !== "activity" && event.type !== "timezone")) continue;
		const zone = validTimeZone(event.data.timeZone);
		if (zone) return zone;
	}
	return undefined;
}

/** The pilot's zone: their pilot doc's `meta.timezone` when valid, else the latest an app sent, else undefined (the machine's). */
export function pilotTimeZone(events: readonly KatyEvent[], pilotDoc?: string | null): string | undefined {
	return validTimeZone(pilotDoc) ?? latestTimeZone(events);
}

/** A clock's config with the pilot doc's zone on it (`timeZone`), when the doc gives one; as it was otherwise. */
export function withPilotZone<T extends { timeZone?: string }>(config: T | null, pilotDoc: string | null | undefined): T | null {
	return config && pilotDoc ? { ...config, timeZone: pilotDoc } : config;
}

/** The machine's own zone, as Intl reads it (a UTC box says UTC). */
export function machineTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/**
 * What `katy:status` shows of the pilot's clock: the zone in use and where it came from, `pilot-doc` (their pilot doc's
 * `meta.timezone`), `app` (the latest an app sent) or `machine`; and `ignored`, the pilot doc's value when it isn't a
 * zone `Intl.DateTimeFormat` takes, with why.
 */
export function timeZoneView(events: readonly KatyEvent[], pilotDoc?: string | null) {
	const fromDoc = validTimeZone(pilotDoc);
	const fromApp = latestTimeZone(events);
	const ignored = pilotDoc && !fromDoc ? { ignored: { value: pilotDoc, why: "the pilot doc's meta.timezone isn't an IANA zone (such as America/Toronto): ignored" } } : {};
	if (fromDoc) return { zone: fromDoc, source: "pilot-doc" as const };
	if (fromApp) return { zone: fromApp, source: "app" as const, ...ignored };
	return { zone: machineTimeZone(), source: "machine" as const, ...ignored };
}

const formats = new Map<string, Intl.DateTimeFormat>();
function format(zone: string): Intl.DateTimeFormat {
	let f = formats.get(zone);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
		formats.set(zone, f);
	}
	return f;
}

/** The wall-clock fields of `at` in `zone`. */
function wall(at: number, zone: string) {
	const parts = Object.fromEntries(format(zone).formatToParts(new Date(at)).map((p) => [p.type, p.value]));
	return { year: Number(parts.year), month: Number(parts.month), day: Number(parts.day), hour: Number(parts.hour) % 24, minute: Number(parts.minute), second: Number(parts.second) };
}

/** `zone`'s offset from UTC at `at`, in ms (UTC−5: −5 h). */
function offset(at: number, zone: string): number {
	const w = wall(at, zone);
	return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(at / 1000) * 1000;
}

/** `at` as `HH:MM` on the pilot's clock (`zone`), or the machine's with none. */
export function wallClock(at: number, zone?: string): string {
	if (!zone) {
		const date = new Date(at);
		return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
	}
	const w = wall(at, zone);
	return `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`;
}

/** The next midnight after `at` on the pilot's clock (`zone`), or the machine's with none. */
export function midnightAfter(at: number, zone?: string): number {
	if (!zone) {
		const date = new Date(at);
		date.setHours(24, 0, 0, 0);
		return date.getTime();
	}
	const w = wall(at, zone);
	// The next day's 00:00 as if UTC, shifted by the zone's offset there (twice, so a DST change that day settles).
	const target = Date.UTC(w.year, w.month - 1, w.day + 1);
	let guess = target - offset(target, zone);
	guess = target - offset(guess, zone);
	return guess > at ? guess : midnightAfter(at + 3_600_000, zone);
}
