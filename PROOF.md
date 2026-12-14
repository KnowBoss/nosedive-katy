# Proof: any pilot can focus on any effort (katy #127)

Run against `effort-contributors` at 9ad6bcf, attached to a throwaway hero with `nosedive pass --attach-cape katy --ref effort-contributors`.
The hero has a local bare origin and two pilots, `ana` and `bo` (pilot docs with `meta.git-email`), each in their own clone (`<ana>`, `<bo>`). Local paths are cropped.

## Ana makes the alpha effort, its lead

```
<ana>$ nosedive katy:effort --new alpha
{"ok":true,"created":{"effort":"alpha","branch":"nosedive/effort/alpha","local":"alpha","split":false,"pushed":true,"commit":"07e7e877...","path":"efforts/alpha/01a27641-5ace-791b-9f1a-7927fae2401e.md","pilot":"ana"}}
```

## Bo, not its lead, sees it as focusable and switches to it as a contributor

```
<bo>$ nosedive katy:efforts | jq -c '{mode,effort,lead,contributor,efforts:[.efforts[]|{name,pilot,mine,current}]}'
{"mode":"hero","effort":null,"lead":null,"contributor":false,"efforts":[{"name":"alpha","pilot":"ana","mine":false,"current":false}]}

<bo>$ nosedive katy:effort alpha | jq -c '{ok,state,to,from,lead,contributor,branch}'
{"ok":true,"state":"ready","to":"alpha","from":"hero","lead":"ana","contributor":true,"branch":"alpha"}

<bo>$ nosedive katy:thread | jq -r '[.items[]|select(.kind=="message")][-1].text' | head -1
Ready: you're contributing to **alpha**, led by ana, on `alpha` (recording to `nosedive/effort/alpha`, no PR yet).

<bo>$ nosedive katy:efforts | jq -r .markdown
# Efforts

- hero: Focus on the hero, no effort and no PR in context, on the trunk; kb cleanup only (`katy:effort hero`; `main` still works)
- **alpha** (current, you're contributing): stage design, lead ana, branch nosedive/effort/alpha, no PR, local alpha, 0 worktrees

<bo>$ nosedive katy:status | jq -c '{effort,lead,contributor}'
{"effort":"alpha","lead":"ana","contributor":true}
```

meta.pilot is unchanged: Bo's checkout is clean, HEAD is origin's tip, and the root still names ana.

```
<bo>$ git status --porcelain | wc -l
0
<bo>$ git rev-parse HEAD origin/nosedive/effort/alpha
07e7e877f3fea99ad28f073c6ac5c0d30790f717
07e7e877f3fea99ad28f073c6ac5c0d30790f717
<bo>$ git grep -h "^  pilot:" HEAD -- efforts/
  pilot: ana
```

## Ana hands the lead to Bo by hand: `--lead`

```
<ana>$ nosedive katy:effort alpha --lead bo --dry-run
{"ok":true,"lead":{"effort":"alpha","branch":"nosedive/effort/alpha","from":"ana","to":"bo","commit":null,"command":null}}

<ana>$ nosedive katy:effort alpha --lead bo | jq -c '.lead|{effort,from,to,commit}'
{"effort":"alpha","from":"ana","to":"bo","commit":"4ba6b15d23bfabc67cb2ce3ed46610de8a741d2d"}

<ana>$ git show --stat --format=%s 4ba6b15
feat(alpha): hand the alpha effort to bo

 efforts/alpha/01a27641-5ace-791b-9f1a-7927fae2401e.md | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)
<ana>$ git diff 4ba6b15~1 4ba6b15 | grep '^[-+] '
-  pilot: ana
+  pilot: bo

<ana>$ git -C <ana> push origin 4ba6b15d23bfabc67cb2ce3ed46610de8a741d2d:refs/heads/nosedive/effort/alpha   # the plain push it printed
   07e7e87..4ba6b15  4ba6b15d23bfabc67cb2ce3ed46610de8a741d2d -> nosedive/effort/alpha
```

Bo now leads it (no longer contributing); Ana switches to it and is the contributor.

