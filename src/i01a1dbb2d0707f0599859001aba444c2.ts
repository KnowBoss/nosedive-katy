import type { ActionCall } from "nosedive-core";
import { i8e9b8ed7bb20515aad7cbbe70544e1a7 } from "./i8e9b8ed7bb20515aad7cbbe70544e1a7.ts";
import { ib36e630a330a56bab495ab82cf92eca5 } from "./ib36e630a330a56bab495ab82cf92eca5.ts";
import { id6650520aeb8502795ba88127efcdab1 } from "./id6650520aeb8502795ba88127efcdab1.ts";
import { i38a68c1859795c86aef80b8539420c3c } from "./i38a68c1859795c86aef80b8539420c3c.ts";
import { ifa21dbf1b6885f5aa647d78de6e60b0e } from "./ifa21dbf1b6885f5aa647d78de6e60b0e.ts";
import { ia1126bbfe605526e9ea7455c4cef546b } from "./ia1126bbfe605526e9ea7455c4cef546b.ts";
import { ibfaa7c3817425a488f497fb2ee685667 } from "./ibfaa7c3817425a488f497fb2ee685667.ts";
import { iab0c6affda0159e09418d7c49bbebd4d } from "./iab0c6affda0159e09418d7c49bbebd4d.ts";

export async function i01a1dbb2d0707f0599859001aba444c2(call: ActionCall): Promise<void> {
	switch (call.usage) {
		case "u8e9b8ed7bb20515aad7cbbe70544e1a7": // katy index
			return i8e9b8ed7bb20515aad7cbbe70544e1a7(call.args, call.ctx);
		case "ub36e630a330a56bab495ab82cf92eca5": // katy search <words>...
			return ib36e630a330a56bab495ab82cf92eca5(call.args, call.ctx);
		case "ud6650520aeb8502795ba88127efcdab1": // katy repos
			return id6650520aeb8502795ba88127efcdab1(call.args, call.ctx);
		case "u38a68c1859795c86aef80b8539420c3c": // katy
			return i38a68c1859795c86aef80b8539420c3c(call.args, call.ctx);
		case "ufa21dbf1b6885f5aa647d78de6e60b0e": // katy mcp
			return ifa21dbf1b6885f5aa647d78de6e60b0e(call.args, call.ctx);
		case "ua1126bbfe605526e9ea7455c4cef546b": // katy config [--endpoint <url>] [--model <name>] [--context <tokens>] [--output <tokens>] [--allow-remote-endpoint]
			return ia1126bbfe605526e9ea7455c4cef546b(call.args, call.ctx);
		case "ubfaa7c3817425a488f497fb2ee685667": // katy serve [--endpoint <url>] [--model <name>] [--context <tokens>] [--output <tokens>] [--allow-remote-endpoint] [--hostname <host>] [--port <port>] [--interval <seconds>] [--allow-opencode-version]
			return ibfaa7c3817425a488f497fb2ee685667(call.args, call.ctx);
		case "uab0c6affda0159e09418d7c49bbebd4d": // katy code <email>
			return iab0c6affda0159e09418d7c49bbebd4d(call.args, call.ctx);
		default:
			throw new Error(`katy has no impl for ${call.usage}`);
	}
}
