import type { ActionCall } from "nosedive-core";
import { iafd31425df0c5d529a4cc835bca5e814 } from "./iafd31425df0c5d529a4cc835bca5e814.ts";

export async function i01a27660613d7c719d482ed9f78ecb12(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uafd31425df0c5d529a4cc835bca5e814": // approval-request <tool> --cwd <dir> [--input <json>] [--session <id>] [--agent-id <id>] [--agent-type <type>]
			return iafd31425df0c5d529a4cc835bca5e814(call.args, call.ctx);
		default:
			throw new Error(`approval-request has no impl for ${call.usage}`);
	}
}
