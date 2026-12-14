import type { ActionCall } from "nosedive-core";
import { i493eea906fba58039e3e9478cc806705 } from "./i493eea906fba58039e3e9478cc806705.ts";
import { ibcbe40ac12ec5a82bae67aecafe6738f } from "./ibcbe40ac12ec5a82bae67aecafe6738f.ts";

export async function i01a2761dfcdd787292208eeda9ced3ad(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u493eea906fba58039e3e9478cc806705": // iterate [--dry-run]
			return i493eea906fba58039e3e9478cc806705(call.args, call.ctx);
		case "ubcbe40ac12ec5a82bae67aecafe6738f": // iterate --start [--team-ready] [--dry-run]
			return ibcbe40ac12ec5a82bae67aecafe6738f(call.args, call.ctx);
		default:
			throw new Error(`iterate has no impl for ${call.usage}`);
	}
}
