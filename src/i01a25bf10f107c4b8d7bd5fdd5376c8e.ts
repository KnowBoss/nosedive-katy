import type { ActionCall } from "nosedive-core";
import { i43726ee25e35542b973579f2df716ba2 } from "./i43726ee25e35542b973579f2df716ba2.ts";
import { i733410b3387f5120b45c7ae2eb5f10d5 } from "./i733410b3387f5120b45c7ae2eb5f10d5.ts";
import { if4641c6fc5e3503d8d00b5b5d76a7917 } from "./if4641c6fc5e3503d8d00b5b5d76a7917.ts";

export async function i01a25bf10f107c4b8d7bd5fdd5376c8e(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u43726ee25e35542b973579f2df716ba2": // agent <name> --worktree <path> [--feat <id>] [--dive <id>] [--pr <url>]
			return i43726ee25e35542b973579f2df716ba2(call.args, call.ctx);
		case "u733410b3387f5120b45c7ae2eb5f10d5": // agent <name> --own <repo> [--target <branch>] [--private] [--feat <id>] [--dive <id>] [--pr <url>]
			return i733410b3387f5120b45c7ae2eb5f10d5(call.args, call.ctx);
		case "uf4641c6fc5e3503d8d00b5b5d76a7917": // agent <name> --done
			return if4641c6fc5e3503d8d00b5b5d76a7917(call.args, call.ctx);
		default:
			throw new Error(`agent has no impl for ${call.usage}`);
	}
}
