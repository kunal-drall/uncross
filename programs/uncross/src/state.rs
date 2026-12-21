use anchor_lang::prelude::*;

pub const EXCHANGE_SEED: &[u8] = b"exchange";
pub const MARKET_SEED: &[u8] = b"market";
pub const BOOK_SEED: &[u8] = b"book";
pub const SEAT_SEED: &[u8] = b"seat";

/// Balances use the collateral token's six decimals.
pub const CENT: u64 = 10_000;
pub const DOLLAR: u64 = 100 * CENT;

pub const MAX_MARKETS: usize = 3;
pub const MAX_ENTRIES: usize = 96;
pub const MAX_ORDER: u32 = 100_000;
pub const TAPE: usize = 64;
pub const HISTORY: usize = 24;

pub const UP: u8 = 0;
pub const DOWN: u8 = 1;

pub mod phase {
    pub const IDLE: u8 = 0;
    pub const OPEN: u8 = 1;
    pub const LOCKED: u8 = 2;
}

pub mod outcome {
    pub const UP: u8 = 1;
    pub const DOWN: u8 = 2;
    pub const VOID: u8 = 3;
}

/// Lives on Solana and never moves to the rollup. Holds authority over the vault.
#[account]
#[derive(InitSpace)]
pub struct Exchange {
    pub admin: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    /// Test money granted to a new seat. Zero switches every faucet off.
    pub faucet: u64,
    pub bump: u8,
}

/// One trader's account. On the rollup only its owner and session key can read it.
#[account]
#[derive(InitSpace)]
pub struct Seat {
    pub owner: Pubkey,
    /// A key held by the browser that may trade but never withdraw.
    pub session: Pubkey,
    pub session_expires: i64,
    pub balance: u64,
    /// Everything ever credited from the vault, so profit can be shown.
    pub deposited: u64,
    /// One bit per market that still holds money or shares for this seat.
    pub open_mask: u8,
    pub sealed: bool,
    pub bump: u8,
    pub views: [View; MAX_MARKETS],
}

/// The trader's own copy of their line in the private book.
#[derive(AnchorSerialize, AnchorDeserialize, InitSpace, Clone, Copy, Default)]
pub struct View {
    pub spent: i64,
    pub pnl: i64,
    pub pnl_round: u32,
    pub up: u32,
    pub down: u32,
    pub order_qty: u32,
    pub order_limit: u8,
    pub order_side: u8,
    pub fill_side: u8,
    pub fill_price: u8,
    pub fill_limit: u8,
    pub fill_qty: u32,
    pub fill_asked: u32,
    pub fill_serial: u32,
}

/// Public. Everything here is safe to show the world, including the seed of a finished round.
#[account(zero_copy)]
#[repr(C)]
pub struct Market {
    pub admin: Pubkey,
    pub book: Pubkey,
    pub oracle: Pubkey,
    pub symbol: [u8; 8],
    pub params: Params,

    pub open_ts: i64,
    pub lock_ts: i64,
    pub close_ts: i64,
    /// Earliest start of the next round.
    pub next_ts: i64,
    pub strike: i64,
    pub batch_open_slot: u64,
    pub volume: u64,
    pub fees: u64,
    pub house_equity: u64,

    pub round: u32,
    /// Counts every bell this market has ever rung.
    pub serial: u32,
    pub round_volume: u32,
    pub open_interest: u32,
    /// Sealed orders waiting for the bell. The count is public; nothing else is.
    pub sealed_orders: u32,
    pub batch: u16,
    pub tape_len: u16,
    pub history_len: u16,
    pub phase: u8,
    pub last_price: u8,
    pub id: u8,
    pub bump: u8,
    pub halted: u8,
    pub _pad: [u8; 1],

    pub tape: [Clear; TAPE],
    pub history: [Round; HISTORY],
    /// Shares at each limit in the most recent batch, published after it cleared.
    pub depth_up: [u32; 100],
    pub depth_down: [u32; 100],
}

