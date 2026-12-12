import { harnessKey } from "./tested-setups.ts";
/**
 * What `katy:onboard` tells a session about its own harness: the skill and the playbook name no harness-only tool, so
 * where the session id comes from, how to wait on the pilot, how to ask, and how to run work in the background come from
 * here. An unknown harness gets the generic notes, which every harness can follow.
 */
export type HarnessNotes = {
	name: string;
	known: boolean;
	/** Where the session id for `--session` comes from. */
	session: string;
	/** How to run `katy:wait` so a message from the pilot wakes the session (hook mode). */
	wait: string;
	/** How to put a question with options to the pilot in the session itself (chat mode). */
	ask: string;
	/** How to run long work without going quiet: subagents or background jobs. */
	background: string;
};

const GENERIC: Omit<HarnessNotes, "name" | "known"> = {
	session: "Use your chat session id if you can read it; otherwise make one up as `<harness>-<8 random hex>` and keep it for the whole session.",
	wait: "Run `katy:wait` in the foreground: it returns within 110 s (under a shell's two-minute limit); run it again at once when it comes back empty.",
	ask: "Write the question with numbered options in your reply and let the pilot answer in their next message.",
	background: "Hand long work to a subagent or a background job if your harness has one, named for its roster name; otherwise tell the pilot you are going heads-down, on what and until when, and check back by then.",
};

const NOTES: Record<string, Partial<Omit<HarnessNotes, "name" | "known">>> = {
	"claude-code": {
		session: "Use your Claude Code session id, `$CLAUDE_CODE_SESSION_ID` in your shell (the compaction hooks match it), else `claude-code-<8 random hex>`; keep it for the whole session.",
		wait: "Run `katy:wait <session> --timeout 3300` as a background Bash command (`run_in_background`) on its own: its exit notifies you, so you stay free to work, and a background command has no two-minute limit, so 55 minutes keeps an idle wait inside the one-hour prompt cache instead of waking you every 110 s. Start it again at once when it comes back empty. Run say, ask, propose and ack in the foreground, never chained into the wait's command, and read their answers. Never watch an app's output with Monitor. In hook mode end each turn with no text: nothing written in the session reaches the pilot.",
		ask: "Use the AskUserQuestion tool for a real choice (2 to 4 options, the recommended one first); numbered options in text otherwise.",
		background: "Start each subagent with the Agent tool in the background, its description opening with its roster name (\"ada-voss: port the roster\"); send a course correction to the running one with SendMessage; relay its report. Stay responsive to the pilot.",
	},
	codex: {
		background: "Codex runs commands one at a time: keep each step short, or start a second Codex session in another worktree for long work and say so.",
	},
	opencode: {
		background: "Use the task tool to hand long work to a subagent, and relay its report.",
	},
	copilot: {},
	gemini: {},
};

/** The notes for `name`, keyed as `harnessKey` keys it (`Claude Code`, `claude_code` and `claude` are Claude Code), else the generic ones. */
export function harnessNotes(name: string): HarnessNotes {
	const key = harnessKey(name);
	const specific = NOTES[key];
	return { name: key || "unknown", known: specific !== undefined, ...GENERIC, ...(specific ?? {}) };
}

export const KNOWN_HARNESSES = Object.keys(NOTES);
