import type { ActionCall } from "nosedive-core";
import { i6de02e5b933d5352bb7ff8c4b47fe6d1 } from "./i6de02e5b933d5352bb7ff8c4b47fe6d1.ts";

export async function i01a25bfbb84b7df5ace7d2f5bf15766f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u6de02e5b933d5352bb7ff8c4b47fe6d1": // asker --cwd <dir> [--session <id>] [--agent-id <id>] [--agent-type <type>] [--dive <id>]
			return i6de02e5b933d5352bb7ff8c4b47fe6d1(call.args, call.ctx);
		default:
			throw new Error(`asker has no impl for ${call.usage}`);
	}
}
