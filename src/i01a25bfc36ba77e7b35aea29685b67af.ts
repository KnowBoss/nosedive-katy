import type { ActionCall } from "nosedive-core";
import { i0a0970a44ce253ad96481d90382bab5a } from "./i0a0970a44ce253ad96481d90382bab5a.ts";

export async function i01a25bfc36ba77e7b35aea29685b67af(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u0a0970a44ce253ad96481d90382bab5a": // push [--dry-run] [--as-lead]
			return i0a0970a44ce253ad96481d90382bab5a(call.args, call.ctx);
		default:
			throw new Error(`push has no impl for ${call.usage}`);
	}
}
