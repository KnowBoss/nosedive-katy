import type { ActionCall } from "nosedive-core";
import { iec16642631d0553ab553a5000f09f5ca } from "./iec16642631d0553ab553a5000f09f5ca.ts";

export async function i01a25325c5bc72b7aab4c8749f1a2866(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uec16642631d0553ab553a5000f09f5ca": // onboard [--session <id>] [--harness <name>] [--model <name>]
			return iec16642631d0553ab553a5000f09f5ca(call.args, call.ctx);
		default:
			throw new Error(`onboard has no impl for ${call.usage}`);
	}
}
