import type { ActionCall } from "nosedive-core";
import { ib6914b0506295f1d87b18059fc93716f } from "./ib6914b0506295f1d87b18059fc93716f.ts";

export async function i01a25bfc36ba77e7b35aea29685b67af(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub6914b0506295f1d87b18059fc93716f": // push [--dry-run]
			return ib6914b0506295f1d87b18059fc93716f(call.args, call.ctx);
		default:
			throw new Error(`push has no impl for ${call.usage}`);
	}
}
