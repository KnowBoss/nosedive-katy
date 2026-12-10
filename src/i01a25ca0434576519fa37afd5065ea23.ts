import type { ActionCall } from "nosedive-core";
import { i0b79335e23ef553d88ea7e6eb25a2afe } from "./i0b79335e23ef553d88ea7e6eb25a2afe.ts";
import { id7918a8ad59e58e0b7c4b427eb43ff9e } from "./id7918a8ad59e58e0b7c4b427eb43ff9e.ts";
import { iea52d00fff965293b6930a2da929df16 } from "./iea52d00fff965293b6930a2da929df16.ts";
import { i970fd47f524253aa8e741c9de140d703 } from "./i970fd47f524253aa8e741c9de140d703.ts";
import { i943f0f86ebcf534b8f57b741c217ee10 } from "./i943f0f86ebcf534b8f57b741c217ee10.ts";
import { i6bbfe1f49ad855dcb0ac94d1ea9e30f9 } from "./i6bbfe1f49ad855dcb0ac94d1ea9e30f9.ts";

export async function i01a25ca0434576519fa37afd5065ea23(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u0b79335e23ef553d88ea7e6eb25a2afe": // build start <thing>... [--feat <id>] [--session <id>]
			return i0b79335e23ef553d88ea7e6eb25a2afe(call.args, call.ctx);
		case "ud7918a8ad59e58e0b7c4b427eb43ff9e": // build list [--all]
			return id7918a8ad59e58e0b7c4b427eb43ff9e(call.args, call.ctx);
		case "uea52d00fff965293b6930a2da929df16": // build show <id>
			return iea52d00fff965293b6930a2da929df16(call.args, call.ctx);
		case "u970fd47f524253aa8e741c9de140d703": // build note <id> <what> <text>... [--by <who>] [--ref <ref>] [--state <state>] [--proof <url>] [--check <result>] [--owner <cape>] [--fix <url>] [--why <reason>]
			return i970fd47f524253aa8e741c9de140d703(call.args, call.ctx);
		case "u943f0f86ebcf534b8f57b741c217ee10": // build ready <id>
			return i943f0f86ebcf534b8f57b741c217ee10(call.args, call.ctx);
		case "u6bbfe1f49ad855dcb0ac94d1ea9e30f9": // build close <id> [--reason <reason>]
			return i6bbfe1f49ad855dcb0ac94d1ea9e30f9(call.args, call.ctx);
		default:
			throw new Error(`build has no impl for ${call.usage}`);
	}
}
