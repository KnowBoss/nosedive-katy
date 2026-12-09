import type { ActionCall } from "nosedive-core";
import { i963fe3b6af7355c9826c40510c90eea9 } from "./i963fe3b6af7355c9826c40510c90eea9.ts";

export async function i01a25bd89afd75adaa2327c49f9ce1ff(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u963fe3b6af7355c9826c40510c90eea9": // state-file <path>
			return i963fe3b6af7355c9826c40510c90eea9(call.args, call.ctx);
		default:
			throw new Error(`state-file has no impl for ${call.usage}`);
	}
}
