import type { ActionCall } from "nosedive-core";
import { i9e537979c8725392abf9fa624737d78c } from "./i9e537979c8725392abf9fa624737d78c.ts";

export async function i01a25325ccd471e0a36cdc720f06722e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u9e537979c8725392abf9fa624737d78c": // ask <session> <question> <options>... [--thread <id>] [--hint <hint>]... [--recommended <label>]
			return i9e537979c8725392abf9fa624737d78c(call.args, call.ctx);
		default:
			throw new Error(`ask has no impl for ${call.usage}`);
	}
}
