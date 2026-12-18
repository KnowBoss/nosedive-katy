import type { ActionCall } from "nosedive-core";
import { i83d6a7beffbe5ea29f593248e6702e8f } from "./i83d6a7beffbe5ea29f593248e6702e8f.ts";
import { ibe238743444054eeb3018cb93711a31b } from "./ibe238743444054eeb3018cb93711a31b.ts";

export async function i01a28530bc9675189c54efeb5a0167cc(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u83d6a7beffbe5ea29f593248e6702e8f": // thread-title <session> <thread> <title>
			return i83d6a7beffbe5ea29f593248e6702e8f(call.args, call.ctx);
		case "ube238743444054eeb3018cb93711a31b": // thread-title <thread> <title> --pilot <user> [--device <id>] [--via <app>]
			return ibe238743444054eeb3018cb93711a31b(call.args, call.ctx);
		default:
			throw new Error(`thread-title has no impl for ${call.usage}`);
	}
}
