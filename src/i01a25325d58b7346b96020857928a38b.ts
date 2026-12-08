import type { ActionCall } from "nosedive-core";
import { i4ceec6f90aee5882a32e6fd78f785d5f } from "./i4ceec6f90aee5882a32e6fd78f785d5f.ts";

export async function i01a25325d58b7346b96020857928a38b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u4ceec6f90aee5882a32e6fd78f785d5f": // withdraw <id>
			return i4ceec6f90aee5882a32e6fd78f785d5f(call.args, call.ctx);
		default:
			throw new Error(`withdraw has no impl for ${call.usage}`);
	}
}
