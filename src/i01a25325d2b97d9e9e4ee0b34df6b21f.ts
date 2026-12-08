import type { ActionCall } from "nosedive-core";
import { i2e6cf27d4ecb5510890d2cca693a2eab } from "./i2e6cf27d4ecb5510890d2cca693a2eab.ts";

export async function i01a25325d2b97d9e9e4ee0b34df6b21f(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u2e6cf27d4ecb5510890d2cca693a2eab": // tell <text> --pilot <user> [--device <id>] [--via <app>] [--thread <id>]
			return i2e6cf27d4ecb5510890d2cca693a2eab(call.args, call.ctx);
		default:
			throw new Error(`tell has no impl for ${call.usage}`);
	}
}
