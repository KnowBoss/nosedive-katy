import type { ActionCall } from "nosedive-core";
import { i513049662605565982dcc7f5c371f636 } from "./i513049662605565982dcc7f5c371f636.ts";

export async function i01a25325d2b97d9e9e4ee0b34df6b21f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u513049662605565982dcc7f5c371f636": // tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--images <names>] [--command <name>] [--instruction <text>] [--effort <name>] [--draft]
			return i513049662605565982dcc7f5c371f636(call.args, call.ctx);
		default:
			throw new Error(`tell has no impl for ${call.usage}`);
	}
}
