import type { ActionCall } from "nosedive-core";
import { ia904664b20c65f73bebe51bc42a7a6b8 } from "./ia904664b20c65f73bebe51bc42a7a6b8.ts";

export async function i01a25325c71f7cbfb88cfe24045549fd(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua904664b20c65f73bebe51bc42a7a6b8": // connect <session> [--harness <name>] [--mode <mode>] [--take-over]
			return ia904664b20c65f73bebe51bc42a7a6b8(call.args, call.ctx);
		default:
			throw new Error(`connect has no impl for ${call.usage}`);
	}
}
