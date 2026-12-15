import type { ActionCall } from "nosedive-core";
import { i4a4acb0af5d15f93a75608a152cbd489 } from "./i4a4acb0af5d15f93a75608a152cbd489.ts";

export async function i01a27aa1492478ddbcde5c9e9374a304(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u4a4acb0af5d15f93a75608a152cbd489": // adopt <agent> --reviewed <sha> [--repo <repo>] [--ff] [--dry-run]
			return i4a4acb0af5d15f93a75608a152cbd489(call.args, call.ctx);
		default:
			throw new Error(`adopt has no impl for ${call.usage}`);
	}
}
