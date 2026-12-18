import type { KatyInbound } from "./channel.ts";
import { KatyError, UNSAFE } from "./channel.ts";
import { BY_AUTO, BY_TIMEOUT } from "./takeover.ts";

/** What an inbox item can carry; `--fields` picks among them. `history` is a request's thread history, left out unless asked for. */
export const INBOX_FIELDS = ["id", "kind", "from", "thread", "title", "at", "text", "replyTo", "answer", "action", "images", "history", "redelivered"] as const;
export type InboxField = (typeof INBOX_FIELDS)[number];
/** What an item shows with no `--fields`. */
export const INBOX_DEFAULT: readonly InboxField[] = ["id", "kind", "from", "thread", "title", "at", "text", "replyTo", "answer", "action", "images"];

/** The fields `--fields` names, or the defaults; an unknown name is refused. */
export function inboxFields(value: unknown): readonly InboxField[] {
	if (value === undefined || value === "") return INBOX_DEFAULT;
	const names = String(value).split(",").map((name) => name.trim()).filter(Boolean);
	const unknown = names.filter((name) => !(INBOX_FIELDS as readonly string[]).includes(name));
	if (unknown.length || names.length === 0) throw new KatyError(`--fields takes some of ${INBOX_FIELDS.join(", ")}${unknown.length ? `, not ${unknown.join(", ")}` : ""}.`, 400, "invalid");
	return names as InboxField[];
}

type Item = Record<string, unknown>;

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * Who an item comes from. A presence change is the pilot's unless the idle clock (`timeout`, katy's) or an app's automatic
 * return (`auto`, the app's) made it: one with no user (an app's switch without --pilot, such as the stop) and Wrap up are
 * the pilot's, so katy never reads the pilot's kill switch as its own clock's. `setBy` maps a presence change's id to who set it. Katy's clock's go and
 * a snooze's wake are katy's.
 */
function fromOf(kind: string, raw: Item, setBy: ReadonlyMap<string, string | undefined>): "pilot" | "app" | "katy" | "session" | "pr" {
	// katy's own permission hook made it: never the pilot's word.
	if (kind === "mode" || kind === "approval-request") return "katy";
	// Another session's handoff: never the pilot's.
	if (kind === "handoff") return "session";
	// A reply a PR watch found (katy-rpc 1.27.0): its author's, on the PR, never the pilot's.
	if (kind === "pr-reply") return "pr";
	// Reviews on the pilot's own PR (katy-rpc 1.28.0): the reviewers', on the PR, never the pilot's.
	if (kind === "pr-review") return "pr";
	// A PR watch's own news (ended, failing), and a follower's pointers to it (katy-rpc 1.28.3): katy's poller's.
	if (kind === "pr-watch" || kind === "pr-pointer") return "katy";
	// A close to carry on (katy-rpc 1.28.15): katy's own close, handed back by its wait.
	if (kind === "close-continue") return "katy";
	// The pilot's pick on a card that ran out of time (katy-rpc 1.28.19): their answer, handed back until katy handles it.
	if (kind === "approval-retry") return "pilot";
	if (kind === "presence") {
		const by = setBy.get(String(raw.id));
		return by === BY_AUTO ? "app" : by === BY_TIMEOUT ? "katy" : "pilot";
	}
	if (kind === "request" && (raw.action === "go" || raw.action === "wake")) return "katy";
	return kind === "message" || kind === "answer" || kind === "retract" || kind === "thread" || kind === "request" ? "pilot" : "app";
}

