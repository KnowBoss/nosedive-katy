---
kind: action
id: 01a25ba1-f5f4-7dcc-af15-fc9efa0d6bdc
name: close-request
gist: "The pilot asks katy to close a thread if it is done; katy hears the request"
scopes:
  - 01a1336b-c0b8-7cde-b7c6-285196062297:
      canonical: true
      version: 7bf363e12b620ec5e386d079712c729333bd43f4
      schema: 3d47d51108fa
meta:
  usages:
    - close-request <thread> --pilot <user> [--device <id>] [--via <app>]
---

# Close request

## Usage

The pilot asks katy to close an open thread if it is done: the thread is `checking` until katy replies in it or closes it, and katy's next hook-mode wait hands over `{kind: request, action: close, thread}` (again after a reconnect until acked). Asking while it is checking changes nothing and prints `already: true`. The pilot is named with `--pilot <user>` (`--device`, `--via <app>` optional), as for `tell`. Every katy command prints one line of JSON: `{"ok":true,...}`, or `{"ok":false,"error","code","status"}` and exit code 1.

## Code

- Entrypoint: [src/i01a25ba1f5f47dccaf15fc9efa0d6bdc.ts](../src/i01a25ba1f5f47dccaf15fc9efa0d6bdc.ts)
- `close-request <thread> --pilot <user> [--device <id>] [--via <app>]`: [impl](../src/i6ec023ea84e858c08f821f29c2827be4.ts), [tests](../src/i6ec023ea84e858c08f821f29c2827be4.test.ts)
