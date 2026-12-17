import type { ActionCall } from "nosedive-core";
import { ia8cfc4a00f475c30beead63f35cb1bf4 } from "./ia8cfc4a00f475c30beead63f35cb1bf4.ts";
import { ia5bf6cc46b2853619762a4749b0a3fbd } from "./ia5bf6cc46b2853619762a4749b0a3fbd.ts";
import { ifc2a361925b25e089e54cf65e4d8b6d4 } from "./ifc2a361925b25e089e54cf65e4d8b6d4.ts";

export async function i01a281b2ef827fb7b6c494db10d62f33(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua8cfc4a00f475c30beead63f35cb1bf4": // log
			return ia8cfc4a00f475c30beead63f35cb1bf4(call.args, call.ctx);
		case "ua5bf6cc46b2853619762a4749b0a3fbd": // log --rotate [--days <n>]
			return ia5bf6cc46b2853619762a4749b0a3fbd(call.args, call.ctx);
		case "ufc2a361925b25e089e54cf65e4d8b6d4": // log --thread <thread>
			return ifc2a361925b25e089e54cf65e4d8b6d4(call.args, call.ctx);
		default:
			throw new Error(`log has no impl for ${call.usage}`);
	}
}