```
<bo>$ git pull -q; nosedive katy:efforts | jq -c '{effort,lead,contributor,efforts:[.efforts[]|{name,pilot,mine,current}]}'
{"effort":"alpha","lead":"bo","contributor":false,"efforts":[{"name":"alpha","pilot":"bo","mine":true,"current":true}]}
<bo>$ nosedive katy:status | jq -c '{effort,lead,contributor}'
{"effort":"alpha","lead":"bo","contributor":false}

<ana>$ nosedive katy:effort alpha | jq -c '{ok,state,to,lead,contributor,branch}'
{"ok":true,"state":"ready","to":"alpha","lead":"bo","contributor":true,"branch":"alpha"}
<ana>$ nosedive katy:thread | jq -r '[.items[]|select(.kind=="message")][-1].text' | head -1
Ready: you're contributing to **alpha**, led by bo, on `alpha` (recording to `nosedive/effort/alpha`, no PR yet).
```

(`nosedive` is `npx -y nosedive@dev` with `NOSEDIVE_HERO` set to the pilot's clone.)

## Review findings addressed (b2d5e6c)

The same setup again, with katy attached at `effort-lead-contributors` b2d5e6c. Ana makes `alpha`; Bo switches to it as a contributor.

```
<bo>$ nosedive katy:effort alpha | jq -c '{ok,state,lead,contributor}'
{"ok":true,"state":"ready","lead":"ana","contributor":true}

<bo>$ nosedive katy:push | jq -c '{ok,code,error}'
{"ok":false,"code":"not-lead","error":"push refused: alpha is led by ana, and you contribute to it. Push your work to its branch plainly and leave compaction and its PR text to ana; only on their word, katy:push --as-lead."}

<bo>$ nosedive katy:push --dry-run | jq -c '{ok,step,dryRun}'
{"ok":true,"step":"push","dryRun":true}

<ana>$ nosedive katy:effort alpha --lead ghost | jq -c '{ok,code,error}'
{"ok":false,"code":"missing","error":"There is no pilot named ghost: a kind: pilot doc in the hero's kb names each one."}

<ana>$ nosedive katy:effort alpha --lead '' | jq -c '{ok,code,error}'
{"ok":false,"code":"invalid","error":"--lead takes a pilot and goes with an effort's name: katy:effort <name> --lead <pilot>"}

<ana>$ nosedive katy:effort --new beta --pilot ghost | jq -c '{ok,code,error}'
{"ok":false,"code":"missing","error":"There is no pilot named ghost: a kind: pilot doc in the hero's kb names each one."}

<ana>$ nosedive katy:effort alpha --lead bo --dry-run | jq -c '.lead|{from,to,commit}'
{"from":"ana","to":"bo","commit":null}
```

## Review findings addressed (9eba226): pr --ensure is the lead's

Same setup, katy attached at `effort-lead-contributors` 9eba226. Bo contributes to ana's `alpha`. The scratch origin is a local bare repo, so a dry run gets past the gate and stops at the PR provider (no GitHub here), which shows the gate lets it through. The unit test covers a real `--as-lead` create against a fake gh.

```
<bo>$ nosedive katy:effort alpha | jq -c '{ok,state,lead,contributor}'
{"ok":true,"state":"ready","lead":"ana","contributor":true}

<bo>$ nosedive katy:pr --ensure | jq -c '{ok,code,error}'
{"ok":false,"code":"not-lead","error":"PR not ensured: alpha is led by ana, and you contribute to it. Its PR (title, body, meta.hero-pr) is ana's to consolidate: ask them; only on their word, katy:pr --ensure --as-lead."}

<bo>$ nosedive katy:pr --ensure --dry-run | jq -c '{ok,code,error}'
{"ok":false,"code":"failed","error":"PR not ensured: origin is neither Azure DevOps nor GitHub (set katy: pr-provider: gh|az in .nosedive/local/config.yaml for another host)"}

<bo>$ git log --oneline -1    # nothing committed (no meta.hero-pr)
98bcb89 feat(alpha): mint the alpha effort
```
