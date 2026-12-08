import type { ActionCall } from "nosedive-core";
import { i66186f586c565b7d87b287e67bf44d86 } from "./i66186f586c565b7d87b287e67bf44d86.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u66186f586c565b7d87b287e67bf44d86": // say <session> <text> [--thread <id>]
			return i66186f586c565b7d87b287e67bf44d86(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
