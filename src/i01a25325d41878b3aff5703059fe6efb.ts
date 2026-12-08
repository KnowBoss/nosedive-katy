import type { ActionCall } from "nosedive-core";
import { i62180b1967415409bc355ea1bb9dbfd6 } from "./i62180b1967415409bc355ea1bb9dbfd6.ts";

export async function i01a25325d41878b3aff5703059fe6efb(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u62180b1967415409bc355ea1bb9dbfd6": // answer <question> <option> --pilot <user> [--device <id>] [--via <app>]
			return i62180b1967415409bc355ea1bb9dbfd6(call.args, call.ctx);
		default:
			throw new Error(`answer has no impl for ${call.usage}`);
	}
}
