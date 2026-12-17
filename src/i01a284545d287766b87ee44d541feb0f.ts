import type { ActionCall } from "nosedive-core";
import { i9298ea956d8e59c3bf8e03818555c1b9 } from "./i9298ea956d8e59c3bf8e03818555c1b9.ts";

export async function i01a284545d287766b87ee44d541feb0f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u9298ea956d8e59c3bf8e03818555c1b9": // perf [--commands <names>] [--warm <n>]
			return i9298ea956d8e59c3bf8e03818555c1b9(call.args, call.ctx);
		default:
			throw new Error(`perf has no impl for ${call.usage}`);
	}
}
