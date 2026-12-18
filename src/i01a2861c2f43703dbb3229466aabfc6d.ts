import type { ActionCall } from "nosedive-core";
import { ia9b837be07bf5325b3fc6f7b0a857e65 } from "./ia9b837be07bf5325b3fc6f7b0a857e65.ts";
import { i035e1154a3425e5a821320cf3fa24205 } from "./i035e1154a3425e5a821320cf3fa24205.ts";
import { ie3d4d16c2060556ea9f3a2893e2c1ab4 } from "./ie3d4d16c2060556ea9f3a2893e2c1ab4.ts";
import { i2528bb307c5357d5b78e71b6fbcc6a0a } from "./i2528bb307c5357d5b78e71b6fbcc6a0a.ts";

export async function i01a2861c2f43703dbb3229466aabfc6d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "ua9b837be07bf5325b3fc6f7b0a857e65": // watch-pr <url> [--katy-thread <id>] [--thread <comment-thread>] [--asked <user>] [--days <n>]
			return ia9b837be07bf5325b3fc6f7b0a857e65(call.args, call.ctx);
		case "u035e1154a3425e5a821320cf3fa24205": // watch-pr --list
			return i035e1154a3425e5a821320cf3fa24205(call.args, call.ctx);
		case "ue3d4d16c2060556ea9f3a2893e2c1ab4": // watch-pr --drop <watch>
			return ie3d4d16c2060556ea9f3a2893e2c1ab4(call.args, call.ctx);
		case "u2528bb307c5357d5b78e71b6fbcc6a0a": // watch-pr --mine <state>
			return i2528bb307c5357d5b78e71b6fbcc6a0a(call.args, call.ctx);
		default:
			throw new Error(`watch-pr has no impl for ${call.usage}`);
	}
}
