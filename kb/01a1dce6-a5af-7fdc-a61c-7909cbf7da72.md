---
kind: memo
id: 01a1dce6-a5af-7fdc-a61c-7909cbf7da72
name: katy-serve
gist: "How katy serves OpenCode's web UI: the checks, the refresh timer, the index shared with the MCP server, and stopping"
scopes:
  - 01a1336b-c0b8-7cde-b7c6-285196062297:
      canonical: true
      version: 7bf363e12b620ec5e386d079712c729333bd43f4
      schema: 82ef96cebaf5
links:
  - kb/01a1dbb2-d070-7f05-9985-9001aba444c2.md:
      rel: parent.feat
---

# Katy serve

## What it does

`nosedive katy serve` puts OpenCode's web UI over katy's index, behind katy's own login ([Katy front](01a1dff0-3aba-75ad-b327-cd31943202b0.md)). The code is [one file](../src/ibfaa7c3817425a488f497fb2ee685667.ts); each step below is a function that takes plain inputs, so the parts that need neither OpenCode nor the network are tested directly. In order, and nothing is started until the first three pass:

1. **Settings.** The same options as `katy config`, read by `settingsFromArgs` in [one place](../src/ia1126bbfe605526e9ea7455c4cef546b.ts), plus `--hostname` (default `127.0.0.1`) and `--port` (default 4747, never 0, so the address is stable), which are now katy's own address, and `--interval` (seconds, default 60). `checkEndpoint` refuses an endpoint that is not loopback or private-network.
2. **Model.** `checkModel` asks `GET <endpoint>/models` within five seconds and wants the configured model in the list. Each failure says what was tried and what to do: start Ollama, point `--endpoint` at the running server, pull the model or build katy's from the Modelfile.
3. **OpenCode.** `checkOpenCode` finds `opencode` on `PATH` (the `.cmd` shim npm installs on Windows included) and refuses any version but the pinned 1.19.5 unless `--allow-opencode-version` is given.
4. **Index.** Docks every reached repo and builds the index.
5. **Guest.** Starts the guest OpenCode (`startOpenCode`, see below), which writes its own config; an OpenCode that exits before it answers fails `serve` with its last words.
6. **Listen.** Katy listens on `--hostname` and `--port` and prints the address, once. A hostname that is not loopback prints a warning: whoever can reach it is a guest and can read everything katy reaches.
7. **Timers.** Every interval, `runCycle`, then `cleanAuth`, which drops expired codes and idle sessions; and every five seconds a sweep of idle instances, visits and cached sessions.
8. **Stop.** On SIGINT, SIGTERM, SIGBREAK or SIGHUP it stops the timers, closes the listener and its connections, then stops every OpenCode's whole process tree, and exits 0. Browsers get nothing more. An OpenCode that dies later is not a failure of `serve`: the next request starts it again.

## `serve`, not `web`

`opencode web` opens a browser on the machine it runs on; its `--help` lists no option to stop that and no environment variable was found (1.19.5). Found by running it: a browser process started in the same second as OpenCode and the server logged a client connecting. `opencode serve` serves the same UI at `/` (the same HTML, with a content security policy that allows only its own origin) and opens nothing, so katy starts that. A later OpenCode that has a no-browser option for `web` makes the difference moot.

## The cycle

`runCycle` docks every reached repo again, which fetches it and fast-forwards its checkout, then brings the index up to date. It does not rebuild each time. Docking costs a `git fetch` per repo, which no index work can avoid; a refresh of 323 unchanged documents measured 22 ms, because it compares size and modification time and reads only what changed. A rebuild reads and parses every file. So the index is rebuilt only when the repos reached or their directories differ from what the index remembers (`indexedReachedRepos`), which is the one thing a refresh cannot see, as a refresh never discovers repos; otherwise it is refreshed. Measured in the cape's own test with one reached repo over a local origin: 0.55 s for a cycle with nothing new, 0.57 s with a commit pushed, 1.3 s when a repo doc is added (a clone and a build).

