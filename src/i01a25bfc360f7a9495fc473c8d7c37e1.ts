import type { ActionCall } from "nosedive-core";
import { i34bff4c3eeaf5e23b64c0f74bd9240e1 } from "./i34bff4c3eeaf5e23b64c0f74bd9240e1.ts";
import { ifc3a19f8da6b59d7a762562df78425bb } from "./ifc3a19f8da6b59d7a762562df78425bb.ts";
import { i1fdc347c3dcf50f598c18844ce79ebf3 } from "./i1fdc347c3dcf50f598c18844ce79ebf3.ts";
import { i9fc5a8911f3a59138c6c61dfd02127c4 } from "./i9fc5a8911f3a59138c6c61dfd02127c4.ts";
import { i42397aa2b898553e9de71ffa2af13a7c } from "./i42397aa2b898553e9de71ffa2af13a7c.ts";
import { i8a95b9475c545fd387556aa2126d9c00 } from "./i8a95b9475c545fd387556aa2126d9c00.ts";
import { i42e2b2e6703b536ebccff550bb0aadb1 } from "./i42e2b2e6703b536ebccff550bb0aadb1.ts";

export async function i01a25bfc360f7a9495fc473c8d7c37e1(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u34bff4c3eeaf5e23b64c0f74bd9240e1": // effort <name>
			return i34bff4c3eeaf5e23b64c0f74bd9240e1(call.args, call.ctx);
		case "ufc3a19f8da6b59d7a762562df78425bb": // effort --new <name> [--branch <branch>] [--lead <lead>] [--pilot <pilot>] [--from <effort>]
			return ifc3a19f8da6b59d7a762562df78425bb(call.args, call.ctx);
		case "u1fdc347c3dcf50f598c18844ce79ebf3": // effort --assign <dash> [--dry-run]
			return i1fdc347c3dcf50f598c18844ce79ebf3(call.args, call.ctx);
		case "u9fc5a8911f3a59138c6c61dfd02127c4": // effort --retire <name> [--dry-run]
			return i9fc5a8911f3a59138c6c61dfd02127c4(call.args, call.ctx);
		case "u42397aa2b898553e9de71ffa2af13a7c": // effort --retire <name> --into <effort> [--dry-run]
			return i42397aa2b898553e9de71ffa2af13a7c(call.args, call.ctx);
		case "u8a95b9475c545fd387556aa2126d9c00": // effort --migrate <name> [--dry-run]
			return i8a95b9475c545fd387556aa2126d9c00(call.args, call.ctx);
		case "u42e2b2e6703b536ebccff550bb0aadb1": // effort --check <dive>
			return i42e2b2e6703b536ebccff550bb0aadb1(call.args, call.ctx);
		default:
			throw new Error(`effort has no impl for ${call.usage}`);
	}
}
