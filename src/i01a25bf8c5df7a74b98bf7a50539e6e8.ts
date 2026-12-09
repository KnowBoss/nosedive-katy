import type { ActionCall } from "nosedive-core";
import { ie107d0b3b0775c09afa0a4cbc87dbed5 } from "./ie107d0b3b0775c09afa0a4cbc87dbed5.ts";
import { i79dbb1022aff594080af1eb4895e7c5e } from "./i79dbb1022aff594080af1eb4895e7c5e.ts";
import { ib312e601412758b4a4c8de1af34f3df7 } from "./ib312e601412758b4a4c8de1af34f3df7.ts";

export async function i01a25bf8c5df7a74b98bf7a50539e6e8(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ue107d0b3b0775c09afa0a4cbc87dbed5": // state save [--reason <reason>]
			return ie107d0b3b0775c09afa0a4cbc87dbed5(call.args, call.ctx);
		case "u79dbb1022aff594080af1eb4895e7c5e": // state restore [--force]
			return i79dbb1022aff594080af1eb4895e7c5e(call.args, call.ctx);
		case "ub312e601412758b4a4c8de1af34f3df7": // state compact
			return ib312e601412758b4a4c8de1af34f3df7(call.args, call.ctx);
		default:
			throw new Error(`state has no impl for ${call.usage}`);
	}
}
