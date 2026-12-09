import type { ActionCall } from "nosedive-core";
import { i45f214171f575ec8917f64de93a1c0cc } from "./i45f214171f575ec8917f64de93a1c0cc.ts";

export async function i01a25bb5b80a7704abb5936717abf1c5(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u45f214171f575ec8917f64de93a1c0cc": // restore-state
			return i45f214171f575ec8917f64de93a1c0cc(call.args, call.ctx);
		default:
			throw new Error(`restore-state has no impl for ${call.usage}`);
	}
}
