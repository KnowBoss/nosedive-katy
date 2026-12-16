import type { ActionCall } from "nosedive-core";
import { if53564e2dfcc5aacafc2a3421574da28 } from "./if53564e2dfcc5aacafc2a3421574da28.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf53564e2dfcc5aacafc2a3421574da28": // ask <session> <question> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>] [--supersedes <ids>]
			return if53564e2dfcc5aacafc2a3421574da28(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
