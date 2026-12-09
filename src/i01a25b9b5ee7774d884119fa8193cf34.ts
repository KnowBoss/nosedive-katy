import type { ActionCall } from "nosedive-core";
import { idcc1ea0ec9fd57938f7cdf71c6eb4fe5 } from "./idcc1ea0ec9fd57938f7cdf71c6eb4fe5.ts";

export async function i01a25b9b5ee7774d884119fa8193cf34(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "udcc1ea0ec9fd57938f7cdf71c6eb4fe5": // mode <session> <mode>
			return idcc1ea0ec9fd57938f7cdf71c6eb4fe5(call.args, call.ctx);
		default:
			throw new Error(`mode has no impl for ${call.usage}`);
	}
}
