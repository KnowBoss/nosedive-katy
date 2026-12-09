---
kind: cape
id: 01a1dbb1-eeb7-75f2-bda8-bbb0beb8eac1
name: katy
gist: "Katy: the pilot's knowledge transfer and orchestration agent, a command surface that speaks JSON"
scopes:
  - 01a1336b-c0b8-7cde-b7c6-285196062297:
      canonical: true
      version: 7bf363e12b620ec5e386d079712c729333bd43f4
      schema: 99334726611c
links:
  - kb/01a25325-c5bc-72b7-aab4-c8749f1a2866.md:
      rel: actions.feat
  - kb/01a25325-c71f-7cbf-b88c-fe24045549fd.md:
      rel: actions.feat
  - kb/01a25325-c88f-71db-9dd9-81b6c53e00d8.md:
      rel: actions.feat
  - kb/01a25325-c9ec-7f2d-80e6-6d47d7179fcf.md:
      rel: actions.feat
  - kb/01a25325-cb68-7fee-a413-ef3248986e44.md:
      rel: actions.feat
  - kb/01a25325-ccd4-71e0-a36c-dc720f06722e.md:
      rel: actions.feat
  - kb/01a25325-ce4f-7a59-a466-e22fb090da0c.md:
      rel: actions.feat
  - kb/01a25325-cfc4-748f-95a9-3b6ffb17a88b.md:
      rel: actions.feat
  - kb/01a25325-d14e-7389-8d4d-ddd5c75d008e.md:
      rel: actions.feat
  - kb/01a25325-d2b9-7d9e-9e4e-e0b34df6b21f.md:
      rel: actions.feat
  - kb/01a25325-d418-78b3-aff5-703059fe6efb.md:
      rel: actions.feat
  - kb/01a25325-d58b-7346-b960-20857928a38b.md:
      rel: actions.feat
  - kb/01a25325-d6fb-742e-bc92-814a294064ff.md:
      rel: actions.feat
  - kb/01a25b9b-5ee7-774d-8841-19fa8193cf34.md:
      rel: actions.feat
---

# katy

## Actions

- [Answer](01a25325-d418-78b3-aff5-703059fe6efb.md): The pilot's word: picks one option of katy's open question
- [Ask](01a25325-ccd4-71e0-a36c-dc720f06722e.md): Katy asks the pilot a question with buttons, each option a minted id
- [Connect](01a25325-c71f-7cbf-b88c-fe24045549fd.md): Makes an agent session katy, refusing while another holds it unless --take-over
- [Disconnect](01a25325-c88f-71db-9dd9-81b6c53e00d8.md): Ends katy's connection; helm keeps working without it
- [Mode](01a25b9b-5ee7-774d-8841-19fa8193cf34.md): Switches katy between chat mode (in the agent session) and hook mode (through an app such as brij) without reconnecting
- [Onboard](01a25325-c5bc-72b7-aab4-c8749f1a2866.md): Teaches a fresh agent session how to be katy: the playbook, the hero, its rules, katy's commands and what waits
- [Rpc](01a25325-d6fb-742e-bc92-814a294064ff.md): Serves every katy command as JSON lines over stdio, with change events, for apps such as helm and the bridge
- [Say](01a25325-cb68-7fee-a413-ef3248986e44.md): Katy tells the pilot something, optionally inside a thread
- [Status](01a25325-cfc4-748f-95a9-3b6ffb17a88b.md): The hero at a glance: katy's connection, what waits for katy, worktrees and docks
- [Tell](01a25325-d2b9-7d9e-9e4e-e0b34df6b21f.md): The pilot tells katy something; it waits for katy's next wait
- [Thread](01a25325-d14e-7389-8d4d-ddd5c75d008e.md): The conversation as an app shows it, oldest first, with katy's connection
- [Wait](01a25325-c9ec-7f2d-80e6-6d47d7179fcf.md): Waits for the pilot and returns their messages and answers
- [Withdraw](01a25325-d58b-7346-b960-20857928a38b.md): Takes back a message of the pilot's that katy has not read yet
- [Word](01a25325-ce4f-7a59-a466-e22fb090da0c.md): Confirms the pilot chose an option on their own device, failing if they did not
