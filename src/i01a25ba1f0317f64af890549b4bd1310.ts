import type { ActionCall } from "nosedive-core";
import { ia87ded0b290b5c779f1e15b6f646b7c9 } from "./ia87ded0b290b5c779f1e15b6f646b7c9.ts";

export async function i01a25ba1f0317f64af890549b4bd1310(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua87ded0b290b5c779f1e15b6f646b7c9": // delete <thread> --pilot <user> [--device <id>] [--via <app>]
			return ia87ded0b290b5c779f1e15b6f646b7c9(call.args, call.ctx);
		default:
			throw new Error(`delete has no impl for ${call.usage}`);
	}
}
