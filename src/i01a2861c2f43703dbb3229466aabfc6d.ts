import type { ActionCall } from "nosedive-core";
import { i3696c75833f55c1090b3079679426dcc } from "./i3696c75833f55c1090b3079679426dcc.ts";
import { i035e1154a3425e5a821320cf3fa24205 } from "./i035e1154a3425e5a821320cf3fa24205.ts";
import { ie3d4d16c2060556ea9f3a2893e2c1ab4 } from "./ie3d4d16c2060556ea9f3a2893e2c1ab4.ts";

export async function i01a2861c2f43703dbb3229466aabfc6d(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u3696c75833f55c1090b3079679426dcc": // watch-pr <url> --katy-thread <id> [--thread <comment-thread>] [--asked <user>] [--days <n>]
			return i3696c75833f55c1090b3079679426dcc(call.args, call.ctx);
		case "u035e1154a3425e5a821320cf3fa24205": // watch-pr --list
			return i035e1154a3425e5a821320cf3fa24205(call.args, call.ctx);
		case "ue3d4d16c2060556ea9f3a2893e2c1ab4": // watch-pr --drop <watch>
			return ie3d4d16c2060556ea9f3a2893e2c1ab4(call.args, call.ctx);
		default:
			throw new Error(`watch-pr has no impl for ${call.usage}`);
	}
}
