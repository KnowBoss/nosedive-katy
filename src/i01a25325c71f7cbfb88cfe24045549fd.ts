import type { ActionCall } from "nosedive-core";
import { ifb37dc3372d3561c94e9ed582508641b } from "./ifb37dc3372d3561c94e9ed582508641b.ts";

export async function i01a25325c71f7cbfb88cfe24045549fd(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ufb37dc3372d3561c94e9ed582508641b": // connect <session> [--harness <name>] [--model <name>] [--mode <mode>] [--take-over]
			return ifb37dc3372d3561c94e9ed582508641b(call.args, call.ctx);
		default:
			throw new Error(`connect has no impl for ${call.usage}`);
	}
}
