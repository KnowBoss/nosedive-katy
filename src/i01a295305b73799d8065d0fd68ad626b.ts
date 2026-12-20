import type { ActionCall } from "nosedive-core";
import { ie335482d528c54d8baad4a83659e1bb2 } from "./ie335482d528c54d8baad4a83659e1bb2.ts";
import { ie9e9a44990765346954fd83bd6170ca6 } from "./ie9e9a44990765346954fd83bd6170ca6.ts";
import { i89227f5d9a2a5a708e4f717b76e1ccc8 } from "./i89227f5d9a2a5a708e4f717b76e1ccc8.ts";

export async function i01a295305b73799d8065d0fd68ad626b(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ue335482d528c54d8baad4a83659e1bb2": // work-branch <feat> --repo <repo> [--template <template>] [--reason <reason>] [--issue <issue>] [--workitem <workitem>] [--dry-run]
			return ie335482d528c54d8baad4a83659e1bb2(call.args, call.ctx);
		case "ue9e9a44990765346954fd83bd6170ca6": // work-branch <feat> --repo <repo> --branch <branch>
			return ie9e9a44990765346954fd83bd6170ca6(call.args, call.ctx);
		case "u89227f5d9a2a5a708e4f717b76e1ccc8": // work-branch <feat> --repo <repo> --land <dir>
			return i89227f5d9a2a5a708e4f717b76e1ccc8(call.args, call.ctx);
		default:
			throw new Error(`work-branch has no impl for ${call.usage}`);
	}
}
