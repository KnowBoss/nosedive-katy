import type { ActionCall } from "nosedive-core";
import { ic362d20718265326b9c19190e92f3c7c } from "./ic362d20718265326b9c19190e92f3c7c.ts";

export async function i01a2609335817b7f89ff82c76957de10(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uc362d20718265326b9c19190e92f3c7c": // doctor [--harness <name>]
			return ic362d20718265326b9c19190e92f3c7c(call.args, call.ctx);
		default:
			throw new Error(`doctor has no impl for ${call.usage}`);
	}
}
