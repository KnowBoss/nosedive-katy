import type { ActionCall } from "nosedive-core";
import { if4bc93aafa075cdfbd9ff3ae492c2499 } from "./if4bc93aafa075cdfbd9ff3ae492c2499.ts";

export async function i01a25325c5bc72b7aab4c8749f1a2866(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf4bc93aafa075cdfbd9ff3ae492c2499": // onboard [--session <id>] [--harness <name>]
			return if4bc93aafa075cdfbd9ff3ae492c2499(call.args, call.ctx);
		default:
			throw new Error(`onboard has no impl for ${call.usage}`);
	}
}
