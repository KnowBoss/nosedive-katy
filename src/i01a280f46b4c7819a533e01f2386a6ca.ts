import type { ActionCall } from "nosedive-core";
import { i767b4ea09a08521f99382949851ba38b } from "./i767b4ea09a08521f99382949851ba38b.ts";

export async function i01a280f46b4c7819a533e01f2386a6ca(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u767b4ea09a08521f99382949851ba38b": // dismiss <question> --pilot <user> [--by <id>] [--device <id>] [--via <app>]
			return i767b4ea09a08521f99382949851ba38b(call.args, call.ctx);
		default:
			throw new Error(`dismiss has no impl for ${call.usage}`);
	}
}
