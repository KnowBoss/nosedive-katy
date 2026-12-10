import type { ActionCall } from "nosedive-core";
import { idd4578286aa75a52bd131013473d29fe } from "./idd4578286aa75a52bd131013473d29fe.ts";

export async function i01a2608cc2a97beaaf61418b14741e18(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "udd4578286aa75a52bd131013473d29fe": // settle <session> <question> <option> --from <message>
			return idd4578286aa75a52bd131013473d29fe(call.args, call.ctx);
		default:
			throw new Error(`settle has no impl for ${call.usage}`);
	}
}
