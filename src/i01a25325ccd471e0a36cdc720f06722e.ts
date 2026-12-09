import type { ActionCall } from "nosedive-core";
import { i4a08032b8a795109b83814b52479833b } from "./i4a08032b8a795109b83814b52479833b.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u4a08032b8a795109b83814b52479833b": // ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>]
			return i4a08032b8a795109b83814b52479833b(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
