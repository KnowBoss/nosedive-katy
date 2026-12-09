import type { ActionCall } from "nosedive-core";
import { ifea8d774a0315cf193d29ec33a0cea86 } from "./ifea8d774a0315cf193d29ec33a0cea86.ts";

export async function i01a25325d2b97d9e9e4ee0b34df6b21f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ufea8d774a0315cf193d29ec33a0cea86": // tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>] [--image <name>]... [--command <name>] [--instruction <text>]
			return ifea8d774a0315cf193d29ec33a0cea86(call.args, call.ctx);
		default:
			throw new Error(`tell has no impl for ${call.usage}`);
	}
}
