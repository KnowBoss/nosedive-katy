import type { ActionCall } from "nosedive-core";
import { i593b05d433fe51e6930e030cdabb32ee } from "./i593b05d433fe51e6930e030cdabb32ee.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u593b05d433fe51e6930e030cdabb32ee": // say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan]
			return i593b05d433fe51e6930e030cdabb32ee(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
