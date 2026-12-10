import type { ActionCall } from "nosedive-core";
import { if8903061828c5672a9b6539c591523ec } from "./if8903061828c5672a9b6539c591523ec.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf8903061828c5672a9b6539c591523ec": // ask <session> <question> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>]
			return if8903061828c5672a9b6539c591523ec(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
