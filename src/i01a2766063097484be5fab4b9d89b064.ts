import type { ActionCall } from "nosedive-core";
import { i9ab16b2f8d04578ebf815e3135458dc8 } from "./i9ab16b2f8d04578ebf815e3135458dc8.ts";

export async function i01a2766063097484be5fab4b9d89b064(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u9ab16b2f8d04578ebf815e3135458dc8": // approval-wait <approval> --digest <digest> --expires-at <time> [--key-id <key>] [--timeout <seconds>]
			return i9ab16b2f8d04578ebf815e3135458dc8(call.args, call.ctx);
		default:
			throw new Error(`approval-wait has no impl for ${call.usage}`);
	}
}
