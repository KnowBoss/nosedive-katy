import type { ActionCall } from "nosedive-core";
import { icc2b37226c525693987f9b7ea97107e9 } from "./icc2b37226c525693987f9b7ea97107e9.ts";

export async function i01a25cb67ccc76558258990cd5dc2dbd(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ucc2b37226c525693987f9b7ea97107e9": // rules <session> [--confirm <id>...]
			return icc2b37226c525693987f9b7ea97107e9(call.args, call.ctx);
		default:
			throw new Error(`rules has no impl for ${call.usage}`);
	}
}
