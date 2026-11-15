---
kind: cape
id: 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
name: katy
gist: "What katy holds"
scopes:
  - 01a1336b-c0b8-7cde-b7c6-285196062297:
      canonical: true
      version: 7bf363e12b620ec5e386d079712c729333bd43f4
      schema: 99334726611c
links:
  - kb/01a1dbb2-d070-7f05-9985-9001aba444c2.md:
      rel: actions.feat
  - kb/01a1dfa5-2020-7217-96ec-c42c29396658.md:
      rel: kinds.feat
---

# katy

## Actions

- [Katy](01a1dbb2-d070-7f05-9985-9001aba444c2.md): Builds and searches Katy's full-text index and shows the repos it reaches
  - [Katy front](01a1dfe2-9b0b-7d45-b972-7080c9c2a0b2.md): Fronts OpenCode: routes each browser to the guest or its user's instance, proxies it, and rewrites an always approval to once
  - [Katy front](01a1dff0-3aba-75ad-b327-cd31943202b0.md): How katy listens, signs browsers in and fronts one OpenCode per user
  - [Katy index](01a1dbd5-54d3-76f5-b4d5-ac806a5e9b45.md): How Katy builds, searches and traverses its disposable full-text index
  - [Katy instances](01a1dfe2-8811-7e21-887d-89e1d35a9f0d.md): Keeps one OpenCode per key: started on demand once, stopped when idle, restarted when it dies
  - [Katy mcp](01a1dc31-f5c5-7044-a93d-f734ef99d689.md): How katy serves its tools over MCP
  - [Katy opencode config](01a1dc5a-62d4-7a93-977a-99c84af125a4.md): How katy writes the OpenCode config it runs with, and what it takes to make OpenCode read only that
  - [Katy pages](01a1dfe2-9996-7294-8d91-9746b2006348.md): Makes katy's own pages, cookies and cross-site check, plain HTML and plain inputs
  - [Katy repos](01a1dbc7-bfee-73dd-a294-12626e3ba403.md): How katy finds, docks and reports the repos its hero reaches
  - [Katy run](01a1dd15-5699-7837-a3f9-3c4cae403560.md): How katy runs one listed nosedive command in a reached repo, after the person approves it
  - [Katy serve](01a1dce6-a5af-7fdc-a61c-7909cbf7da72.md): How katy serves OpenCode's web UI: the checks, the refresh timer, the index shared with the MCP server, and stopping
  - [Katy sign-in codes](01a1dfa5-6679-741a-a670-e31d97999ce2.md): How Katy finds users, stores one-time codes and sessions, and expires them
  - [Run listed command](01a1dd15-5818-7a4a-b915-0555aa7dc0cd.md): Runs one nosedive command line in a reached repo, after matching it to a usage katy lists for that repo

## Kinds

- [User](../.nosedive/kinds/01a1dfa5-2020-7217-96ec-c42c29396658.md): A Katy sign-in user
