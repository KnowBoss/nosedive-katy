import type { ActionCall } from "nosedive-core";
import { i9a4fdb3c2650604b04fe5f81ea056208 } from "./i9a4fdb3c2650604b04fe5f81ea056208.ts";
import { ia5380b7273cef9414790e5775746c6b0 } from "./ia5380b7273cef9414790e5775746c6b0.ts";
import { i6dec0f4dd527af3fc58f704b033e64f4 } from "./i6dec0f4dd527af3fc58f704b033e64f4.ts";

export async function i01a295305b73799d8065d0fd68ad626b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u9a4fdb3c2650604b04fe5f81ea056208": // work-branch <feat> --repo <repo> [--template <template>] [--reason <reason>] [--issue <issue>] [--workitem <workitem>] [--dry-run]
			return i9a4fdb3c2650604b04fe5f81ea056208(call.args, call.ctx);
		case "ua5380b7273cef9414790e5775746c6b0": // work-branch <feat> --repo <repo> --branch <branch>
			return ia5380b7273cef9414790e5775746c6b0(call.args, call.ctx);
		case "u6dec0f4dd527af3fc58f704b033e64f4": // work-branch <feat> --repo <repo> --land <dir>
			return i6dec0f4dd527af3fc58f704b033e64f4(call.args, call.ctx);
		default:
			throw new Error(`work-branch has no impl for ${call.usage}`);
	}
}
