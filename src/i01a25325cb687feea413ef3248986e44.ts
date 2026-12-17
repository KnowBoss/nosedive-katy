import type { ActionCall } from "nosedive-core";
import { if0848aecb3b359cfa4a3940d4682a273 } from "./if0848aecb3b359cfa4a3940d4682a273.ts";
import { i5e894f4e92615c7180768c08cba59f27 } from "./i5e894f4e92615c7180768c08cba59f27.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uf0848aecb3b359cfa4a3940d4682a273": // say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]
			return if0848aecb3b359cfa4a3940d4682a273(call.args, call.ctx);
		case "u5e894f4e92615c7180768c08cba59f27": // say <session> --text-file <path> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>] [--plan] [--feat <id>]
			return i5e894f4e92615c7180768c08cba59f27(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
