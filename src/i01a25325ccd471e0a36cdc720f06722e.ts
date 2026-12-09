import type { ActionCall } from "nosedive-core";
import { i5d5c44be2e6c549f9f26a5f69d22d086 } from "./i5d5c44be2e6c549f9f26a5f69d22d086.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u5d5c44be2e6c549f9f26a5f69d22d086": // ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>]
			return i5d5c44be2e6c549f9f26a5f69d22d086(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
