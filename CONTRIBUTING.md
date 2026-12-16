# Contributing to nosedive-katy

Thanks for helping. Every change starts as an issue that holds its spec, and arrives as a pull request that implements it.

## 1. Open an issue with the spec

Use the **Spec** issue form:

- **Problem**: what hurts today, for whom, and why it matters.
- **Spec**: the solution, short and bullet-first.
- **Done when**: checks a reviewer can run to see it works.

The issue is the spec's home: edit it as the design changes, so it always says what the pull request does. For something broken, use the **Bug** form instead.

## 2. Open a pull request that implements it

- Publish it (not a draft), so CI runs, and say `Closes #<issue>` in its description.
- Keep it to the issue's spec; a second idea gets its own issue.
- Write its description in this order: **Problem**, **Value**, **Spec**, **Proof**.
- Fill in its **Value**, always, even when Proof is "n/a": a few lines in plain words saying what gets better and for whom, the pain it removes (with evidence where there is some) and the cost of not merging; say plainly if the value is low or the PR should be closed; not the Spec again.
- Fill in its **Proof**: screenshots or a short clip for a UI change, a terminal transcript for a CLI change, each saying what it shows and the commit it ran against; "n/a" and why only when there is nothing to run. It is what a reviewer looks at first.
- CI must pass before it is reviewed.
- Sign off every commit (`git commit -s`), which certifies the [Developer Certificate of Origin](https://developercertificate.org): you wrote the change or have the right to submit it under this repo's license. A pull request with a commit not signed off is not reviewed.

## 3. Review

The nosedive team triages issues periodically and reviews those that have a published pull request; an issue with none waits. Questions and requests for changes come on the issue or the pull request. An accepted change is tracked on the team's side and merged here; one we decline is closed with the reason.

## Security

Never put a token, key or password in an issue, a pull request or a commit.

Found a vulnerability? Report it privately: this repo's **Security** tab, **Report a vulnerability** (https://github.com/KnowBoss/nosedive-katy/security/advisories/new). Don't open a public issue or pull request for it.