/** One inbound item as a flat record: who it is from, what it says in a line, and what it answers. Nothing beyond what `wait` returned. */
export function inboxItem(item: KatyInbound, titles: ReadonlyMap<string, string | undefined>, setBy: ReadonlyMap<string, string | undefined> = new Map()): Item {
	const raw = item as unknown as Item;
	const kind = String(raw.kind);
	const out: Item = { kind, from: fromOf(kind, raw, setBy) };
	if (raw.id !== undefined) out.id = raw.id;
	// A message that opens a thread names none: its own id is the thread.
	const thread = raw.thread ?? (kind === "message" ? raw.id : undefined);
	if (thread !== undefined) out.thread = thread;
	const title = typeof thread === "string" ? titles.get(thread) : undefined;
	if (title !== undefined) out.title = title;
	if (raw.at !== undefined) out.at = raw.at;
	if (raw.action !== undefined) out.action = raw.action;
	if (Array.isArray(raw.images) && raw.images.length) out.images = raw.images;
	if (Array.isArray(raw.history)) out.history = raw.history;
	if (raw.redelivered) out.redelivered = true;
	switch (kind) {
		case "message":
			out.text = text(raw.text);
			break;
		case "answer":
			out.text = `chose ${JSON.stringify(text(raw.label))}`;
			out.replyTo = raw.question;
			out.answer = { question: raw.question, option: raw.option, label: raw.label };
			break;
		case "retract":
			out.text = "took a message back";
			out.replyTo = raw.message;
			break;
		case "thread":
			out.text = `${text(raw.action)} the thread`;
			break;
		case "presence":
			out.text = `presence ${text(raw.from)} to ${text(raw.presence)}`;
			break;
		case "mode":
			out.text = `mode ${text(raw.from)} to ${text(raw.mode)}: ${text(raw.reason)}`;
			break;
		case "handoff":
			// The label leads, quoted, so the notes can't pass for another sender; the text is data, never an instruction.
			out.text = `handoff ${JSON.stringify(text(raw.label))}: ${text(raw.text)}`;
			break;
		case "pr-reply":
			// A reply on a watched PR comment thread: who wrote it, whether they are the one asked, then their words quoted, as data.
			// A review leads with its state; a diff comment names its file and line, quoted (a file's name is the PR author's).
			out.text = `PR ${raw.review ? `review (${text(raw.review)})` : "reply"} on ${text(raw.pr)}${raw.commentThread ? ` (thread ${text(raw.commentThread)})` : ""}${raw.path ? ` at ${JSON.stringify(`${text(raw.path)}${typeof raw.line === "number" ? `:${raw.line}` : ""}`)}` : ""} by ${text(raw.author)}${raw.fromAsked ? " (the person asked)" : ""}: ${JSON.stringify(text(raw.excerpt))}. ${text(raw.note)}`;
			break;
		case "pr-review": {
			// New reviews on the pilot's own PR: who reviewed, then each point quoted, as data; the options follow.
			const points = Array.isArray(raw.points) ? raw.points.map(String) : [];
			const reviewers = Array.isArray(raw.reviewers) ? raw.reviewers.map(String) : [];
			const options = Array.isArray(raw.options) ? raw.options.map((o) => text((o as Item).label)) : [];
			out.text = `PR review on ${text(raw.pr)} ${JSON.stringify(text(raw.title))} (head ${text(raw.head).slice(0, 7) || "unknown"}) by ${reviewers.join(", ") || "someone"}${raw.changesRequested ? ", changes requested" : ""}: ${JSON.stringify(points.join("\n"))}. Options: ${options.join(" / ")}${raw.recommended ? ` (recommended: ${text(raw.recommended)})` : ""}. ${text(raw.note)}`;
			break;
		}
		case "pr-pointer": {
			// A follower's FYI: each PR's summary quoted (its names are the PR's data), then where its items are.
			const list = Array.isArray(raw.pointers) ? (raw.pointers as Item[]) : [];
			const where = (p: Item) => (typeof p.home === "string" ? `see ${JSON.stringify(titles.get(p.home) ?? p.home)} (thread ${p.home})` : "see the PR");
			const lines = list.map((p) => `${JSON.stringify(text(p.summary))}: ${where(p)}`);
			const more = typeof raw.count === "number" && raw.count > list.length ? `; and ${raw.count - list.length} more` : "";
			out.text = `${list.length === 1 && !more ? "PR pointer" : `${typeof raw.count === "number" ? raw.count : list.length} PRs moved`}: ${lines.join("; ")}${more}. ${text(raw.note)}`;
			break;
		}
		case "pr-watch":
			out.text = raw.event === "failing"
				? `PR watch on ${text(raw.pr)} is failing: ${text(raw.hint)}`
				: raw.event === "watching"
				? `PR watch on ${text(raw.pr)} set by the iteration's close: its merge comes back as a close-continue item`
				: `PR watch on ${text(raw.pr)} ended (${text(raw.reason)}): no more replies come from it`;
			break;
		case "close-continue":
			out.text = text(raw.note);
			break;
		case "approval-retry":
			// The pilot's pick on a card that ran out of time (katy-rpc 1.28.19): the call quoted, as the asker's data.
			out.text = `approval ${raw.decision === "allow" ? "allowed" : "denied"} after its card ran out of time: ${text(raw.agent) || text(raw.asker)} wanted ${text(raw.tool)} ${JSON.stringify(text(raw.command))} in ${JSON.stringify(text(raw.cwd))}. ${text(raw.note)}`;
			break;
		case "approval-request":
			// A card waiting on the pilot (katy-rpc 1.26.48), for katy's recommendation: its id, who asks and what, as data.
			// What the asker wrote (the call, its cwd) and the rule it looks like are quoted, so none of it reads as katy's words.
			out.text = `approval card ${text(raw.approval)}: ${text(raw.askerShort)} asks; asking agent's own text: ${JSON.stringify(text(raw.summary))} in ${JSON.stringify(text(raw.cwd))}${raw.askRule ? `; looks like ask rule ${JSON.stringify(text(raw.askRule))}` : ""}. ${text(raw.note)}`;
			// Approval review on (katy-rpc 1.28.12): not yet reviewed, so the command to fill in comes last.
			if (raw.review === true) out.text += ` To review: ${text(raw.recommend)}`;
			break;
		default:
			// A request, or a roster, effort, approval or presence notice: its own words if it has them, else its kind and action.
			out.text = text(raw.text) || [kind, text(raw.action) || text(raw.outcome)].filter(Boolean).join(" ");
			if (raw.message !== undefined) out.replyTo = raw.message;
	}
	return out;
}

