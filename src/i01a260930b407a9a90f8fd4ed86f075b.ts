import type { ActionCall } from "nosedive-core";
import { i78d0b522f4995e52b477e7e5255c6908 } from "./i78d0b522f4995e52b477e7e5255c6908.ts";

export async function i01a260930b407a9a90f8fd4ed86f075b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u78d0b522f4995e52b477e7e5255c6908": // setup <session> [--confirm]
			return i78d0b522f4995e52b477e7e5255c6908(call.args, call.ctx);
		default:
			throw new Error(`setup has no impl for ${call.usage}`);
	}
}
