# Sharkly v2 specification

Written before the code, on 4 December 2026, at the start of ETHGlobal Agentic Markets.
It turns the product decisions taken by Guillermo (@aguille_) into something buildable.

## Starting point

Sharkly v1 (May 2026, last commit `5f4ffe3`) is a chat over the SentX marketplace.
It runs on **one operator account that belongs to whoever hosts it**, buys only when a
person presses "confirm", forgets everything on reload and writes nothing to Hedera
except the purchase itself.

## Goal of v2

Anyone connects their own wallet, writes what they want in plain language, confirms it
once, and an agent hunts for it 24 hours a day with a spending limit enforced by Hedera.
Every thought and action is recorded on Hedera Consensus Service, encrypted for that user.

## User flow

1. Connect HashPack (WalletConnect) and sign a login message. It costs nothing and moves nothing.
2. Approve an **HBAR allowance** for the agent account. The user picks the amount.
   This is the only signature needed to buy.
3. Write a rule, for example *"one Earthlings pin under 90 HBAR before Christmas"*.
4. Sharkly shows what it understood. If something is ambiguous it asks.
   Nothing runs until the user confirms. If the allowance is short, the start button raises it
   first, and if the wallet is not associated with the collection, it asks for that too.
5. "Change" reopens the chat where the order was agreed, with the order in the side panel.
   Saving the changes ends the old order.
6. From then on the agent works alone. The user can pause an order, or stop everything.

## What the agent does

| Step | Who decides | Detail |
| --- | --- | --- |
| Watch | Code | One market-wide SentX event query every 15 s for all users, with a saved cursor |
| Filter | Code | Collection, specific serials, seller account, price, traits, rarity, start and end time, caps and remaining allowance |
| Study | Claude Sonnet 5.5 (`LLM_STUDY_MODEL`) | Looks up evidence with read-only tools, says why it consults each one, gives a value range and a confidence |
| Guard | Code | Re-checks price and availability, and applies limits the model cannot change |
| Buy | Code | Pull exact HBAR, buy on SentX, deliver the NFT |
| Record | Code | Encrypted messages on the user's HCS topic |

The model never holds a key, never builds a transaction and never chooses an amount.

## Purchase

SentX sells to the account that signs, so the agent buys and forwards the NFT:

1. Pull the exact price from the user through the allowance.
2. Ask SentX for the sale transaction and **inspect it** before signing: the agent may pay
   at most the agreed price and must receive exactly that serial.
3. Deliver with an HTS airdrop. If the user's account is not associated and has no free
   slots, the airdrop stays pending and the user claims it in the wallet.

Each step saves its transaction id **before** submitting. After a crash the agent asks the
mirror node what happened instead of repeating a payment.

- Purchase fails after pulling funds → refund at once.
- Delivery fails → the NFT is shown in the panel and delivery is retried.
- The outcome is unknown → the purchase waits until the mirror node can confirm it. It is never repeated blindly.

### Excluded collections

Checked on the mirror node when the order is created and again before buying:
royalty with **fallback fee** (forwarding the NFT would cost the user extra), fixed custom
fees, KYC or frozen by default, paused or deleted tokens, and ERC-721 collections.

## Selling

1. Sharkly reads the wallet on the mirror node and SentX's own listings of that account, so it
   knows which NFTs are already for sale and at what price. The token id goes with every serial.
2. SentX prepares an allowance over one serial for its market account. Sharkly inspects it and
   rejects anything else before the wallet signs.
3. If the wallet already approved the whole collection for SentX, Sharkly confirms the listing
   without a new signature, and asks for one only if SentX refuses.
4. "Sell all" with several NFTs of one collection asks the wallet for one collection-wide
   approval (`approveTokenNftAllowanceAllSerials`) instead of one signature per NFT.

## Sending

1. The person names NFTs and a receiver account, and optionally a date. Only NFTs in their
   wallet go into cards, each with its token id.
2. The server checks the receiver exists and whether it can hold the collection now, and
   picks a transfer, an airdrop (receiver accepts it) or a scheduled transfer (up to 61 days).
3. The browser builds the transaction, ten NFTs at most, and the wallet signs it. Sharkly
   never holds the NFTs. Each send is recorded once the mirror node shows SUCCESS.

## Limits enforced by code

- The allowance is the main limit. A server may also set a maximum per purchase and per user
  and day (`MAX_HBAR_PER_PURCHASE`, `MAX_HBAR_PER_USER_DAY`); none is set by default.
- An order with no maximum price is capped when confirmed at the cheapest fitting price then plus 25%, and the panel shows that cap first.
- Maximum price, quantity and end date of the confirmed order.
- The allowance itself, enforced by Hedera.
- Maximum AI studies per user and day.

## Privacy

- One HCS topic per user. Everything is encrypted with AES-256-GCM and a key per user.
- The server holds those keys, so **the operator could technically read the history**.
  The interface says so.
- Purchases and transfers are public on Hedera, like any other transaction.
- The user can download their key and decrypt their topic without Sharkly.

## History

After reconnecting, the user sees a "since your last visit" summary, each order with its
timeline, and a record for each NFT studied, including what happened while offline.
Each entry links to its message on HashScan.

## Beta notice

The NFT and its price pass through the agent account for a few seconds. The interface
states this before the allowance is signed. Sharkly charges no fee.

## Out of scope for this event

Automatic sales, trading strategies, notifications, agent fees and treasury management. Sending to EVM
addresses or account aliases.
