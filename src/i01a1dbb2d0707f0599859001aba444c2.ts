import type { ActionCall } from "nosedive-core";
import { i38a68c1859795c86aef80b8539420c3c } from "./i38a68c1859795c86aef80b8539420c3c.ts";

export async function i01a1dbb2d0707f0599859001aba444c2(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u38a68c1859795c86aef80b8539420c3c": // katy
			return i38a68c1859795c86aef80b8539420c3c(call.args, call.ctx);
		default:
			throw new Error(`katy has no impl for ${call.usage}`);
	}
}
