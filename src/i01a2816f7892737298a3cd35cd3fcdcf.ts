import type { ActionCall } from "nosedive-core";
import { iee32e77e1b925d0aaf10d262c2441c72 } from "./iee32e77e1b925d0aaf10d262c2441c72.ts";
import { i1f2ac156ec9259b0bb68e5bebe9f56b2 } from "./i1f2ac156ec9259b0bb68e5bebe9f56b2.ts";

export async function i01a2816f7892737298a3cd35cd3fcdcf(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uee32e77e1b925d0aaf10d262c2441c72": // worktrees --audit [--json]
			return iee32e77e1b925d0aaf10d262c2441c72(call.args, call.ctx);
		case "u1f2ac156ec9259b0bb68e5bebe9f56b2": // worktrees <dirs>... --audit [--json]
			return i1f2ac156ec9259b0bb68e5bebe9f56b2(call.args, call.ctx);
		default:
			throw new Error(`worktrees has no impl for ${call.usage}`);
	}
}
