import type { ActionCall } from "nosedive-core";
import { ife1b027ec16e56f38185ccffff812750 } from "./ife1b027ec16e56f38185ccffff812750.ts";

export async function i01a26098aa5875e89b2086a05c90d1e1(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ufe1b027ec16e56f38185ccffff812750": // thread-request <thread> <kind> --pilot <user> [--message <id>] [--until <when>] [--device <id>] [--via <app>]
			return ife1b027ec16e56f38185ccffff812750(call.args, call.ctx);
		default:
			throw new Error(`thread-request has no impl for ${call.usage}`);
	}
}
