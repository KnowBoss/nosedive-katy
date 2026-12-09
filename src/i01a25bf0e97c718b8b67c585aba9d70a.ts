import type { ActionCall } from "nosedive-core";
import { i22334122e9fa57a5a0c2900c9b26fd93 } from "./i22334122e9fa57a5a0c2900c9b26fd93.ts";

export async function i01a25bf0e97c718b8b67c585aba9d70a(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u22334122e9fa57a5a0c2900c9b26fd93": // agents
			return i22334122e9fa57a5a0c2900c9b26fd93(call.args, call.ctx);
		default:
			throw new Error(`agents has no impl for ${call.usage}`);
	}
}
