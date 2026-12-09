import type { ActionCall } from "nosedive-core";
import { i14d7ae35d046571697591d22792d6779 } from "./i14d7ae35d046571697591d22792d6779.ts";

export async function i01a25ba20a6a7aa991ade768316fa194(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u14d7ae35d046571697591d22792d6779": // fire <name> --pilot <user> [--device <id>] [--via <app>]
			return i14d7ae35d046571697591d22792d6779(call.args, call.ctx);
		default:
			throw new Error(`fire has no impl for ${call.usage}`);
	}
}
