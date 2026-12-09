import type { ActionCall } from "nosedive-core";
import { iac0e1ec4317c5c2db4754f9ccdb9086e } from "./iac0e1ec4317c5c2db4754f9ccdb9086e.ts";

export async function i01a25bf111627be2be0cb706317963c5(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uac0e1ec4317c5c2db4754f9ccdb9086e": // find-work-categories [--effort <name>]
			return iac0e1ec4317c5c2db4754f9ccdb9086e(call.args, call.ctx);
		default:
			throw new Error(`find-work-categories has no impl for ${call.usage}`);
	}
}
