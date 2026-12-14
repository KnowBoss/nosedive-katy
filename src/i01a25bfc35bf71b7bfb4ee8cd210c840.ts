import type { ActionCall } from "nosedive-core";
import { i33e8a1a396885570a8b2efc5432f3847 } from "./i33e8a1a396885570a8b2efc5432f3847.ts";
import { icada35ad8f32513c86536feccb63a758 } from "./icada35ad8f32513c86536feccb63a758.ts";

export async function i01a25bfc35bf71b7bfb4ee8cd210c840(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u33e8a1a396885570a8b2efc5432f3847": // efforts
			return i33e8a1a396885570a8b2efc5432f3847(call.args, call.ctx);
		case "ucada35ad8f32513c86536feccb63a758": // efforts --match <words>
			return icada35ad8f32513c86536feccb63a758(call.args, call.ctx);
		default:
			throw new Error(`efforts has no impl for ${call.usage}`);
	}
}
