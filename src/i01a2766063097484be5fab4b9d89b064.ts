import type { ActionCall } from "nosedive-core";
import { i8a0b786642025806874d3847b90047d6 } from "./i8a0b786642025806874d3847b90047d6.ts";

export async function i01a2766063097484be5fab4b9d89b064(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8a0b786642025806874d3847b90047d6": // approval-wait <approval> [--timeout <seconds>]
			return i8a0b786642025806874d3847b90047d6(call.args, call.ctx);
		default:
			throw new Error(`approval-wait has no impl for ${call.usage}`);
	}
}
