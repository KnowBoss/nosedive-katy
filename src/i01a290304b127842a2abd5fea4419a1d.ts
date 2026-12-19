import type { ActionCall } from "nosedive-core";
import { i92b5288526875e8daaa4db4fff7a10f5 } from "./i92b5288526875e8daaa4db4fff7a10f5.ts";
import { ib17ecb06a632532088abecf170f694ec } from "./ib17ecb06a632532088abecf170f694ec.ts";

export async function i01a290304b127842a2abd5fea4419a1d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u92b5288526875e8daaa4db4fff7a10f5": // delegate <feat> [--harness <harness>] [--model <id>] [--tree <path>] [--thread <id>] [--seat <name>]
			return i92b5288526875e8daaa4db4fff7a10f5(call.args, call.ctx);
		case "ub17ecb06a632532088abecf170f694ec": // delegate --status [<run>]
			return ib17ecb06a632532088abecf170f694ec(call.args, call.ctx);
		default:
			throw new Error(`delegate has no impl for ${call.usage}`);
	}
}
