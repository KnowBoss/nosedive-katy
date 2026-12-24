import type { ActionCall } from "nosedive-core";
import { i3207a44048225e61b63333e1f75ebb33 } from "./i3207a44048225e61b63333e1f75ebb33.ts";
import { ia212c5b9c11e5ae48f21ce0426e14ccf } from "./ia212c5b9c11e5ae48f21ce0426e14ccf.ts";

export async function i01a25bfc36ba77e7b35aea29685b67af(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u3207a44048225e61b63333e1f75ebb33": // push [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...
			return i3207a44048225e61b63333e1f75ebb33(call.args, call.ctx);
		case "ua212c5b9c11e5ae48f21ce0426e14ccf": // push --close-iteration [--done] [--dry-run] [--request <thread>] [--gist:<bucket> <text>]...
			return ia212c5b9c11e5ae48f21ce0426e14ccf(call.args, call.ctx);
		default:
			throw new Error(`push has no impl for ${call.usage}`);
	}
}
