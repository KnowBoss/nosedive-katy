import type { ActionCall } from "nosedive-core";
import { i2184f64a4863544d9c7f84a9a069848a } from "./i2184f64a4863544d9c7f84a9a069848a.ts";

export async function i01a25325cb687feea413ef3248986e44(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u2184f64a4863544d9c7f84a9a069848a": // say <session> <text> [--thread <id>] [--reply-to <id>] [--title <title>] [--effort <name>] [--kind <kind>]
			return i2184f64a4863544d9c7f84a9a069848a(call.args, call.ctx);
		default:
			throw new Error(`say has no impl for ${call.usage}`);
	}
}
