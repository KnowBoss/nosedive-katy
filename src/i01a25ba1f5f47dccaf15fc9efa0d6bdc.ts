import type { ActionCall } from "nosedive-core";
import { i6ec023ea84e858c08f821f29c2827be4 } from "./i6ec023ea84e858c08f821f29c2827be4.ts";

export async function i01a25ba1f5f47dccaf15fc9efa0d6bdc(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u6ec023ea84e858c08f821f29c2827be4": // close-request <thread> --pilot <user> [--device <id>] [--via <app>]
			return i6ec023ea84e858c08f821f29c2827be4(call.args, call.ctx);
		default:
			throw new Error(`close-request has no impl for ${call.usage}`);
	}
}
