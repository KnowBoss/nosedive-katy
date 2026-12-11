import type { ActionCall } from "nosedive-core";
import { i4dca02ca54ff5d1bb4d7817ccba94048 } from "./i4dca02ca54ff5d1bb4d7817ccba94048.ts";
import { ica083847e45052c3b02c9d3b6dc891fd } from "./ica083847e45052c3b02c9d3b6dc891fd.ts";

export async function i01a25ba1e79673aab88138f06f38204f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u4dca02ca54ff5d1bb4d7817ccba94048": // close <session> <thread> [--since <id>] [--finding <text>]
			return i4dca02ca54ff5d1bb4d7817ccba94048(call.args, call.ctx);
		case "uca083847e45052c3b02c9d3b6dc891fd": // close <thread> --pilot <user> [--device <id>] [--via <app>]
			return ica083847e45052c3b02c9d3b6dc891fd(call.args, call.ctx);
		default:
			throw new Error(`close has no impl for ${call.usage}`);
	}
}
