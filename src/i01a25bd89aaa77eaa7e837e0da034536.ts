import type { ActionCall } from "nosedive-core";
import { i9f375507aa2e5ece86bbef88b0fbea55 } from "./i9f375507aa2e5ece86bbef88b0fbea55.ts";

export async function i01a25bd89aaa77eaa7e837e0da034536(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u9f375507aa2e5ece86bbef88b0fbea55": // import <source> --events <file> [--heard <ids>] [--drop <paths>]
			return i9f375507aa2e5ece86bbef88b0fbea55(call.args, call.ctx);
		default:
			throw new Error(`import has no impl for ${call.usage}`);
	}
}
