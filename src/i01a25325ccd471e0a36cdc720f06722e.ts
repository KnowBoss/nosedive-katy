import type { ActionCall } from "nosedive-core";
import { i586c5f486bed5a32be90809807f6a387 } from "./i586c5f486bed5a32be90809807f6a387.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u586c5f486bed5a32be90809807f6a387": // ask <session> <question> <options>... [--thread <id>] [--reply-to <id>] [--title <title>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>] [--kind <kind>] [--feat <id>] [--grant:<n> <command>]... [--grant-cwd <dir>]
			return i586c5f486bed5a32be90809807f6a387(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
