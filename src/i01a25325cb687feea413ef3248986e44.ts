import type { ActionCall } from "nosedive-core";
import { i74f3672a213f5d5c8f84641009d3a3e5 } from "./i74f3672a213f5d5c8f84641009d3a3e5.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u74f3672a213f5d5c8f84641009d3a3e5": // say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>]
			return i74f3672a213f5d5c8f84641009d3a3e5(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
