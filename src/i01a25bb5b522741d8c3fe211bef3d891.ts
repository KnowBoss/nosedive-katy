import type { ActionCall } from "nosedive-core";
import { ia5e62572e87c581598e67f343c7566fd } from "./ia5e62572e87c581598e67f343c7566fd.ts";

export async function i01a25bb5b522741d8c3fe211bef3d891(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua5e62572e87c581598e67f343c7566fd": // save-state [--reason <reason>]
			return ia5e62572e87c581598e67f343c7566fd(call.args, call.ctx);
		default:
			throw new Error(`save-state has no impl for ${call.usage}`);
	}
}
