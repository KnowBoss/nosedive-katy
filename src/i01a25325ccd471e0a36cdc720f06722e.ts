import type { ActionCall } from "nosedive-core";
import { id410c9e43cbc5e2db47c491436971ad8 } from "./id410c9e43cbc5e2db47c491436971ad8.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud410c9e43cbc5e2db47c491436971ad8": // ask <session> <question> <options>... [--thread <id>]
			return id410c9e43cbc5e2db47c491436971ad8(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
