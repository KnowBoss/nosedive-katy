import type { ActionCall } from "nosedive-core";
import { ib90937976fa9556e815b0ca7df6b5f34 } from "./ib90937976fa9556e815b0ca7df6b5f34.ts";

export async function i01a25ba1ea6d7c6e9d8d6a091a8605b6(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub90937976fa9556e815b0ca7df6b5f34": // propose <session> <text> [--thread <id>] [--reply-to <id>]
			return ib90937976fa9556e815b0ca7df6b5f34(call.args, call.ctx);
		default:
			throw new Error(`propose has no impl for ${call.usage}`);
	}
}
