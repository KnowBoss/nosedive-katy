import type { ActionCall } from "nosedive-core";
import { i8506f2276d5b5402826558811355be54 } from "./i8506f2276d5b5402826558811355be54.ts";
import { i3232ef64a549574b938472fa9ed811fc } from "./i3232ef64a549574b938472fa9ed811fc.ts";
import { i97001357faef5d36813461d632b46ad5 } from "./i97001357faef5d36813461d632b46ad5.ts";
import { id1f4a2ba4997536f819b713f9e076384 } from "./id1f4a2ba4997536f819b713f9e076384.ts";
import { i7b82416f27b35e408a6cfde0ca4fe52f } from "./i7b82416f27b35e408a6cfde0ca4fe52f.ts";
import { idc222c131607523abb63be08b14fd42c } from "./idc222c131607523abb63be08b14fd42c.ts";
import { ic4c7a6ad67c65d608ba6371b0058de07 } from "./ic4c7a6ad67c65d608ba6371b0058de07.ts";

export async function i01a25bfc365e7cc19875e0a9a74b817a(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8506f2276d5b5402826558811355be54": // pr [--refresh]
			return i8506f2276d5b5402826558811355be54(call.args, call.ctx);
		case "u3232ef64a549574b938472fa9ed811fc": // pr --ensure [--dry-run] [--overview <file>] [--as-lead]
			return i3232ef64a549574b938472fa9ed811fc(call.args, call.ctx);
		case "u97001357faef5d36813461d632b46ad5": // pr --list
			return i97001357faef5d36813461d632b46ad5(call.args, call.ctx);
		case "ud1f4a2ba4997536f819b713f9e076384": // pr --attach <number> [--effort <name>] [--as-lead]
			return id1f4a2ba4997536f819b713f9e076384(call.args, call.ctx);
		case "u7b82416f27b35e408a6cfde0ca4fe52f": // pr --upload <file>
			return i7b82416f27b35e408a6cfde0ca4fe52f(call.args, call.ctx);
		case "udc222c131607523abb63be08b14fd42c": // pr --ready-check [--effort <name>]
			return idc222c131607523abb63be08b14fd42c(call.args, call.ctx);
		case "uc4c7a6ad67c65d608ba6371b0058de07": // pr <ref>... --ready-check
			return ic4c7a6ad67c65d608ba6371b0058de07(call.args, call.ctx);
		default:
			throw new Error(`pr has no impl for ${call.usage}`);
	}
}
