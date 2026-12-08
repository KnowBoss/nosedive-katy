import type { ActionCall } from "nosedive-core";
import { i46ef5f981c2b5f1e82f2c88ba4739227 } from "./i46ef5f981c2b5f1e82f2c88ba4739227.ts";

export async function i01a25325d14e73898d4dddd5c75d008e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u46ef5f981c2b5f1e82f2c88ba4739227": // thread [--limit <n>]
			return i46ef5f981c2b5f1e82f2c88ba4739227(call.args, call.ctx);
		default:
			throw new Error(`thread has no impl for ${call.usage}`);
	}
}
