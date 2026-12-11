import type { ActionCall } from "nosedive-core";
import { ib5b9de701d605a41b714ebfa66797636 } from "./ib5b9de701d605a41b714ebfa66797636.ts";
import { i842a6611452b5c8ea3fea403babfaa03 } from "./i842a6611452b5c8ea3fea403babfaa03.ts";

export async function i01a25ba1f8f47a1da609db3976ea2cb0(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ub5b9de701d605a41b714ebfa66797636": // find-work <agent> <category> --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>]
			return ib5b9de701d605a41b714ebfa66797636(call.args, call.ctx);
		case "u842a6611452b5c8ea3fea403babfaa03": // find-work --idle <category> <agents>... --pilot <user> [--hint <hint>] [--effort <name>] [--hero-pr <url>] [--device <id>] [--via <app>]
			return i842a6611452b5c8ea3fea403babfaa03(call.args, call.ctx);
		default:
			throw new Error(`find-work has no impl for ${call.usage}`);
	}
}
