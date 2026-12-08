// `node lib/katy/rpc-main.ts`, run in a hero: katy:rpc without the nosedive command, for an app that runs katy straight
// from a checkout of this repo (helm-ui's preview, a bridge on a machine with no nosedive). Same JSON lines as katy:rpc.
import { serveRpc } from "./rpc.ts";

await serveRpc(process.stdin, process.stdout, { cwd: process.cwd() });
