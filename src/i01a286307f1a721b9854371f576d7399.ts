import type { ActionCall } from "nosedive-core";
import { ic029a0ea0bca5ad1a317a54b58f8b8c1 } from "./ic029a0ea0bca5ad1a317a54b58f8b8c1.ts";

export async function i01a286307f1a721b9854371f576d7399(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uc029a0ea0bca5ad1a317a54b58f8b8c1": // close-iteration-request --next <next> --pilot <user> [--effort <name>] [--branch <branch>] [--device <id>] [--via <app>]
			return ic029a0ea0bca5ad1a317a54b58f8b8c1(call.args, call.ctx);
		default:
			throw new Error(`close-iteration-request has no impl for ${call.usage}`);
	}
}
