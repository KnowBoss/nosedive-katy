import type { ActionCall } from "nosedive-core";
import { i28a038124c6e5fed9e4430ac1f601ad1 } from "./i28a038124c6e5fed9e4430ac1f601ad1.ts";

export async function i01a25ba1e4c57c5396d6e0db69aaf865(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u28a038124c6e5fed9e4430ac1f601ad1": // ack <session> <ids>...
			return i28a038124c6e5fed9e4430ac1f601ad1(call.args, call.ctx);
		default:
			throw new Error(`ack has no impl for ${call.usage}`);
	}
}
