import type { ActionCall } from "nosedive-core";
import { ic621a41a563b5a13b627a91b10fc88e7 } from "./ic621a41a563b5a13b627a91b10fc88e7.ts";

export async function i01a25ba1ed4d718786d909d16b08e720(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uc621a41a563b5a13b627a91b10fc88e7": // reopen <thread> --pilot <user> [--device <id>] [--via <app>]
			return ic621a41a563b5a13b627a91b10fc88e7(call.args, call.ctx);
		default:
			throw new Error(`reopen has no impl for ${call.usage}`);
	}
}
