import type { ActionCall } from "nosedive-core";
import { i3715dbba8eeb5f80937964a2eedde2ce } from "./i3715dbba8eeb5f80937964a2eedde2ce.ts";
import { i97ae557167f5581b98566f8945d28d4b } from "./i97ae557167f5581b98566f8945d28d4b.ts";

export async function i01a28a5bf3e17c8ebd54b59891c38bc6(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u3715dbba8eeb5f80937964a2eedde2ce": // approval-review
			return i3715dbba8eeb5f80937964a2eedde2ce(call.args, call.ctx);
		case "u97ae557167f5581b98566f8945d28d4b": // approval-review <setting>
			return i97ae557167f5581b98566f8945d28d4b(call.args, call.ctx);
		default:
			throw new Error(`approval-review has no impl for ${call.usage}`);
	}
}
