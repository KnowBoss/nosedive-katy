import type { ActionCall } from "nosedive-core";
import { i8506f2276d5b5402826558811355be54 } from "./i8506f2276d5b5402826558811355be54.ts";
import { id0ea61a5763650daa5b9332ae8c9bdc7 } from "./id0ea61a5763650daa5b9332ae8c9bdc7.ts";
import { i97001357faef5d36813461d632b46ad5 } from "./i97001357faef5d36813461d632b46ad5.ts";
import { i4eae3605ac4d54b6a64fb49e5cee8d5a } from "./i4eae3605ac4d54b6a64fb49e5cee8d5a.ts";
import { i7b82416f27b35e408a6cfde0ca4fe52f } from "./i7b82416f27b35e408a6cfde0ca4fe52f.ts";
import { idc222c131607523abb63be08b14fd42c } from "./idc222c131607523abb63be08b14fd42c.ts";
import { ic4c7a6ad67c65d608ba6371b0058de07 } from "./ic4c7a6ad67c65d608ba6371b0058de07.ts";
import { i6219bfa2b86b593ca7bfdaacdcfea225 } from "./i6219bfa2b86b593ca7bfdaacdcfea225.ts";

export async function i01a25bfc365e7cc19875e0a9a74b817a(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8506f2276d5b5402826558811355be54": // pr [--refresh]
			return i8506f2276d5b5402826558811355be54(call.args, call.ctx);
		case "ud0ea61a5763650daa5b9332ae8c9bdc7": // pr --ensure [--dry-run] [--overview <file>]
			return id0ea61a5763650daa5b9332ae8c9bdc7(call.args, call.ctx);
		case "u97001357faef5d36813461d632b46ad5": // pr --list
			return i97001357faef5d36813461d632b46ad5(call.args, call.ctx);
		case "u4eae3605ac4d54b6a64fb49e5cee8d5a": // pr --attach <number> [--effort <name>]
			return i4eae3605ac4d54b6a64fb49e5cee8d5a(call.args, call.ctx);
		case "u7b82416f27b35e408a6cfde0ca4fe52f": // pr --upload <file>
			return i7b82416f27b35e408a6cfde0ca4fe52f(call.args, call.ctx);
		case "udc222c131607523abb63be08b14fd42c": // pr --ready-check [--effort <name>]
			return idc222c131607523abb63be08b14fd42c(call.args, call.ctx);
		case "uc4c7a6ad67c65d608ba6371b0058de07": // pr <ref>... --ready-check
			return ic4c7a6ad67c65d608ba6371b0058de07(call.args, call.ctx);
		case "u6219bfa2b86b593ca7bfdaacdcfea225": // pr <session> --reviews [--dry-run]
			return i6219bfa2b86b593ca7bfdaacdcfea225(call.args, call.ctx);
		default:
			throw new Error(`pr has no impl for ${call.usage}`);
	}
}
