import type { ActionCall } from "nosedive-core";
import { i6db3d82ce50c535c976f417f422227a8 } from "./i6db3d82ce50c535c976f417f422227a8.ts";

export async function i01a25ba2046f764f887415db5616b99b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u6db3d82ce50c535c976f417f422227a8": // effort-switch <to> --pilot <user> [--from <name>] [--branch <branch>] [--device <id>] [--via <app>]
			return i6db3d82ce50c535c976f417f422227a8(call.args, call.ctx);
		default:
			throw new Error(`effort-switch has no impl for ${call.usage}`);
	}
}
