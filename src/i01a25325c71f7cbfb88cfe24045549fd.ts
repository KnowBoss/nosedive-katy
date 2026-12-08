import type { ActionCall } from "nosedive-core";
import { i996f2a9140e158f39b4214dc41d7fc66 } from "./i996f2a9140e158f39b4214dc41d7fc66.ts";

export async function i01a25325c71f7cbfb88cfe24045549fd(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u996f2a9140e158f39b4214dc41d7fc66": // connect <session> [--harness <name>] [--take-over]
			return i996f2a9140e158f39b4214dc41d7fc66(call.args, call.ctx);
		default:
			throw new Error(`connect has no impl for ${call.usage}`);
	}
}
