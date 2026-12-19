import type { ActionCall } from "nosedive-core";
import { i23028add388e539f9618e93963f1a81f } from "./i23028add388e539f9618e93963f1a81f.ts";
import { i2e9c75e69b635741aa7d16705f45efdf } from "./i2e9c75e69b635741aa7d16705f45efdf.ts";
import { i43bd615808025ac2a49266b27e5bd28c } from "./i43bd615808025ac2a49266b27e5bd28c.ts";
import { i64b63fd77501565dbca80f7d8dc9b8b1 } from "./i64b63fd77501565dbca80f7d8dc9b8b1.ts";

export async function i01a28fed274a73819a9018cbf0915f19(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u23028add388e539f9618e93963f1a81f": // zerostars [--feat <feat>]
			return i23028add388e539f9618e93963f1a81f(call.args, call.ctx);
		case "u2e9c75e69b635741aa7d16705f45efdf": // zerostars --print [--feat <feat>]
			return i2e9c75e69b635741aa7d16705f45efdf(call.args, call.ctx);
		case "u43bd615808025ac2a49266b27e5bd28c": // zerostars --refresh
			return i43bd615808025ac2a49266b27e5bd28c(call.args, call.ctx);
		case "u64b63fd77501565dbca80f7d8dc9b8b1": // zerostars --migrate [--feats] [--dry-run]
			return i64b63fd77501565dbca80f7d8dc9b8b1(call.args, call.ctx);
		default:
			throw new Error(`zerostars has no impl for ${call.usage}`);
	}
}
