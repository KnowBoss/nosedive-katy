import type { ActionCall } from "nosedive-core";
import { i4b7a8e53bdc85d7baba7908574e4e350 } from "./i4b7a8e53bdc85d7baba7908574e4e350.ts";
import { ibb882d28ed6958668ff43c80b271fd59 } from "./ibb882d28ed6958668ff43c80b271fd59.ts";

export async function i01a28208dfa27a3191223a2fa7fc26a1(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u4b7a8e53bdc85d7baba7908574e4e350": // unpark <session> <thread>
			return i4b7a8e53bdc85d7baba7908574e4e350(call.args, call.ctx);
		case "ubb882d28ed6958668ff43c80b271fd59": // unpark <thread> --pilot <user> [--device <id>] [--via <app>]
			return ibb882d28ed6958668ff43c80b271fd59(call.args, call.ctx);
		default:
			throw new Error(`unpark has no impl for ${call.usage}`);
	}
}
