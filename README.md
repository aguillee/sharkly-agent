# 🦈 Sharkly

**Sharkly is your agent for Hedera NFTs: it buys what you ask for and lists yours at your price.**

Connect your wallet and tell it what you want, in your own words or with a photo. To buy, it watches
[SentX](https://sentx.io) day and night within a spending limit Hedera enforces and sends the NFT to your wallet. To sell,
it finds the NFT in your wallet, shows the offers that would buy it now and lists it at your price once your wallet signs.
Each reason behind each decision is in your panel and, encrypted for you, on Hedera.

You choose what it does, just by how you ask:

- *"A Hashly Dragon with the beer helmet, up to 90 HBAR"*: the conditions are clear, so it **buys the first one that meets them**.
- *"Find me a Wild Tiger that is worth its price, around 900 HBAR"*: it **studies each one** and buys only at a fair price.
- *"Hashly Dragon #238 for 60 HBAR or less"*: it waits for **that exact NFT**.
- *"Sell my dragon 1079, at a fair price"*: it **suggests a price** from real sales and lists it on SentX when you sign.
- *"What are Hashly Dragons really selling for?"*: it **answers with real sales** and buys nothing.

Entry for **ETHGlobal Agentic Markets**, Continuity Track, *Built on Hedera*.

> **Status, 4 December 2026: it has bought its first NFT on mainnet.** The order was *"any Hashly Dragons NFT for 80 HBAR"*
> (written in Spanish), with the cheapest one for sale at 149. Sharkly found Dragon #1079 at 75 HBAR and delivered it
> 22 seconds after taking the money.

| First purchase on mainnet | Transaction |
| --- | --- |
| 1. Take exactly 75 HBAR through the user's allowance | [HashScan](https://hashscan.io/mainnet/transaction/1796395308.346266463) |
| 2. Buy Hashly Dragon #1079 on SentX | [HashScan](https://hashscan.io/mainnet/transaction/1796395318.694591104) |
| 3. Airdrop it to the user's wallet | [HashScan](https://hashscan.io/mainnet/transaction/1796395330.100756273) |
| Encrypted history of that user on HCS | [Topic 0.0.10976452](https://hashscan.io/mainnet/topic/0.0.10976452) |
| Public record of every purchase of the agent | [Topic 0.0.10977804](https://hashscan.io/mainnet/topic/0.0.10977804) |

Minutes before, a first try failed because SentX had not seen the agent's new balance yet. Sharkly
[took the 75 HBAR](https://hashscan.io/mainnet/transaction/1796394916.027678104) and [returned them](https://hashscan.io/mainnet/transaction/1796394919.321705677) three seconds later by itself.
Since then it waits for SentX to see the balance before buying.

**Since 5 December 2026 anyone can use it on mainnet at [sharkly.hash-ly.com](https://sharkly.hash-ly.com)** with their own wallet. During the beta that server adds its own limits of 100 HBAR per purchase and 300 HBAR a day.

## What existed before and what is new

Sharkly started in May 2026 for the Hedera AI Studio bounty. Everything up to commit
[`5f4ffe3`](https://github.com/aguillee/sharkly-agent/commit/5f4ffe3) (31 May 2026) is the starting point.
All the rest was built during this event, from 4 December 2026:
**[see the full diff](https://github.com/aguillee/sharkly-agent/compare/5f4ffe3...v2)**.

| | Before: v1 (May 2026) | New: v2 (this event) |
| --- | --- | --- |
| What it is | A chat that answers about SentX | An agent that works alone, 24 hours a day |
| Whose wallet | One account, owned by whoever hosts it | Each person's own, with HashPack or another Hedera wallet |
| Permission to spend | None. The host's key signs each purchase | An HBAR allowance, chosen by the user, enforced by Hedera and scheduled to end by itself |
| Deciding | The person presses "confirm" every time | One confirmed order. It buys what meets it, up to 10 at once, or studies each NFT first, and it can start later ("in two hours") |
| Delivery | The NFT stays in the host's account | HTS airdrop to the user's wallet |
| Memory | Lost on reload | Orders, studies, actions and every chat kept, so you can reopen one with the same context |
| Record | Only the purchase itself | Every thought and action on HCS, encrypted per user |
| If something fails | Not handled | Saved steps, checks on the mirror node and automatic refund |
| Asking | Exact names only | Words, typos or photos. It lights the exact shape of the trait it understood |
| Seeing it work | Nothing happens without you | A live panel with every look at the market, hour by hour, also while you were away |
| Selling | Not possible | Ask in the chat to sell one NFT or several of yours, change a price or take them off sale. Your wallet signs each one and the NFT stays with you until someone buys it |
| Tests | None | 112 |

**Reused from v1:** the SentX client inside [`plugin/`](plugin), the 22-tool Hedera Agent Kit plugin
and the logo. During the event the plugin only got a build fix and two corrected SentX parameters.

**Where the new code is:** [`agent/`](agent) (server and agent), [`web/`](web) (panel),
[`scripts/`](scripts), [`deploy/`](deploy) and [`docs/`](docs).
The v1 code lives in the history at commit [`5f4ffe3`](https://github.com/aguillee/sharkly-agent/tree/5f4ffe3) and has [its own README](docs/V1.md). It signed with the server's key without a sign-in, so it is no longer in the branch.

## Hedera services

| Service | Used for | In v1 |
| --- | --- | --- |
| **HBAR allowance** (`AccountAllowanceApproveTransaction`) | The spending limit. One signature, revocable at any time | No |
| **Approved transfer** | Taking the exact price of one NFT, only when it is going to be bought | No |
| **Token Service airdrop** (`TokenAirdropTransaction`) | Delivering the NFT, even if the wallet has not associated the collection, and sending NFTs from the chat to a wallet that cannot hold them yet | No |
| **NFT transfer** (`TransferTransaction`) | Sending NFTs from the chat to another account, up to 10 per signature | No |
| **Scheduled transaction** (`ScheduleCreateTransaction`, wait for expiry) | The limit ends by itself after 30 days, and NFTs sent on a date you choose: the wallet signs once and Hedera runs it on that date, even if Sharkly is down | No |
| **NFT allowance** (`AccountAllowanceApproveTransaction` for one serial) | Selling from your own wallet: SentX may move only that NFT, at the price you chose. Sharkly checks the transaction before your wallet signs it | No |
| **NFT allowance for a whole collection** (`approveTokenNftAllowanceAllSerials`) | Selling many NFTs of one collection with one signature, as SentX asks on its own website. When it already exists, listing needs no signature and no fee | No |
| **Token association** (`TokenAssociateTransaction`) | Before an order starts, the wallet associates the collection so the NFT arrives straight away; the agent associates its own account when the order is confirmed | No |
| **Consensus Service** | One topic per user with the encrypted history, and one [public topic](https://hashscan.io/mainnet/topic/0.0.10977804) with every purchase the agent finished | No |
| **Wallet message signing** | Login without transactions or passwords | No |
| **Mirror node** | Your HBAR balance, allowances, token rules, ownership and the result of each transaction | Wallet view only |
| **Atomic NFT sale on SentX** | The purchase | Yes |

## How it works

```mermaid
flowchart TD
  U["User: wallet, allowance and a rule in plain language"] -->|confirms once| O[Order]
  S["SentX listings and events, every 15 s"] --> F["Filter in code: collection, price, traits, limits"]
  O --> F
  F -->|"fits, and you already decided"| G
  F -->|"fits, and you want its opinion"| A["Claude Sonnet 5.5 studies the NFT with read-only tools"]
  A --> D["decide() in code: price, discount, confidence"]
  D -->|approved| G["Re-check price, limits and allowance"]
  G --> P1[1. Pull the exact HBAR through the allowance]
  P1 --> P2[2. Inspect and sign the SentX sale]
  P2 --> P3[3. Airdrop the NFT to the user]
  P2 -.->|sale fails| R["Refund, and another try if it is still for sale"]
  A & D & P1 & P2 & P3 & R --> H["HCS: encrypted history of the user"]
```

### The AI thinks and the code decides

- Claude Opus 5.5 turns the sentence into an order and asks when something is unclear. Nothing starts until the user confirms.
- **Direct order:** code checks collection, price, traits, rarity, specific numbers and the seller's account, and buys with no opinion in between.
  A discount or a wish such as "a nice one" needs judging, so the code does not allow it in a direct order.
- **Studied order:** for each candidate Claude Sonnet 5.5 looks up real sales, offers, listings close in price and the NFT's own past.
  It says why it consults each source and returns a value range and a confidence. Sonnet reached the same decisions as Opus on the same NFTs at half the price, so studies use it and the chat keeps Opus.
- Claude never holds a key, builds a transaction or picks an amount. Code applies the order, the limits of the
  server and the minimum confidence. If the model declines or fails, nothing is bought.
- A seller can write anything in an NFT's name or description, so code also checks the price against what it reads
  itself: never above the collection's highest real sale of the last 30 days or, with no sales, above the cheapest listing.
- Each account has a daily share of the model, and the server a daily total, so a few accounts cannot use up the budget. The sidebar shows how much of today's share is used, and it fills as the person chats and as orders study.

### Purchases that survive a crash

SentX sells to the account that signs, so the agent buys and forwards the NFT. Each transaction id is saved
**before** sending it. After a crash Sharkly asks the mirror node what happened and continues from there,
so a payment is never repeated blindly. Before signing, it decodes the transaction that SentX prepared and
rejects it unless the agent pays at most the agreed price and receives exactly that NFT.

SentX takes a moment to notice the HBAR that has just reached the agent, so nothing is bought until it does.
If it never does, the money goes back, and the purchase is tried again while the NFT is still for sale, three times at most.

Collections are left out when forwarding would cost the user extra or could fail: royalties with a
**fallback fee**, fixed fees, KYC, frozen by default, paused or deleted. This is checked on the mirror node
when the order is written and again before buying.

### A limit that ends by itself

Right after the limit, the wallet signs a second transaction: a scheduled one that sets the allowance back to zero
in 30 days. Hedera keeps it and runs it on that date by itself, so a forgotten permission does not stay open, even if
Sharkly is offline or gone. The panel reads the date from the mirror node and links to the schedule on HashScan.

### Selling from the chat

Write "sell my dragon 1079 for 120" or just "sell my dragon" and Sharkly reads your wallet on the mirror node,
finds the NFT and, if you gave no price, suggests one from real sales, the floor and its rarity. A card appears in the
chat, and one press opens your wallet to sign. SentX prepares the transaction, an allowance for that single NFT to its
market account, and Sharkly opens it before your wallet sees it: it refuses anything that is not exactly that NFT,
that spender and your account as payer. The NFT never leaves your wallet until someone buys it. "Take it off sale"
works the same way, and the Your NFTs page shows the whole wallet with pictures for those who prefer to look.
Several at once also work ("sell my two most common dragons at 150", or "all of them"): one card per NFT and a
"Sell all" button. NFTs already for sale at that price are left alone, and the token id is always checked with the
serial. When SentX can already move the whole collection, Sharkly lists without asking for any signature; when it
cannot and several NFTs of one collection go up, the wallet signs one approval for the collection instead of one per NFT.

### No fixed limits, only your allowance

The server sets no maximum per purchase or per day unless whoever runs it chooses to. The allowance you sign in
your wallet is the limit, and Hedera enforces it. If you say the price does not matter, the order buys at today's
prices: when you confirm, it takes the cheapest one that fits now, adds 25%, and never pays more, so a listing at a
hundred times the floor is never bought by surprise. If nothing that fits is for sale, Sharkly asks for a maximum. When the allowance is
short, the start button raises it in your wallet and starts the order in the same press.

### Running costs and real counts

Each new chat pays the agent 1 HBAR as a plain transfer the user signs in their wallet, never from the spending
limit. Sharkly checks it on the mirror node before reading the first message and writes it to the user's HCS topic
like everything else. It only covers the AI and the Hedera fees. The cover and every new chat show what Sharkly has done for everyone,
counted from its own database: people, chats opened, actions done, NFTs bought, listed and sent. The sidebar always
shows the agent's own HBAR, linked to HashScan.

### Working in the open

While Sharkly works, the chat shows a thinking card with each lookup as it finishes and how long it took, and
the reply keeps them folded as "Thought for 14s · 4 lookups". When it needs one answer, it offers the likely
ones as a card to tap (A, B, C or Enter work too), the one it thinks is right first, with a line for anything
else.

### Sending NFTs

"Send these 10 to 0.0.X", "airdrop my dragon 1079 to 0.0.X" or "send it to 0.0.X on the 20th at noon" become cards
in the chat ([`agent/sends.js`](agent/sends.js)). Any NFT in the wallet can be sent, also from collections that do
not trade on SentX. Sharkly checks that each NFT is in your wallet, that the receiver
exists and whether it can hold the collection, and picks the way that will work:

- **Transfer** when the receiver is associated or has a free slot. It arrives at once.
- **Airdrop** when it cannot, or when you ask for one. It waits until the receiver accepts it in their wallet.
  Collections with a fallback royalty always go this way, because only an airdrop lets the sender pay it.
- **On a date**, up to 61 days ahead: a transfer inside a Hedera scheduled transaction that runs by itself that
  day. Only transfers can be scheduled on Hedera, so Sharkly refuses a date when the receiver is not associated
  and offers the airdrop now instead.

The NFTs that go the same way on the same date travel together, ten per signature, and each send is written to
your history once the mirror node shows it went through.

### Changing an order

"Change" goes back to the chat where the order was agreed, with the order as it stands in the side panel. Switch how
it buys or write what to change, and saving it ends the old order. If something in it needs judging, choosing
"Buy as soon as one fits" asks Sharkly to rewrite it without that part. Each chat shows its orders right under it
in the side, and chats can be renamed with a double click.

### Orders that start later

"In two hours buy the cheapest dragon up to 100" becomes an order that waits until then in your own time zone, buys
nothing before, and then looks at the market as it is at that moment. A Hedera scheduled transaction would not fit,
because it can only run a transaction signed in advance, and the listing to buy is not known yet.

### A public record of the agent

Besides the private history of each user, the agent writes every purchase it finishes, and every refund, to one
[open topic](https://hashscan.io/mainnet/topic/0.0.10977804): the NFT, the price, whether it was decided by the order
or after a study, and the transactions. The wallet, the order and the reasons stay out, so anyone can check how the
agent behaves without learning who bought what from Sharkly.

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

The 125 tests cover the purchase states and crashes, sale inspection, listing with and without a new signature, the
seller condition, changing an order, sending NFTs, limits and their end date, login, encryption,
the public record, the watcher, the shape of the traits and the API. They need no keys and no network.

## How it understands you

People write from memory, with typos, or send a screenshot. Claude gets the words and the pictures, plus tools to
search collections by approximate name, read their traits and look at real NFTs. It compares what it sees, takes
the clear reading without asking, and answers with pictures of the trait or the collection so you can confirm it at a glance.
Traits are matched ignoring case, accents and separators, because a collection can split one trait into
twin groups such as `ROPA` and `Ropa` ([`agent/traits.js`](agent/traits.js), [`agent/rules.js`](agent/rules.js)).

When you want a trait, the page darkens the picture and leaves only that trait as it is, so it is clear that you want
the helmet and not that dragon. No AI draws that outline. Collections stack layers on one canvas, so
[`agent/trait-shape.js`](agent/trait-shape.js) compares pictures that have the trait with others that do not, and keeps the pixels
that only the first ones share. When a trait is too rare to compare, the picture is shown whole.

Text inside pictures is treated as data, and the order still has to pass the checks in code and your confirmation.

## Read this before using it

- **It is a beta.** The HBAR and the NFT go through the agent account for a few seconds during a purchase.
- **Limits:** the allowance you sign is the limit. A server can add its own per purchase or per day (`MAX_HBAR_PER_PURCHASE`, `MAX_HBAR_PER_USER_DAY`).
- **One fee, for running costs only.** Each new chat costs 1 HBAR, a plain transfer you sign in your wallet, paid to the agent to cover what it spends running it: the AI and the Hedera fees. It never touches your spending limit. A chat closes once an order, sale or send in it goes through, so the next thing starts a new chat. Purchases carry no commission (`CHAT_FEE_HBAR`, 0 turns it off).
- **Privacy:** the history is encrypted on Hedera, but the server keeps the keys, so whoever runs it could
  read it. Purchases and transfers are public, like any other on Hedera.
- The AI can be wrong about a price. This is not financial advice.
- Accounts with multi-signature or contract keys are not supported yet.

## Roadmap

**More tools for NFTs**

1. Value a whole wallet from real sales, collection by collection, and say what is worth selling.
2. Alerts on Telegram and X when an NFT that fits appears, or when Sharkly buys or sells.
3. Send by filter, such as "every Shipmunk with the gold hat to these three wallets", with one airdrop.
4. Claim pending airdrops and reject spam NFTs from the chat.
5. Verifiable identity for the agent with HCS-14.

**More of SentX**

1. Make and accept offers on single NFTs and on whole collections from the chat.
2. Mint from SentX launchpad drops the moment they open, within the same allowance.
3. Bid in SentX auctions up to a maximum and stop when it is passed.
4. Buy straight from the user's allowance, with no forwarding, if SentX supports it.
5. List many NFTs with one signature, with a Hedera atomic batch, once SentX and the wallets accept it. Today each listing is a transaction SentX builds and checks on its own, so each one is signed.

The specification was written before the code: [docs/SPEC.md](docs/SPEC.md).

## How AI was used

- **Product and decisions: Guillermo.** What Sharkly does, its limits, the chat fee, what closes a chat, what is
  left for the roadmap, and every trade-off along the way were his calls. He tested every flow on Hedera mainnet
  with his own wallets and real HBAR, and asked for fixes when something failed.
- **Code: written with Claude Code** (Anthropic's coding assistant) following his instructions, one small commit per
  change, which he reviewed and deployed. This covers most of `agent/` and `web/`, the tests and this README.
- **Planning: [docs/SPEC.md](docs/SPEC.md)** was drafted with Claude from his product decisions on 4 December,
  before any v2 code, and the work followed it. No spec tool (OpenSpec, Kiro, spec-kit) was used.
- **Assets:** the swimming shark on the site was generated with ElevenLabs. NFT images belong to their collections.
- **Inside the product:** Claude Opus 5.5 reads the chat and turns it into orders, and Claude Sonnet 5.5 studies
  NFTs before a studied purchase. Their prompts are in [agent/llm.js](agent/llm.js),
  [agent/analyst.js](agent/analyst.js) and [agent/rules.js](agent/rules.js). The AI never holds a key, builds a
  transaction or picks an amount on its own.
- **Demo video:** screen recordings and voice by Guillermo. The edit was put together with ffmpeg scripts written
  with Claude Code.

## Author and license

[Guillermo Cámara](https://x.com/aguille_), Hedera ambassador in Spain. [MIT](LICENSE).
Not affiliated with SentX or Hedera.
