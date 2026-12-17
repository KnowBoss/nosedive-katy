import type { ActionCall } from "nosedive-core";
import { ia32854a7c418509497aaf742a2e945d9 } from "./ia32854a7c418509497aaf742a2e945d9.ts";
import { ica083847e45052c3b02c9d3b6dc891fd } from "./ica083847e45052c3b02c9d3b6dc891fd.ts";
import { i44943ffbec705961b7c0713a475f8264 } from "./i44943ffbec705961b7c0713a475f8264.ts";

export async function i01a25ba1e79673aab88138f06f38204f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua32854a7c418509497aaf742a2e945d9": // close <session> <thread> [--since <id>] [--finding <text>] [--follow-up:<n> <json>]...
			return ia32854a7c418509497aaf742a2e945d9(call.args, call.ctx);
		case "uca083847e45052c3b02c9d3b6dc891fd": // close <thread> --pilot <user> [--device <id>] [--via <app>]
			return ica083847e45052c3b02c9d3b6dc891fd(call.args, call.ctx);
		case "u44943ffbec705961b7c0713a475f8264": // close <session> <thread> --text-file <path> [--since <id>] [--follow-up:<n> <json>]...
			return i44943ffbec705961b7c0713a475f8264(call.args, call.ctx);
		default:
			throw new Error(`close has no impl for ${call.usage}`);
	}
}
