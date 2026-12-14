import type { ActionCall } from "nosedive-core";
import { ia51a1870f9b75079ab831c87df30bafd } from "./ia51a1870f9b75079ab831c87df30bafd.ts";

export async function i01a2766064db78dea9fe14e20e63b690(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua51a1870f9b75079ab831c87df30bafd": // approval-decide <approval> <outcome> [--pilot <user>] [--via <app>]
			return ia51a1870f9b75079ab831c87df30bafd(call.args, call.ctx);
		default:
			throw new Error(`approval-decide has no impl for ${call.usage}`);
	}
}
