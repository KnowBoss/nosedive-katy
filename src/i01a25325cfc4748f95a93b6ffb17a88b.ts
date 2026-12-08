import type { ActionCall } from "nosedive-core";
import { i5634fd2ac27a5c3e8732db5c7254f11e } from "./i5634fd2ac27a5c3e8732db5c7254f11e.ts";

export async function i01a25325cfc4748f95a93b6ffb17a88b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u5634fd2ac27a5c3e8732db5c7254f11e": // status
			return i5634fd2ac27a5c3e8732db5c7254f11e(call.args, call.ctx);
		default:
			throw new Error(`status has no impl for ${call.usage}`);
	}
}
