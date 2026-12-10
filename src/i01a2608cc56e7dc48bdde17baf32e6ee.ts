import type { ActionCall } from "nosedive-core";
import { ic1bb02190dc75d72804da4738cc18c22 } from "./ic1bb02190dc75d72804da4738cc18c22.ts";

export async function i01a2608cc56e7dc48bdde17baf32e6ee(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uc1bb02190dc75d72804da4738cc18c22": // unsettle <question> --pilot <user> [--device <id>] [--via <app>]
			return ic1bb02190dc75d72804da4738cc18c22(call.args, call.ctx);
		default:
			throw new Error(`unsettle has no impl for ${call.usage}`);
	}
}
