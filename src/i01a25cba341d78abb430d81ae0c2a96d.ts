import type { ActionCall } from "nosedive-core";
import { i8dd547689ede5bf3b23efe3cf6b3a47e } from "./i8dd547689ede5bf3b23efe3cf6b3a47e.ts";

export async function i01a25cba341d78abb430d81ae0c2a96d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8dd547689ede5bf3b23efe3cf6b3a47e": // signoff <digest> [--verify]
			return i8dd547689ede5bf3b23efe3cf6b3a47e(call.args, call.ctx);
		default:
			throw new Error(`signoff has no impl for ${call.usage}`);
	}
}
