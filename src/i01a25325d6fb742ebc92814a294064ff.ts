import type { ActionCall } from "nosedive-core";
import { i3e05139d31e05d419bc5dae2ce81a59e } from "./i3e05139d31e05d419bc5dae2ce81a59e.ts";

export async function i01a25325d6fb742ebc92814a294064ff(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u3e05139d31e05d419bc5dae2ce81a59e": // rpc
			return i3e05139d31e05d419bc5dae2ce81a59e(call.args, call.ctx);
		default:
			throw new Error(`rpc has no impl for ${call.usage}`);
	}
}
