import type { ActionCall } from "nosedive-core";
import { i8c55ab0405593696123fd65b687eb310 } from "./i8c55ab0405593696123fd65b687eb310.ts";

export async function i01a26576c5a17576be0bc74d05b5dde7(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8c55ab0405593696123fd65b687eb310": // inbox <session> [--timeout <seconds>] [--max-wait <seconds>] [--fields <names>] [--format json|text] [--no-ack]
			return i8c55ab0405593696123fd65b687eb310(call.args, call.ctx);
		default:
			throw new Error(`inbox has no impl for ${call.usage}`);
	}
}
