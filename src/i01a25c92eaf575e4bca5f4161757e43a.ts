import type { ActionCall } from "nosedive-core";
import { iedfdb313c0a35978b30080f8a882c791 } from "./iedfdb313c0a35978b30080f8a882c791.ts";
import { iac252b3b6418572286c79ea6ce6e67a0 } from "./iac252b3b6418572286c79ea6ce6e67a0.ts";

export async function i01a25c92eaf575e4bca5f4161757e43a(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uedfdb313c0a35978b30080f8a882c791": // assess [--repos <names>] [--baseline-until <date>]
			return iedfdb313c0a35978b30080f8a882c791(call.args, call.ctx);
		case "uac252b3b6418572286c79ea6ce6e67a0": // assess --write <file> [--dry-run]
			return iac252b3b6418572286c79ea6ce6e67a0(call.args, call.ctx);
		default:
			throw new Error(`assess has no impl for ${call.usage}`);
	}
}
