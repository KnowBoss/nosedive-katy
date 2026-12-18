import type { ActionCall } from "nosedive-core";
import { i386b1d2a4f9959c38013f9e553fe70c2 } from "./i386b1d2a4f9959c38013f9e553fe70c2.ts";
import { ic9987584ab265d94a77cf018b8f68867 } from "./ic9987584ab265d94a77cf018b8f68867.ts";

export async function i01a28b231ebd727ea17976655b1b0694(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u386b1d2a4f9959c38013f9e553fe70c2": // approve-wait
			return i386b1d2a4f9959c38013f9e553fe70c2(call.args, call.ctx);
		case "uc9987584ab265d94a77cf018b8f68867": // approve-wait <seconds>
			return ic9987584ab265d94a77cf018b8f68867(call.args, call.ctx);
		default:
			throw new Error(`approve-wait has no impl for ${call.usage}`);
	}
}
