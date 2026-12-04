# 🦈 Sharkly

**Say which NFT you want and Sharkly hunts it for you on Hedera.**

Connect your wallet, set a spending limit and write a rule such as *"one Earthlings pin under
80 HBAR before the end of the year"*, or paste a photo of one you like. An agent then watches [SentX](https://sentx.io) day and night,
studies every NFT that fits, buys it only when the price makes sense and sends it to your wallet.
Each reason behind each decision is in your panel and, encrypted for you, on Hedera.

Entry for **ETHGlobal Agentic Markets**, Continuity Track, *Built on Hedera*.

> **Status, 4 December 2026:** v2 works end to end in simulation, with the real market and real AI
> studies. Purchases on mainnet have not been run yet. This section changes when they are.

## What existed before and what is new

Sharkly started in May 2026 for the Hedera AI Studio bounty. Everything up to commit
[`5f4ffe3`](https://github.com/aguillee/sharkly-agent/commit/5f4ffe3) (31 May 2026) is the starting point.
All the rest was built during this event, from 4 December 2026:
**[see the full diff](https://github.com/aguillee/sharkly-agent/compare/5f4ffe3...v2)**.

| | Before: v1 (May 2026) | New: v2 (this event) |
| --- | --- | --- |
| What it is | A chat that answers about SentX | An agent that works alone, 24 hours a day |
| Whose wallet | One account, owned by whoever hosts it | Each person's own, with HashPack or another Hedera wallet |
| Permission to spend | None. The host's key signs each purchase | An HBAR allowance, chosen by the user and enforced by Hedera |
| Deciding | The person presses "confirm" every time | One confirmed rule, then an AI study per NFT with limits in code |
| Delivery | The NFT stays in the host's account | HTS airdrop to the user's wallet |
| Memory | Lost on reload | Orders, studies and actions kept, also while you are away |
| Record | Only the purchase itself | Every thought and action on HCS, encrypted per user |
| If something fails | Not handled | Saved steps, checks on the mirror node and automatic refund |
| Asking | Exact names only | Words, typos or photos. It shows pictures so you can confirm |
| Tests | None | 73 |

**Reused from v1:** the SentX client inside [`plugin/`](plugin), the 22-tool Hedera Agent Kit plugin
and the logo. During the event the plugin only got a build fix and two corrected SentX parameters.

**Where the new code is:** [`agent/`](agent) (server and agent), [`web/`](web) (panel),
[`scripts/`](scripts), [`deploy/`](deploy) and [`docs/`](docs).
The v1 chat still runs with `npm run v1` and has [its own README](docs/V1.md).

## Hedera services

| Service | Used for | In v1 |
| --- | --- | --- |
| **HBAR allowance** (`AccountAllowanceApproveTransaction`) | The spending limit. One signature, revocable at any time | No |
| **Approved transfer** | Taking the exact price of one NFT, only when it is going to be bought | No |
| **Token Service airdrop** (`TokenAirdropTransaction`) | Delivering the NFT, even if the wallet has not associated the collection | No |
| **Consensus Service** | One topic per user with the encrypted history | No |
| **Wallet message signing** | Login without transactions or passwords | No |
| **Mirror node** | Allowances, token rules, ownership and the result of each transaction | Wallet view only |
| **Atomic NFT sale on SentX** | The purchase | Yes |

## How it works

```mermaid
flowchart TD
  U["User: wallet, allowance and a rule in plain language"] -->|confirms once| O[Order]
  S["SentX event feed, every 15 s"] --> F["Filter in code: collection, price, traits, limits"]
  O --> F
  F -->|fits| A["Claude Opus 5.5 studies the NFT with read-only tools"]
  A --> D["decide() in code: price, discount, confidence"]
  D -->|approved| G["Re-check price, limits and allowance"]
  G --> P1[1. Pull the exact HBAR through the allowance]
  P1 --> P2[2. Inspect and sign the SentX sale]
  P2 --> P3[3. Airdrop the NFT to the user]
  P2 -.->|sale fails| R[Refund]
  A & D & P1 & P2 & P3 & R --> H["HCS: encrypted history of the user"]
```

### The AI thinks and the code decides

- Claude turns the sentence into an order and asks when something is unclear. Nothing starts until the user confirms.
- For each candidate it looks up real sales, offers, listings close in price and the NFT's own past.
  It says why it consults each source and returns a value range and a confidence.
- It never holds a key, builds a transaction or picks an amount. Code applies the order, the limits of the
  server and the minimum confidence. If the model declines or fails, nothing is bought.

### Purchases that survive a crash

SentX sells to the account that signs, so the agent buys and forwards the NFT. Each transaction id is saved
**before** sending it. After a crash Sharkly asks the mirror node what happened and continues from there,
so a payment is never repeated blindly. Before signing, it decodes the transaction that SentX prepared and
rejects it unless the agent pays at most the agreed price and receives exactly that NFT.

Collections are left out when forwarding would cost the user extra or could fail: royalties with a
**fallback fee**, fixed fees, KYC, frozen by default, paused or deleted. This is checked on the mirror node
when the order is written and again before buying.

### A history the user can check without Sharkly

Each user has an HCS topic. Messages use AES-256-GCM with a key per user, and each one carries the hash of the
previous one, so a missing or changed entry shows. The panel compares it with Hedera, and anyone can
download their key and read their topic straight from the mirror node:

```bash
npm run read-topic -- sharkly-key-0.0.1234.json
```

## Try it

Needs Node 22.13 or newer.

```bash
git clone -b v2 https://github.com/aguillee/sharkly-agent.git
cd sharkly-agent
npm run setup
cp .env.example .env
npm start
```

Fill in the first block of `.env` before starting, then open http://localhost:3000.
By default it runs as a **simulation**: real market and real studies, with no transaction sent.
Real purchases need `DRY_RUN=false` and the keys described in [`.env.example`](.env.example).
To put it on a server, follow [docs/DEPLOY.md](docs/DEPLOY.md).

```bash
npm test
```

The tests cover the purchase states and crashes, sale inspection, limits, login, encryption, the event watcher
and the API. They need no keys and no network.

## How it understands you

People write from memory, with typos, or send a screenshot. Claude gets the words and the pictures, plus tools to
search collections by approximate name, read their traits and look at real NFTs. It compares what it sees, takes
the clear reading without asking, and answers with pictures of the trait or the collection so you can confirm it at a glance.
Traits are matched ignoring case, accents and separators, because a collection can split one trait into
twin groups such as `ROPA` and `Ropa` ([`agent/traits.js`](agent/traits.js), [`agent/rules.js`](agent/rules.js)).
Text inside pictures is treated as data, and the order still has to pass the checks in code and your confirmation.

## Read this before using it

- **It is a beta.** The HBAR and the NFT go through the agent account for a few seconds during a purchase.
- **Limits by default:** 200 HBAR per purchase, 300 HBAR per person and day, and the allowance you sign.
- **No fee.** Sharkly charges nothing.
- **Privacy:** the history is encrypted on Hedera, but the server keeps the keys, so whoever runs it could
  read it. Purchases and transfers are public, like any other on Hedera.
- The AI can be wrong about a price. This is not financial advice.
- Accounts with multi-signature or contract keys are not supported yet.

## Roadmap

1. Buy straight from the user's allowance, with no forwarding, if SentX supports it.
2. Sell for the user: accept offers or list at a target price.
3. Alerts on Telegram and X when it finds or buys something.
4. Verifiable identity for the agent with HCS-14.

The specification was written before the code: [docs/SPEC.md](docs/SPEC.md).

## Author and license

[Guillermo Cámara](https://x.com/aguille_), Hedera ambassador in Spain. [MIT](LICENSE).
Not affiliated with SentX or Hedera.