// Passed as an argument and stored in the market, with the same bytes in both places.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, bytemuck::Pod, bytemuck::Zeroable)]
#[repr(C)]
pub struct Params {
    pub var_floor: u64,
    pub var_ceil: u64,
    /// A bell rings `min_slots + random(jitter_slots)` after its batch opens.
    pub min_slots: u32,
    pub jitter_slots: u32,
    pub round_secs: u32,
    /// Trading stops this long before the close.
    pub lock_secs: u32,
    pub rest_secs: u32,
    pub house_max: u32,
    pub fee_bps: u16,
    pub half_spread: u8,
    pub _pad: [u8; 5],
}

/// One bell.
#[zero_copy]
#[repr(C)]
pub struct Clear {
    pub open_slot: u64,
    /// The secret slot, published only after it has passed.
    pub bell_slot: u64,
    pub clear_slot: u64,
    pub ts: i64,
    pub oracle: i64,
    pub round: u32,
    pub serial: u32,
    pub volume: u32,
    pub batch: u16,
    pub orders: u16,
    pub price: u8,
    pub fair: u8,
    /// The lock came before the bell, so this batch was handed back without trading.
    pub at_lock: u8,
    pub _pad: [u8; 5],
}

/// One finished round. `seed` lets anyone recompute every bell in it.
#[zero_copy]
#[repr(C)]
pub struct Round {
    pub seed: [u8; 32],
    pub strike: i64,
    pub close: i64,
    pub close_ts: i64,
    pub round: u32,
    pub volume: u32,
    pub batches: u16,
    pub outcome: u8,
    pub last_price: u8,
    pub _pad: [u8; 4],
}

/// Private, with nobody on its access list. Only the program, running inside the enclave, reads it.
#[account(zero_copy)]
#[repr(C)]
pub struct Book {
    pub market: Pubkey,
    /// Decides when bells ring this round. Published when the round ends.
    pub seed: [u8; 32],
    pub next_seed: [u8; 32],
    pub bell_slot: u64,
    pub house_cash: u64,
    /// Test money for traders who run out.
    pub reserve: u64,
    pub fees: u64,
    pub total_in: u64,
    pub total_out: u64,
    pub variance: u64,
    pub sample: i64,
    pub sample_ms: i64,
    pub vrf_nonce: u64,
    pub vrf_since: i64,
    pub house_up: u32,
    pub house_down: u32,
    pub next_ready: u8,
    pub vrf_pending: u8,
    pub sealed: u8,
    pub id: u8,
    pub bump: u8,
    pub _pad: [u8; 3],
    pub entries: [Entry; MAX_ENTRIES],
}

#[zero_copy]
#[repr(C)]
pub struct Entry {
    pub seat: Pubkey,
    /// Free money waiting to go back to the seat.
    pub credit: u64,
    /// Money held for the sealed order.
    pub lock: u64,
    /// Net cost of the current position. Negative once more has come back than went in.
    pub spent: i64,
    pub pnl: i64,
    pub pnl_round: u32,
    pub up: u32,
    pub down: u32,
    pub order_qty: u32,
    pub fill_qty: u32,
    pub fill_asked: u32,
    pub fill_serial: u32,
    pub order_limit: u8,
    pub order_side: u8,
    pub fill_side: u8,
    pub fill_price: u8,
    pub fill_limit: u8,
    pub _pad: [u8; 7],
}

impl Entry {
    pub fn is_free(&self) -> bool {
        self.seat == Pubkey::default()
    }

    /// Nothing left that belongs to the trader.
    pub fn is_settled(&self) -> bool {
        self.credit == 0 && self.lock == 0 && self.order_qty == 0 && self.up == 0 && self.down == 0
    }

    pub fn view(&self) -> View {
        View {
            spent: self.spent,
            pnl: self.pnl,
            pnl_round: self.pnl_round,
            up: self.up,
            down: self.down,
            order_qty: self.order_qty,
            order_limit: self.order_limit,
            order_side: self.order_side,
            fill_side: self.fill_side,
            fill_price: self.fill_price,
            fill_limit: self.fill_limit,
            fill_qty: self.fill_qty,
            fill_asked: self.fill_asked,
            fill_serial: self.fill_serial,
        }
    }
}

// The rollup can only write back accounts up to 10 KiB.
const _: () = assert!(core::mem::size_of::<Book>() + 8 <= 10_240);
const _: () = assert!(core::mem::size_of::<Market>() + 8 <= 10_240);
