import type { ActionCall } from "nosedive-core";
import { ia8c7c2cecc1b5640af4db1aa50ed7640 } from "./ia8c7c2cecc1b5640af4db1aa50ed7640.ts";
import { ib6914b0506295f1d87b18059fc93716f } from "./ib6914b0506295f1d87b18059fc93716f.ts";

export async function i01a25bfc36ba77e7b35aea29685b67af(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub6914b0506295f1d87b18059fc93716f": // push [--dry-run]
			return ib6914b0506295f1d87b18059fc93716f(call.args, call.ctx);
		case "ua8c7c2cecc1b5640af4db1aa50ed7640": // push --close-iteration [--done] [--dry-run]
			return ia8c7c2cecc1b5640af4db1aa50ed7640(call.args, call.ctx);
		default:
			throw new Error(`push has no impl for ${call.usage}`);
	}
}
