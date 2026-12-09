// `node lib/katy/rpc-main.ts [--app <name>] [--protocol <version>]`, run in a hero: katy:rpc without the nosedive
// command, for an app that runs katy straight from a checkout of this repo. Same JSON lines as katy:rpc.
import { serveRpc } from "./rpc.ts";

const argv = process.argv.slice(2);
const flag = (name: string) => {
	const at = argv.indexOf(`--${name}`);
	return at >= 0 ? argv[at + 1] : undefined;
};
const app = flag("app");
const protocol = flag("protocol");
const { refused } = await serveRpc(process.stdin, process.stdout, { cwd: process.cwd() }, { ...(app ? { app } : {}), ...(protocol ? { protocol } : {}), watchParent: true });
if (refused) process.exitCode = 1;
