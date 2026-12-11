import type { ActionCall } from "nosedive-core";
import { id23890af49fc5bb3af71a979f80a99b0 } from "./id23890af49fc5bb3af71a979f80a99b0.ts";

export async function i01a25325c9ec7f2d80e66d47d7179fcf(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud23890af49fc5bb3af71a979f80a99b0": // wait <session> [--timeout <seconds>] [--no-ack]
			return id23890af49fc5bb3af71a979f80a99b0(call.args, call.ctx);
		default:
			throw new Error(`wait has no impl for ${call.usage}`);
	}
}
