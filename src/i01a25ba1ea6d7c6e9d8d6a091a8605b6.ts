import type { ActionCall } from "nosedive-core";
import { ib12cde518c725073b6b4aa654fc0c87e } from "./ib12cde518c725073b6b4aa654fc0c87e.ts";

export async function i01a25ba1ea6d7c6e9d8d6a091a8605b6(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub12cde518c725073b6b4aa654fc0c87e": // propose <session> <text> --thread <id>
			return ib12cde518c725073b6b4aa654fc0c87e(call.args, call.ctx);
		default:
			throw new Error(`propose has no impl for ${call.usage}`);
	}
}
