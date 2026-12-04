# How AI was used

## While building v2

Sharkly v2 was designed by Guillermo Cámara ([@aguille_](https://x.com/aguille_)) in conversation with
**Claude Code (Claude Opus 5.5)**. Claude Code wrote the v2 code, tests and documentation in this
repository from those decisions. This applies to every commit after `5f4ffe3`.

**Decided by Guillermo**

- Continue Sharkly instead of starting something new, and move from a chat to an agent that works alone.
- Each person uses their own wallet. The spending permission is an HBAR allowance.
- The agent buys and forwards the NFT, because SentX sells to the account that signs.
- Collections with a fallback fee are left out, since forwarding the NFT would cost the user extra.
- The user writes the rule in plain language, the agent shows what it understood, and one confirmation starts it.
- A floor listing is not a value: the agent has to look at real sales, traits without sales included.
- The agent says what it looks up and why, step by step.
- The whole history goes to HCS, encrypted per user, and is readable after being offline.
- Claude Opus 5.5 for the reasoning, no fee, and everything on one private server.

**Proposed by Claude Code and included in the specification**

- The purchase states, how to recover after a crash, and reading the result from the mirror node before repeating anything.
- Inspecting each SentX transaction before signing it.
- Numbers computed in code, the confidence thresholds, the server limits and the encryption format.

The specification was written before the code: [SPEC.md](SPEC.md).

## Inside the product

Claude Opus 5.5 does two jobs, both through the official Anthropic SDK:

| Job | Prompt | What it cannot do |
| --- | --- | --- |
| Turn a sentence into an order, or ask what is missing | [`agent/rules.js`](../agent/rules.js) | Start anything: the user confirms the result |
| Study one NFT: evidence, value range, confidence, recommendation | [`agent/analyst.js`](../agent/analyst.js) | Sign, choose an amount or skip a limit: `decide()` in code has the last word |

Its tools are read-only. Names and descriptions that come from the marketplace are treated as data.

The logo is from v1. The example on the home page is a real study, made on 4 December 2026.
