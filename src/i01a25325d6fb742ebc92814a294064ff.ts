import type { ActionCall } from "nosedive-core";
import { i7f0e715dfdf0532fb71d205e3c1d5c13 } from "./i7f0e715dfdf0532fb71d205e3c1d5c13.ts";

export async function i01a25325d6fb742ebc92814a294064ff(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u7f0e715dfdf0532fb71d205e3c1d5c13": // rpc [--app <name>] [--protocol <version>]
			return i7f0e715dfdf0532fb71d205e3c1d5c13(call.args, call.ctx);
		default:
			throw new Error(`rpc has no impl for ${call.usage}`);
	}
}
