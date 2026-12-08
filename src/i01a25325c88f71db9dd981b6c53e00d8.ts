import type { ActionCall } from "nosedive-core";
import { i144235360f7a5c50b46be01ccea3c32f } from "./i144235360f7a5c50b46be01ccea3c32f.ts";

export async function i01a25325c88f71db9dd981b6c53e00d8(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u144235360f7a5c50b46be01ccea3c32f": // disconnect <session>
			return i144235360f7a5c50b46be01ccea3c32f(call.args, call.ctx);
		default:
			throw new Error(`disconnect has no impl for ${call.usage}`);
	}
}
