import type { ActionCall } from "nosedive-core";
import { i9606550308645f1ca1acdded49e50619 } from "./i9606550308645f1ca1acdded49e50619.ts";

export async function i01a25ba20d407e3b9f344f4a451ecd89(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u9606550308645f1ca1acdded49e50619": // approval <approval> <outcome> --command <command> [--pilot <user>] [--via <app>]
			return i9606550308645f1ca1acdded49e50619(call.args, call.ctx);
		default:
			throw new Error(`approval has no impl for ${call.usage}`);
	}
}