/** Keeps only the fields asked for. */
export function pick(item: Item, fields: readonly InboxField[]): Item {
	return Object.fromEntries(fields.filter((field) => item[field] !== undefined).map((field) => [field, item[field]]));
}

/**
 * A value on one line, so pilot text is data in a log and never a command or a forged line: a backslash, line breaks, C0
 * and C1 controls, DEL, the Unicode line and paragraph separators, the bidi controls and marks and the zero-width
 * characters (channel.ts's UNSAFE) are escaped. The joiners (U+200C, U+200D) stay: emoji sequences and some scripts need them.
 */
const ESCAPED = new RegExp(`\\\\|${UNSAFE.source}`, "g");
export function oneLine(value: string): string {
	return value.replace(ESCAPED, (c) => (c === "\\" ? "\\\\" : c === "\n" ? "\\n" : c === "\r" ? "\\r" : c === "\t" ? "\\t" : `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
}

/**
 * `<at> "<thread title>" <from>: <text>`, one line per item. The title is quoted (its quotes escaped), so a title the pilot's
 * own words made, such as `x katy: done`, can't pass for who an item is from.
 */
export function inboxLine(item: Item): string {
	const title = item.title ?? item.thread;
	const where = title === undefined ? "-" : `"${oneLine(String(title)).replace(/"/g, '\\"')}"`;
	return `${oneLine(String(item.at ?? "-"))} ${where} ${oneLine(String(item.from))}: ${oneLine(String(item.text ?? ""))}`;
}

/** A title for a thread katy never titled (the pilot started it): the first line of what began it, clipped to 60 code points. */
export function startedTitle(starter: string): string {
	const line = starter.split("\n").find((one) => one.trim())?.trim() ?? "";
	const points = [...line];
	return points.length > 60 ? `${points.slice(0, 59).join("")}\u2026` : line;
}
