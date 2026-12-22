# Uncross

Sixty-second prediction markets where nobody goes first.

Will SOL be higher a minute from now? You say the most you'd pay for *up* or *down*. Your order waits, sealed, inside an Intel TDX enclave. A bell rings at a moment nobody can predict, every order opens at once, and everyone trades at one price.

**[Trade with test money](https://uncross-markets.vercel.app/trade)** · [How it works](https://uncross-markets.vercel.app) · [Check it yourself](https://uncross-markets.vercel.app/proof)

Live on Solana devnet with three markets: SOL, BTC and ETH. The program is [`F5n1ViD1FE1PTuxBY5v4hsoc4VG1sfDLkCiFPtbFntpg`](https://explorer.solana.com/address/F5n1ViD1FE1PTuxBY5v4hsoc4VG1sfDLkCiFPtbFntpg?cluster=devnet).


Demo video and pitch: [uncross-markets.vercel.app/demo](https://uncross-markets.vercel.app/demo) · Pitch deck: [uncross-markets.vercel.app/uncross-pitch.pdf](https://uncross-markets.vercel.app/uncross-pitch.pdf)

## The problem

On a short market, the price of a share is mostly a sum over the latest spot price. Whoever sees that price first can buy from whoever hasn't updated their quote yet. Makers lose that race over and over, so they quote wider or leave.

It shows in who trades. On Polymarket's five and fifteen-minute crypto markets, [Dune counted](https://dune.com/blog/polymarket-fast-markets) bots at 55 to 62% of volume and casual and regular traders at 4 to 5%. Polymarket [now charges takers there](https://www.theblock.co/post/384461/polymarket-adds-taker-fees-to-15-minute-crypto-markets-to-fund-liquidity-rebates) and pays makers from the proceeds.

Budish, Cramton and Shim [described a better fix in 2015](https://econpapers.repec.org/RePEc:oup:qjecon:v:130:y:2015:i:4:p:1547-1621): stop trading continuously and run frequent batch auctions instead. On a public blockchain that has a hole in it, because pending orders are visible and the batch time is known. Uncross closes it with a private book and a random bell.

### How much it helps

We recorded 45 minutes of live SOL prices from Pyth and replayed one sniper against one maker in both kinds of market. `tests/sim.test.ts` prints these numbers.

| Sniper's head start | Taken from an open book | Taken from sealed batches | |
| --- | --- | --- | --- |
| 50 ms | $2,227 | $43 | 98% less |
| 100 ms | $2,360 | $95 | 96% less |
| 200 ms | $2,446 | $193 | 92% less |
| 400 ms | $2,524 | $401 | 84% less |
| 800 ms | $2,633 | $821 | 69% less |

This is a simulation, before fees. The advantage doesn't reach zero: when a bell rings inside the sniper's head start, the sniper still wins that one. [`app/lib/sim.ts`](app/lib/sim.ts) is the whole model.

## How a round works

1. A round opens. The strike is the Pyth price at that moment. *Up* pays $1 if the price closes at or above it, *down* pays $1 if it closes below.
2. Traders seal orders: a side, a limit and a size. Money for the worst case is locked with the order.
3. The bell rings 150 to 400 slots after the batch opened, which is about 1.6 to 4.2 seconds. The exact slot comes from a seed only the enclave has.
4. The program opens the batch and finds the one price that trades the most shares. Everyone who trades pays it. Orders at the margin share what's left in proportion to size.
5. Batches repeat until six seconds before the close. A batch still waiting at that point is handed back, because everyone can see that moment coming.
6. The first Pyth price at or after the close settles the round. The program publishes the seed, and anyone can recompute every bell.

A lone trader still gets a price. The program has its own house, which values each share as a digital option from the live price, the time left and measured volatility, and quotes a cent either side at every bell.

## What MagicBlock does here

| Part | Used for | Without it |
| --- | --- | --- |
| Private Ephemeral Rollup | The book and every seat are accounts with an access list, held in a TDX enclave | Pending orders are public and get front-run |
| VRF | Picks a fresh seed for each round's bells | Someone chooses, or can predict, when a batch closes |
| Hydra cranks | A schedule on the rollup rings bells and settles rounds, about six checks a second | A server has to stay up, and can decide when to act |
| Pyth Lazer on the rollup | Strike, house quotes and settlement, about twenty updates a second | Slow prices, so the house is the one being sniped |
| Delegation | Seats move from Solana to the rollup and back, with their balance | Wallet prompts and fees on every order |

The book's access list is empty. An outsider asking for it gets `null`, and so do we. A sealed order's transaction comes back with no accounts and no instructions.

## Layout

```
programs/uncross/     the Anchor program
  src/engine.rs       clearing price and allocation, pure functions
  src/pricing.rs      fair value and the house's quotes, integer maths
  src/round.rs        the life of a round: open, ring, lock, settle
  src/ix/             instruction handlers
app/                  the Next.js site
  lib/uncross/        client: account decoders, instructions, bell checks
  lib/stage.ts        the live market, drawn on a canvas
tests/                the compiled program in LiteSVM, and the simulation
scripts/              setup, operations, practice bots, price recorder
```

## Run it

You need Node 22.18 or later.

```sh
npm install && npm --prefix app install
npm run test:svm                  # runs the compiled program, so build it first
npm --prefix app run dev          # the site, against the live devnet markets
```

Opening a seat from your own copy needs a funded devnet key in `app/.env.local`. See [`app/.env.example`](app/.env.example).

To build the program you need Rust and the Solana tools:

```sh
npm run build:program
npm run test:program              # unit tests and fuzzing
```

`npm run setup` creates your own exchange. Change the program id first.

## Tests

- **Program logic**: 23 Rust tests. One checks the clearing price against brute force on 200,000 random books. Another trades 120,000 random steps and checks after each that the vault covers every claim.
- **Compiled program**: 10 LiteSVM tests on the exact binary that's deployed, covering full rounds, authorisation, forged randomness, fake price feeds and 96 traders in one batch.
- **Client**: the TypeScript copy of the engine is held to the program's answers, and the account decoders to Anchor's.

A bell with 96 traders costs 48,200 compute units. An order costs 19,600.

## Business model

- **Fee.** 1% of what a filled order costs. Orders that don't fill are free.
- **House.** It earns the spread. Today we fund it. Next, outside depositors do, and share the result.
- **Other venues.** Any app can list a short market on the same auction and keep part of the fee.

## Limits

- It runs on devnet with test money. Real money needs an audit, and a licence wherever event contracts are regulated.
- Privacy rests on Intel TDX and on MagicBlock running it honestly.
- We hold the program's upgrade key.
- A market holds 96 traders at once.
- We run the house and six practice bots, so batches aren't empty. The bots use the same instructions as everyone else and see only public prices. [`scripts/bots.ts`](scripts/bots.ts) is all of their code.
- The browser checks bells against the published seed. It doesn't check the VRF proof itself.

## Licence

MIT
