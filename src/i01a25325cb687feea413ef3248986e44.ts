import type { ActionCall } from "nosedive-core";
import { if0848aecb3b359cfa4a3940d4682a273 } from "./if0848aecb3b359cfa4a3940d4682a273.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf0848aecb3b359cfa4a3940d4682a273": // say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]
			return if0848aecb3b359cfa4a3940d4682a273(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
