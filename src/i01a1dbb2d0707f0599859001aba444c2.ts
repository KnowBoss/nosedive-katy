import type { ActionCall } from "nosedive-core";
import { id6650520aeb8502795ba88127efcdab1 } from "./id6650520aeb8502795ba88127efcdab1.ts";
import { i38a68c1859795c86aef80b8539420c3c } from "./i38a68c1859795c86aef80b8539420c3c.ts";

export async function i01a1dbb2d0707f0599859001aba444c2(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ud6650520aeb8502795ba88127efcdab1": // katy repos
			return id6650520aeb8502795ba88127efcdab1(call.args, call.ctx);
		case "u38a68c1859795c86aef80b8539420c3c": // katy
			return i38a68c1859795c86aef80b8539420c3c(call.args, call.ctx);
		default:
			throw new Error(`katy has no impl for ${call.usage}`);
	}
}
