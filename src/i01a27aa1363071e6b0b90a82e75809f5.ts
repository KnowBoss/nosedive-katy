import type { ActionCall } from "nosedive-core";
import { ied04dfc2088c5c68837828fdef566c0c } from "./ied04dfc2088c5c68837828fdef566c0c.ts";

export async function i01a27aa1363071e6b0b90a82e75809f5(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ued04dfc2088c5c68837828fdef566c0c": // agent-push [--worktree <path>] [--allow-dirty]
			return ied04dfc2088c5c68837828fdef566c0c(call.args, call.ctx);
		default:
			throw new Error(`agent-push has no impl for ${call.usage}`);
	}
}