A repo that cannot be docked this time, such as one whose trunk stopped being seeded or whose checkout is dirty, is in the unreached list for that cycle. If the index holds it, the cycle indexes it again from what the index remembers instead of forgetting its docs. A fetch that fails is not a failure of dock, which carries on with the cache it has and says so; `findReachedRepos` hands those notes on. Either is one line on stderr, `katy: refresh incomplete: ...`; anything that throws is one line, `katy: refresh failed, keeping what the index has: ...`. The next cycle tries again.

Cycles never overlap: `startCycles` arms the next timeout when the last cycle ends, not on a fixed beat, so a slow fetch delays the next cycle instead of stacking one behind it.

A cycle takes up to one interval to show a change, so an answer rests on a checkout at most an interval plus one cycle behind origin (`read-freshness`).

## One index, two processes

`katy serve` and the `katy mcp` processes OpenCode starts both open `index.sqlite`, and every MCP tool refreshes it, so two writers can meet. What keeps them apart:

- **The file is never replaced.** A build used to delete the file and make it again, which on Windows fails while another process has it open, and leaves a reader with a half-built or missing index. `buildIndex` now drops and recreates the tables inside one transaction.
- **WAL.** Every connection opens with `journal_mode = WAL`, so a reader sees the last committed index while a writer works, and is never held up by it. A reader in another process never saw an empty index while builds ran in a loop (tested).
- **One writer at a time, for its whole scan.** Every connection sets a 15 second `busy_timeout`, and `refreshIndex` takes the write lock (`BEGIN IMMEDIATE`) before it reads the old state, so two refreshers cannot both act on one old state and insert the same new file twice. A tool call that meets the timer's refresh waits for it, normally milliseconds.
- **A failed build changes nothing.** It rolls back, so the old index stays; only a file this build created is removed.
- **`refreshed-at`** is a separate small file, written without a lock, so a reader can find it empty for an instant: `indexRefreshedAt` answers undefined then, not an error.

Left as it was: `katy_status` still docks the repos itself, so a tool call can run git on the same checkouts as a timer cycle. Two fetches of one cache can collide on git's lock; the loser's call fails and the next one works.

## Starting and stopping OpenCode

`startOpenCode` starts the OpenCode for a key (`guest`, or a user's quid) with `spawn`, never through a shell string, on `127.0.0.1` with `--port 0`: OpenCode prints `listening on http://127.0.0.1:<port>`, which `serve` reads, and then waits for `/global/health`. The instance's directory, config, XDG homes and working directory are under `<user dir>/katy/<hero id>/opencode/<key>/`; its environment is `opencodeEnv` for that directory, `PWD` at its working directory, and `KATY_USER` for a user, with the caller's own `OPENCODE_` and `KATY_USER` variables dropped first. Who gets which, how they idle and stop, and the proxy are in [Katy front](01a1dff0-3aba-75ad-b327-cd31943202b0.md).

On Windows npm installs a `.cmd` shim, which `shimTarget` resolves to the `opencode.exe` it runs, so that program is serve's own child; a shim it cannot read goes through `cmd.exe /d /s /c` instead. That matters when serve is ended outright: Node puts its direct children in a Windows job that ends with it, and a grandchild behind a shim's `cmd.exe` is outside the job and was found still running after `Stop-Process -Force` on serve. Direct, OpenCode ended 0.4 s after serve did.

An orderly stop is `stopTree` of every instance: `taskkill /T /F` on the tree on Windows, a SIGTERM to the process group on POSIX (each OpenCode is started as its leader), then a SIGKILL to whatever is left after five seconds. A process that has already exited is left alone, as its id may be another process's by now.

A disorderly end of serve (`taskkill /F`, SIGKILL, a crash) gives it no chance to stop anything, so `guardTree` starts, for each instance, a small detached process that watches serve's id twice a second and ends that OpenCode's tree once serve is gone; `release` ends it after the instance is stopped. On Windows the job already does this for a direct child; the guard is what covers POSIX, and a child the job does not reach. Checked on Windows by hard-killing serve with a guest and a user's instance running (both gone, no guard left); the POSIX branches are written but were not run.
