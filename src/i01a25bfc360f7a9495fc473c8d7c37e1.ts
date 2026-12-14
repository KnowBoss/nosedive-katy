import type { ActionCall } from "nosedive-core";
import { i34bff4c3eeaf5e23b64c0f74bd9240e1 } from "./i34bff4c3eeaf5e23b64c0f74bd9240e1.ts";
import { ib694afc3d4a15914a7b782b83afa61c3 } from "./ib694afc3d4a15914a7b782b83afa61c3.ts";
import { i812a35269750589fa4dfa30dc9f29cd5 } from "./i812a35269750589fa4dfa30dc9f29cd5.ts";
import { i4ab936423c1858c7bdbfa830944a28ac } from "./i4ab936423c1858c7bdbfa830944a28ac.ts";
import { id5c570f478405898bfb9c9732d3a64b5 } from "./id5c570f478405898bfb9c9732d3a64b5.ts";
import { i6e0fe4fcadc855fc95bcd287bbcee1da } from "./i6e0fe4fcadc855fc95bcd287bbcee1da.ts";
import { i42e2b2e6703b536ebccff550bb0aadb1 } from "./i42e2b2e6703b536ebccff550bb0aadb1.ts";

export async function i01a25bfc360f7a9495fc473c8d7c37e1(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u34bff4c3eeaf5e23b64c0f74bd9240e1": // effort <name>
			return i34bff4c3eeaf5e23b64c0f74bd9240e1(call.args, call.ctx);
		case "ub694afc3d4a15914a7b782b83afa61c3": // effort --new <name> [--branch <branch>] [--pilot <pilot>] [--from <effort>]
			return ib694afc3d4a15914a7b782b83afa61c3(call.args, call.ctx);
		case "u812a35269750589fa4dfa30dc9f29cd5": // effort --assign <dash> [--dry-run] [--as-lead]
			return i812a35269750589fa4dfa30dc9f29cd5(call.args, call.ctx);
		case "u4ab936423c1858c7bdbfa830944a28ac": // effort <name> --lead <pilot> [--dry-run] [--as-lead]
			return i4ab936423c1858c7bdbfa830944a28ac(call.args, call.ctx);
		case "ud5c570f478405898bfb9c9732d3a64b5": // effort --retire <name> [--dry-run] [--as-lead]
			return id5c570f478405898bfb9c9732d3a64b5(call.args, call.ctx);
		case "u6e0fe4fcadc855fc95bcd287bbcee1da": // effort --retire <name> --into <effort> [--dry-run] [--as-lead]
			return i6e0fe4fcadc855fc95bcd287bbcee1da(call.args, call.ctx);
		case "u42e2b2e6703b536ebccff550bb0aadb1": // effort --check <dive>
			return i42e2b2e6703b536ebccff550bb0aadb1(call.args, call.ctx);
		default:
			throw new Error(`effort has no impl for ${call.usage}`);
	}
}
