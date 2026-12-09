import type { ActionCall } from "nosedive-core";
import { icf6b4474de755965adcec68fef308522 } from "./icf6b4474de755965adcec68fef308522.ts";

export async function i01a25ba201957428857507a62d10b39d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ucf6b4474de755965adcec68fef308522": // push-request --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]
			return icf6b4474de755965adcec68fef308522(call.args, call.ctx);
		default:
			throw new Error(`push-request has no impl for ${call.usage}`);
	}
}
