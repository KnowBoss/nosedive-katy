import type { ActionCall } from "nosedive-core";
import { i8ea955ccf8355a1f9c771e8e31a992e3 } from "./i8ea955ccf8355a1f9c771e8e31a992e3.ts";

export async function i01a27aba621474a6b3497d1d49ffce1c(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8ea955ccf8355a1f9c771e8e31a992e3": // approval-recommend <session> <approval> <recommendation> <reason> [--rule <rule>]
			return i8ea955ccf8355a1f9c771e8e31a992e3(call.args, call.ctx);
		default:
			throw new Error(`approval-recommend has no impl for ${call.usage}`);
	}
}
