import type { ActionCall } from "nosedive-core";
import { i4cb918d34a02558ea935849b39ae47fb } from "./i4cb918d34a02558ea935849b39ae47fb.ts";

export async function i01a25427c3347404ab07b5ef76225872(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u4cb918d34a02558ea935849b39ae47fb": // braindump
			return i4cb918d34a02558ea935849b39ae47fb(call.args, call.ctx);
		default:
			throw new Error(`braindump has no impl for ${call.usage}`);
	}
}
