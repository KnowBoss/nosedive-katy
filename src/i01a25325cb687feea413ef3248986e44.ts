import type { ActionCall } from "nosedive-core";
import { ied284e9dd3d95b1082c9b3968e98349b } from "./ied284e9dd3d95b1082c9b3968e98349b.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ued284e9dd3d95b1082c9b3968e98349b": // say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>]
			return ied284e9dd3d95b1082c9b3968e98349b(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
