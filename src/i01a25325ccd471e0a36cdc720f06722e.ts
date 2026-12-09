import type { ActionCall } from "nosedive-core";
import { i10834816ac9250ea9cd5d2418e57c0d8 } from "./i10834816ac9250ea9cd5d2418e57c0d8.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u10834816ac9250ea9cd5d2418e57c0d8": // ask <session> <question> <options>... [--thread <id>] [--hint:<n> <hint>]... [--recommended <label>] [--effort <name>]
			return i10834816ac9250ea9cd5d2418e57c0d8(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
