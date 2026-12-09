import type { ActionCall } from "nosedive-core";
import { i632e0d69b8e65760993e01fc5ce82ddb } from "./i632e0d69b8e65760993e01fc5ce82ddb.ts";

export async function i01a25ba1f3107b199eba8b261d77a33d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u632e0d69b8e65760993e01fc5ce82ddb": // seen <thread> --pilot <user> [--device <id>] [--via <app>]
			return i632e0d69b8e65760993e01fc5ce82ddb(call.args, call.ctx);
		default:
			throw new Error(`seen has no impl for ${call.usage}`);
	}
}
