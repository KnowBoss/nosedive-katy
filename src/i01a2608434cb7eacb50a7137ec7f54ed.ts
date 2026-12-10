import type { ActionCall } from "nosedive-core";
import { ib0d7050bf51a5fce8b30e5d2b5ed5152 } from "./ib0d7050bf51a5fce8b30e5d2b5ed5152.ts";

export async function i01a2608434cb7eacb50a7137ec7f54ed(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub0d7050bf51a5fce8b30e5d2b5ed5152": // help-request <thread> --pilot <user> [--message <id>] [--device <id>] [--via <app>]
			return ib0d7050bf51a5fce8b30e5d2b5ed5152(call.args, call.ctx);
		default:
			throw new Error(`help-request has no impl for ${call.usage}`);
	}
}
