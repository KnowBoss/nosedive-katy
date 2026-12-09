import type { ActionCall } from "nosedive-core";
import { ieba31340cc8d584d89886e8e9afe774f } from "./ieba31340cc8d584d89886e8e9afe774f.ts";

export async function i01a25ba1fbd07d33ae9eb01033f66f7b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ueba31340cc8d584d89886e8e9afe774f": // proposal-approve <thread> --pilot <user> [--device <id>] [--via <app>]
			return ieba31340cc8d584d89886e8e9afe774f(call.args, call.ctx);
		default:
			throw new Error(`proposal-approve has no impl for ${call.usage}`);
	}
}
