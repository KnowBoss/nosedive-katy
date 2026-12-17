import type { ActionCall } from "nosedive-core";
import { i0eccbbfed72550689f73431f26025e77 } from "./i0eccbbfed72550689f73431f26025e77.ts";
import { ib6914b0506295f1d87b18059fc93716f } from "./ib6914b0506295f1d87b18059fc93716f.ts";

export async function i01a25bfc36ba77e7b35aea29685b67af(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub6914b0506295f1d87b18059fc93716f": // push [--dry-run]
			return ib6914b0506295f1d87b18059fc93716f(call.args, call.ctx);
		case "u0eccbbfed72550689f73431f26025e77": // push --close-iteration [--dry-run]
			return i0eccbbfed72550689f73431f26025e77(call.args, call.ctx);
		default:
			throw new Error(`push has no impl for ${call.usage}`);
	}
}
