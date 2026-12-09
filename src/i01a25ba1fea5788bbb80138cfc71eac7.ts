import type { ActionCall } from "nosedive-core";
import { i3e6c9ad748eb558db484e0bf7f3423ed } from "./i3e6c9ad748eb558db484e0bf7f3423ed.ts";

export async function i01a25ba1fea5788bbb80138cfc71eac7(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u3e6c9ad748eb558db484e0bf7f3423ed": // proposal-decline <thread> --pilot <user> [--device <id>] [--via <app>]
			return i3e6c9ad748eb558db484e0bf7f3423ed(call.args, call.ctx);
		default:
			throw new Error(`proposal-decline has no impl for ${call.usage}`);
	}
}
