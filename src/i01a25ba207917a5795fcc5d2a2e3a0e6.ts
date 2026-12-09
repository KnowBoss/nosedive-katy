import type { ActionCall } from "nosedive-core";
import { ic6fc094a8e065e48a7e268c799df0465 } from "./ic6fc094a8e065e48a7e268c799df0465.ts";

export async function i01a25ba207917a5795fcc5d2a2e3a0e6(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uc6fc094a8e065e48a7e268c799df0465": // hire --pilot <user> [--name <name>] [--device <id>] [--via <app>]
			return ic6fc094a8e065e48a7e268c799df0465(call.args, call.ctx);
		default:
			throw new Error(`hire has no impl for ${call.usage}`);
	}
}
