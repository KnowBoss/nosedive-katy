import type { ActionCall } from "nosedive-core";
import { i441e67225af65c1da1decc46170fb227 } from "./i441e67225af65c1da1decc46170fb227.ts";
import { ief893e0e657557908e60d093bb154e6c } from "./ief893e0e657557908e60d093bb154e6c.ts";
import { i4bf86392f639559c9b78c081b8fc6dfb } from "./i4bf86392f639559c9b78c081b8fc6dfb.ts";

export async function i01a25cb67ccc76558258990cd5dc2dbd(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "uef893e0e657557908e60d093bb154e6c": // rules <session>
			return ief893e0e657557908e60d093bb154e6c(call.args, call.ctx);
		case "u441e67225af65c1da1decc46170fb227": // rules <session> <ids>...
			return i441e67225af65c1da1decc46170fb227(call.args, call.ctx);
		case "u4bf86392f639559c9b78c081b8fc6dfb": // rules <session> --review <screen>
			return i4bf86392f639559c9b78c081b8fc6dfb(call.args, call.ctx);
		default:
			throw new Error(`rules has no impl for ${call.usage}`);
	}
}
