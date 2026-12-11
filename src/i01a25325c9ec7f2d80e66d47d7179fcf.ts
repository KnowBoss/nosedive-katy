import type { ActionCall } from "nosedive-core";
import { ib12f89fef49856388936141bafdcf299 } from "./ib12f89fef49856388936141bafdcf299.ts";

export async function i01a25325c9ec7f2d80e66d47d7179fcf(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub12f89fef49856388936141bafdcf299": // wait <session> [--timeout <seconds>] [--no-ack]
			return ib12f89fef49856388936141bafdcf299(call.args, call.ctx);
		default:
			throw new Error(`wait has no impl for ${call.usage}`);
	}
}
