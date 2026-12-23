import type { ActionCall } from "nosedive-core";
import { ieda3643813c35731bce0b1c8e768aaaf } from "./ieda3643813c35731bce0b1c8e768aaaf.ts";

export async function i01a2a0aa94437a28b56cabac42648e84(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ueda3643813c35731bce0b1c8e768aaaf": // send-draft <thread> --pilot <user> [--device <id>] [--via <app>]
			return ieda3643813c35731bce0b1c8e768aaaf(call.args, call.ctx);
		default:
			throw new Error(`send-draft has no impl for ${call.usage}`);
	}
}
