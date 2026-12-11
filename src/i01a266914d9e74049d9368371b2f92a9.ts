import type { ActionCall } from "nosedive-core";
import { i3d6244240de85385824a79646aaedf15 } from "./i3d6244240de85385824a79646aaedf15.ts";

export async function i01a266914d9e74049d9368371b2f92a9(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u3d6244240de85385824a79646aaedf15": // brain <key>
			return i3d6244240de85385824a79646aaedf15(call.args, call.ctx);
		default:
			throw new Error(`brain has no impl for ${call.usage}`);
	}
}
