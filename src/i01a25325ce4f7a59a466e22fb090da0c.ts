import type { ActionCall } from "nosedive-core";
import { i11aaa1fc782353cb8b0aab528de29e41 } from "./i11aaa1fc782353cb8b0aab528de29e41.ts";

export async function i01a25325ce4f7a59a466e22fb090da0c(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u11aaa1fc782353cb8b0aab528de29e41": // word <option>
			return i11aaa1fc782353cb8b0aab528de29e41(call.args, call.ctx);
		default:
			throw new Error(`word has no impl for ${call.usage}`);
	}
}
