//! The life of a round: open, ring bells, lock, settle. Pure state transitions on the two accounts;
//! the instruction handlers only load accounts, read the clock and price, and call in here.

use crate::engine::{self, Allocation, Cross};
use crate::error::UncrossError;
use crate::oracle::Tick;
use crate::pricing::{self, HouseState};
use crate::state::*;
use anchor_lang::prelude::*;
use solana_sha256_hasher::hashv;

/// The house stays out of a batch if its price is older than this.
const HOUSE_MAX_AGE_MS: i64 = 3_000;
/// How far apart the prices used to measure volatility are.
const SAMPLE_MS: i64 = 5_000;
/// A round is voided if no price arrives this long after it closes.
const VOID_AFTER_SECS: i64 = 20;

#[derive(Clone, Copy)]
pub struct Now {
    pub slot: u64,
    pub ts: i64,
}

/// When a batch's bell rings, counted in slots from when the batch opened.
pub fn bell_delay(seed: &[u8; 32], round: u32, batch: u16, params: &Params) -> u64 {
    let h = hashv(&[seed, &round.to_le_bytes(), &batch.to_le_bytes()]).to_bytes();
    let roll = u64::from_le_bytes(h[..8].try_into().unwrap());
    params.min_slots as u64 + roll % params.jitter_slots.max(1) as u64
}

impl Book {
    pub fn find(&self, seat: &Pubkey) -> Option<usize> {
        self.entries.iter().position(|e| e.seat == *seat)
    }

    pub fn find_or_add(&mut self, seat: &Pubkey) -> Result<usize> {
        if let Some(i) = self.find(seat) {
            return Ok(i);
        }
        let i = self
            .entries
            .iter()
            .position(|e| e.is_free())
            .ok_or(UncrossError::BookFull)?;
        self.entries[i] = bytemuck::Zeroable::zeroed();
        self.entries[i].seat = *seat;
        Ok(i)
    }

    /// Every dollar that came in is still here, already went out, or backs a pair of shares.
    pub fn check_solvent(&self) -> Result<()> {
        let (mut held, mut ups, mut downs) = (0u128, self.house_up as u64, self.house_down as u64);
        for e in self.entries.iter() {
            held += e.credit as u128 + e.lock as u128;
            ups += e.up as u64;
            downs += e.down as u64;
        }
        held += self.house_cash as u128 + self.reserve as u128 + self.fees as u128;
        held += ups as u128 * DOLLAR as u128;
        require!(
            ups == downs && held + self.total_out as u128 == self.total_in as u128,
            UncrossError::Insolvent
        );
        Ok(())
    }

    fn observe(&mut self, tick: &Tick, params: &Params) {
        // One-second moves understate how far a price drifts in a minute, so sample more slowly.
        if tick.ms - self.sample_ms < SAMPLE_MS {
            return;
        }
        // After a gap the old sample says nothing about current volatility.
        if tick.ms - self.sample_ms < SAMPLE_MS * 4 {
            self.variance = pricing::update_variance(
                self.variance,
                self.sample,
                tick.price,
                tick.ms - self.sample_ms,
                params.var_floor,
                params.var_ceil,
            );
        }
        self.sample = tick.price;
        self.sample_ms = tick.ms;
    }
}

/// What a tick decided to do. The handler uses it to know when to ask for randomness.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    Waiting,
    Opened,
    Cleared,
    Settled,
}

pub fn advance(m: &mut Market, b: &mut Book, now: Now, tick: &Tick) -> Result<Step> {
    b.observe(tick, &{ m.params });
    match m.phase {
        phase::IDLE => {
            let fresh = (now.ts - tick.ts).abs() <= 2;
            if m.halted == 0 && b.sealed == 1 && b.next_ready == 1 && fresh && now.ts >= m.next_ts {
                open(m, b, now, tick);
                return Ok(Step::Opened);
            }
        }
        phase::OPEN => {
            if now.ts >= m.lock_ts {
                // The lock is a moment everyone can see coming, so nothing may trade at it. A batch
                // whose bell hasn't rung by now is handed back untouched.
                clear(m, b, now, tick, true)?;
                m.phase = phase::LOCKED;
                return Ok(Step::Cleared);
            }
            if now.slot >= b.bell_slot {
                clear(m, b, now, tick, false)?;
                start_batch(m, b, now);
                return Ok(Step::Cleared);
            }
        }
        _ => {
            // The first price published at or after the close decides the round.
            if tick.ts >= m.close_ts {
                let result = if tick.price >= m.strike { outcome::UP } else { outcome::DOWN };
                settle(m, b, now, tick.price, result)?;
                return Ok(Step::Settled);
            }
            if now.ts >= m.close_ts + VOID_AFTER_SECS {
                settle(m, b, now, tick.price, outcome::VOID)?;
                return Ok(Step::Settled);
            }
        }
    }
    Ok(Step::Waiting)
}

/// Nothing is trading and no trader is owed anything.
pub fn advance_is_idle(m: &Market, b: &Book) -> bool {
    m.phase == phase::IDLE && b.entries.iter().all(|e| e.is_free() || e.is_settled())
}

fn open(m: &mut Market, b: &mut Book, now: Now, tick: &Tick) {
    b.seed = b.next_seed;
    b.next_seed = [0; 32];
    b.next_ready = 0;

    m.round += 1;
    m.batch = 0;
    m.round_volume = 0;
    m.strike = tick.price;
    m.open_ts = now.ts;
    m.close_ts = now.ts + m.params.round_secs as i64;
    m.lock_ts = m.close_ts - m.params.lock_secs as i64;
    m.last_price = 50;
    m.phase = phase::OPEN;

    // Lines that were paid out and have been empty for a round make room for others.
    for e in b.entries.iter_mut() {
        if !e.is_free() && e.is_settled() && e.pnl_round + 1 < m.round {
            *e = bytemuck::Zeroable::zeroed();
        }
    }
    start_batch(m, b, now);
}

fn start_batch(m: &mut Market, b: &mut Book, now: Now) {
    m.batch += 1;
    m.batch_open_slot = now.slot;
    m.sealed_orders = 0;
    b.bell_slot = now.slot + bell_delay(&b.seed, m.round, m.batch, &m.params);
}

/// Rings the bell: opens every sealed order at once and trades them all at one price. At the lock it
/// only returns the orders, and publishes nothing about them but their number.
fn clear(m: &mut Market, b: &mut Book, now: Now, tick: &Tick, at_lock: bool) -> Result<()> {
    m.depth_up = [0; 100];
    m.depth_down = [0; 100];
    let mut orders = 0u16;
    for e in b.entries.iter().filter(|e| e.order_qty > 0) {
        orders += 1;
        if !at_lock {
            let side = if e.order_side == UP { &mut m.depth_up } else { &mut m.depth_down };
            side[e.order_limit as usize] += e.order_qty;
        }
    }

    let ms_left = m.close_ts * 1_000 - tick.ms;
    let fair = pricing::fair_cents(tick.price, m.strike, b.variance, ms_left);
    let quoting = now.ts * 1_000 - tick.ms <= HOUSE_MAX_AGE_MS;
    let (house_up, house_down) = if quoting && orders > 0 && !at_lock {
        let house = HouseState {
            cash: b.house_cash,
            up: b.house_up,
            down: b.house_down,
            max_position: m.params.house_max,
            half_spread: m.params.half_spread,
        };
        pricing::house_ladders(fair, &house, CENT)
    } else {
        Default::default()
    };
    for (limit, qty) in house_up {
        m.depth_up[limit as usize] += qty;
    }
    for (limit, qty) in house_down {
        m.depth_down[limit as usize] += qty;
    }
    // Level zero only ever collects empty rungs.
    m.depth_up[0] = 0;
    m.depth_down[0] = 0;

    let cross = engine::find_cross(&m.depth_up, &m.depth_down, fair);
    m.serial += 1;
    if let Some(cross) = cross {
        let up = engine::allocate(&m.depth_up, &house_up, cross.price, cross.volume);
        let down = engine::allocate(&m.depth_down, &house_down, 100 - cross.price, cross.volume);
        fill_side(b, UP, &up, cross, m)?;
        fill_side(b, DOWN, &down, cross, m)?;
        fill_house(b, up.house, down.house, cross.price)?;
        m.last_price = cross.price;
        m.volume += cross.volume as u64;
        m.round_volume += cross.volume;
    } else {
        m.last_price = fair;
    }
    release_unfilled(b, m.serial);

    m.open_interest = b.house_up + b.entries.iter().map(|e| e.up).sum::<u32>();
    m.fees = b.fees;
    let i = m.tape_len as usize % TAPE;
    m.tape[i] = Clear {
        open_slot: m.batch_open_slot,
        bell_slot: b.bell_slot,
        clear_slot: now.slot,
        ts: now.ts,
        oracle: tick.price,
        round: m.round,
        serial: m.serial,
        volume: cross.map_or(0, |c| c.volume),
        batch: m.batch,
        orders,
        price: m.last_price,
        fair,
        at_lock: at_lock as u8,
        _pad: [0; 5],
    };
    // Wraps at a multiple of the tape's length, so the write position stays right forever.
    m.tape_len = if m.tape_len as usize + 1 >= TAPE * 512 { TAPE as u16 } else { m.tape_len + 1 };
    m.sealed_orders = 0;
    b.check_solvent()
}

fn fee_on(cost: u64, bps: u16) -> u64 {
    cost * bps as u64 / 10_000
}

/// Money an order must bring: its worst-case price plus the fee. Shares that only close an existing
/// position need nothing, because each one releases a dollar.
pub fn required_lock(qty: u32, limit: u8, opposite: u32, fee_bps: u16) -> u64 {
    let opening = qty.saturating_sub(opposite) as u64;
    let cost = opening * limit as u64 * CENT;
    // Rounded up, so a fill at the limit is always covered.
    cost + (cost * fee_bps as u64).div_ceil(10_000)
}

fn fill_side(b: &mut Book, side: u8, a: &Allocation, cross: Cross, m: &Market) -> Result<()> {
    let price = if side == UP { cross.price } else { 100 - cross.price };
    let mut short = cross.volume - a.house;
    let mut fills = [0u32; MAX_ENTRIES];
    let mut marginal = 0usize;
    for (i, e) in b.entries.iter().enumerate() {
        if e.order_qty == 0 || e.order_side != side {
            continue;
        }
        fills[i] = a.fill(e.order_limit, e.order_qty);
        short -= fills[i];
        marginal += a.is_marginal(e.order_limit) as usize;
    }

    // Pro rata leaves a few single shares over. Giving them to whoever came first would reward
    // speed, so the round's random seed picks where handing them out begins.
    if short > 0 && marginal > 0 {
        let h = hashv(&[&b.seed, b"leftover", &m.serial.to_le_bytes(), &[side]]).to_bytes();
        let start = u32::from_le_bytes(h[..4].try_into().unwrap()) as usize % MAX_ENTRIES;
        for k in 0..MAX_ENTRIES {
            let i = (start + k) % MAX_ENTRIES;
            let e = &b.entries[i];
            let eligible = e.order_side == side && a.is_marginal(e.order_limit);
            if short > 0 && eligible && fills[i] < e.order_qty {
                fills[i] += 1;
                short -= 1;
            }
        }
    }
    require!(short == 0, UncrossError::Insolvent);

    for (i, qty) in fills.into_iter().enumerate().filter(|(_, q)| *q > 0) {
        let e = &mut b.entries[i];
        let cost = qty as u64 * price as u64 * CENT;
        let fee = fee_on(cost, m.params.fee_bps);
        let (mine, other) = if side == UP { (&mut e.up, &mut e.down) } else { (&mut e.down, &mut e.up) };
        *mine += qty;
        // A share of each side is worth exactly a dollar, so pairs turn straight back into cash.
        let pairs = (*mine).min(*other);
        *mine -= pairs;
        *other -= pairs;
        let back = pairs as u64 * DOLLAR;

        e.credit = (e.credit + e.lock + back)
            .checked_sub(cost + fee)
            .ok_or(UncrossError::Insolvent)?;
        e.lock = 0;
        e.spent += (cost + fee) as i64 - back as i64;
        e.fill_qty = qty;
        e.fill_asked = e.order_qty;
        e.fill_side = side;
        e.fill_price = price;
        e.fill_limit = e.order_limit;
        e.fill_serial = m.serial;
        e.order_qty = 0;
        b.fees += fee;
    }
    Ok(())
}

fn fill_house(b: &mut Book, up: u32, down: u32, price: u8) -> Result<()> {
    let cost = (up as u64 * price as u64 + down as u64 * (100 - price) as u64) * CENT;
    b.house_up += up;
    b.house_down += down;
    let pairs = b.house_up.min(b.house_down);
    b.house_up -= pairs;
    b.house_down -= pairs;
    b.house_cash = (b.house_cash + pairs as u64 * DOLLAR)
        .checked_sub(cost)
        .ok_or(UncrossError::Insolvent)?;
    Ok(())
}

/// Orders live for one bell. Whatever did not trade gives its money back.
fn release_unfilled(b: &mut Book, serial: u32) {
    for e in b.entries.iter_mut().filter(|e| e.order_qty > 0) {
        e.credit += e.lock;
        e.lock = 0;
        e.fill_qty = 0;
        e.fill_price = 0;
        e.fill_asked = e.order_qty;
        e.fill_side = e.order_side;
        e.fill_limit = e.order_limit;
        e.fill_serial = serial;
        e.order_qty = 0;
    }
}

fn settle(m: &mut Market, b: &mut Book, now: Now, close: i64, result: u8) -> Result<()> {
    // A void round redeems at the last traded price, which always adds up to a dollar a pair.
    let (up_cents, down_cents) = match result {
        outcome::UP => (100, 0),
        outcome::DOWN => (0, 100),
        _ => (m.last_price as u64, 100 - m.last_price as u64),
    };
    let pay = |up: u32, down: u32| (up as u64 * up_cents + down as u64 * down_cents) * CENT;

    for e in b.entries.iter_mut().filter(|e| !e.is_free()) {
        if e.up == 0 && e.down == 0 && e.spent == 0 {
            continue;
        }
        let payout = pay(e.up, e.down);
        e.credit += payout;
        e.pnl = payout as i64 - e.spent;
        e.pnl_round = m.round;
        e.spent = 0;
        e.up = 0;
        e.down = 0;
    }
    b.house_cash += pay(b.house_up, b.house_down);
    b.house_up = 0;
    b.house_down = 0;
    b.check_solvent()?;

    let i = m.history_len as usize % HISTORY;
    m.history[i] = Round {
        seed: b.seed,
        strike: m.strike,
        close,
        close_ts: m.close_ts,
        round: m.round,
        volume: m.round_volume,
        batches: m.batch,
        outcome: result,
        last_price: m.last_price,
        _pad: [0; 4],
    };
    m.history_len = if m.history_len as usize + 1 >= HISTORY * 1_024 { HISTORY as u16 } else { m.history_len + 1 };
    m.house_equity = b.house_cash;
    m.open_interest = 0;
    m.next_ts = now.ts + m.params.rest_secs as i64;
    m.phase = phase::IDLE;
    b.seed = [0; 32];
    b.bell_slot = 0;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytemuck::Zeroable;

    struct Rng(u64);
    impl Rng {
        fn below(&mut self, n: u64) -> u64 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            self.0 % n
        }
    }

    const PX: i64 = 5_757_239_031;

    fn world() -> (Box<Market>, Box<Book>) {
        let (mut m, mut b) = (Box::new(Market::zeroed()), Box::new(Book::zeroed()));
        m.params = Params {
            var_floor: 3_600_000_000,
            var_ceil: 1_000_000_000_000,
            min_slots: 200,
            jitter_slots: 200,
            round_secs: 60,
            lock_secs: 6,
            rest_secs: 8,
            house_max: 4_000,
            fee_bps: 100,
            half_spread: 1,
            _pad: [0; 5],
        };
        b.variance = 6_400_000_000;
        b.house_cash = 50_000 * DOLLAR;
        b.total_in = b.house_cash;
        b.sealed = 1;
        b.next_ready = 1;
        b.next_seed = [7; 32];
        (m, b)
    }

    fn at(ts: i64, slot: u64) -> Now {
        Now { ts, slot }
    }

    fn px(price: i64, ts: i64) -> Tick {
        Tick { price, ts, ms: ts * 1_000 }
    }

    fn order(m: &Market, b: &mut Book, who: u8, side: u8, limit: u8, qty: u32) {
        let i = b.find_or_add(&Pubkey::new_from_array([who; 32])).unwrap();
        let e = &mut b.entries[i];
        e.credit += e.lock;
        let opposite = if side == UP { e.down } else { e.up };
        let need = required_lock(qty, limit, opposite, m.params.fee_bps);
        // The seat brings whatever the line does not already hold.
        let bring = need.saturating_sub(e.credit);
        e.credit += bring;
        e.credit -= need;
        e.lock = need;
        e.order_qty = qty;
        e.order_limit = limit;
        e.order_side = side;
        b.total_in += bring;
    }

    #[test]
    fn bells_are_random_inside_their_window_and_can_be_recomputed() {
        let (m, _) = world();
        let delays: Vec<u64> = (1..=40).map(|i| bell_delay(&[9; 32], 3, i, &m.params)).collect();
        assert!(delays.iter().all(|d| (200..400).contains(d)));
        let mut unique = delays.clone();
        unique.sort();
        unique.dedup();
        assert!(unique.len() > 30, "delays should not repeat");
        assert_eq!(delays[4], bell_delay(&[9; 32], 3, 5, &m.params));
        assert_ne!(delays[4], bell_delay(&[8; 32], 3, 5, &m.params));
    }

    #[test]
    fn everyone_in_a_batch_pays_the_same_price() {
        let (mut m, mut b) = world();
        advance(&mut m, &mut b, at(100, 1_000), &px(PX, 100)).unwrap();
        order(&m, &mut b, 1, UP, 70, 40);
        order(&m, &mut b, 2, UP, 58, 40);
        order(&m, &mut b, 3, UP, 90, 40);
        let bell = b.bell_slot;
        assert_eq!(advance(&mut m, &mut b, at(102, bell - 1), &px(PX, 102)).unwrap(), Step::Waiting);
        assert_eq!(advance(&mut m, &mut b, at(103, bell), &px(PX, 103)).unwrap(), Step::Cleared);
        let prices: Vec<u8> = b.entries[..3].iter().map(|e| e.fill_price).collect();
        assert!(prices.iter().all(|p| *p == prices[0] && *p <= 58), "{prices:?}");
        assert!(b.entries[..3].iter().all(|e| e.up == 40));
    }

    #[test]
    fn nothing_trades_at_the_lock_because_everyone_can_see_it_coming() {
        let (mut m, mut b) = world();
        advance(&mut m, &mut b, at(100, 1_000), &px(PX, 100)).unwrap();
        order(&m, &mut b, 1, UP, 99, 10);
        order(&m, &mut b, 2, DOWN, 99, 10);
        let held = b.entries[0].lock;
        // The lock arrives one slot before the bell would have.
        let s = b.bell_slot - 1;
        advance(&mut m, &mut b, at(154, s), &px(PX, 154)).unwrap();
        assert_eq!(m.phase, phase::LOCKED);
        assert_eq!((m.volume, m.tape[0].orders, m.tape[0].at_lock), (0, 2, 1));
        assert_eq!((b.entries[0].credit, b.entries[0].lock, b.entries[0].up), (held, 0, 0));
        assert!(m.depth_up.iter().chain(m.depth_down.iter()).all(|q| *q == 0), "unfilled limits stay private");
    }

    #[test]
    fn closing_a_position_needs_no_new_money() {
        let (mut m, mut b) = world();
        advance(&mut m, &mut b, at(100, 1_000), &px(PX, 100)).unwrap();
        order(&m, &mut b, 1, UP, 99, 100);
        let s = b.bell_slot;
        advance(&mut m, &mut b, at(103, s), &px(PX, 103)).unwrap();
        assert_eq!(b.entries[0].up, 100);
        // The trader takes their change home, so only the shares are left.
        b.total_out += b.entries[0].credit;
        b.entries[0].credit = 0;
        let before = b.total_in;
        order(&m, &mut b, 1, DOWN, 99, 100);
        assert_eq!(b.total_in, before);
        let s = b.bell_slot;
        advance(&mut m, &mut b, at(106, s), &px(PX, 106)).unwrap();
        assert_eq!((b.entries[0].up, b.entries[0].down), (0, 0));
        assert!(b.entries[0].credit > 0);
    }

    #[test]
    fn a_round_settles_on_the_first_price_after_the_close() {
        let (mut m, mut b) = world();
        advance(&mut m, &mut b, at(100, 1_000), &px(PX, 100)).unwrap();
        order(&m, &mut b, 1, UP, 99, 10);
        let s = b.bell_slot;
        advance(&mut m, &mut b, at(103, s), &px(PX, 103)).unwrap();
        advance(&mut m, &mut b, at(154, 9_000), &px(PX, 154)).unwrap();
        assert_eq!(m.phase, phase::LOCKED);
        let (change, cost) = (b.entries[0].credit, b.entries[0].spent);
        assert_eq!(advance(&mut m, &mut b, at(161, 9_900), &px(PX + 5, 159)).unwrap(), Step::Waiting);
        assert_eq!(advance(&mut m, &mut b, at(161, 9_901), &px(PX + 5, 160)).unwrap(), Step::Settled);
        assert_eq!(b.entries[0].credit, change + 10 * DOLLAR, "ten winning shares pay ten dollars");
        assert_eq!(b.entries[0].pnl, 10 * DOLLAR as i64 - cost);
        assert_eq!(m.history[0].outcome, outcome::UP);
        assert_eq!(m.history[0].seed, [7; 32], "the seed is published once it is useless");
        assert_eq!(b.seed, [0; 32]);
        // No new round until fresh randomness arrives.
        assert_eq!(advance(&mut m, &mut b, at(200, 12_000), &px(PX, 200)).unwrap(), Step::Waiting);
    }

    #[test]
    fn a_dead_feed_voids_the_round_and_stays_solvent() {
        let (mut m, mut b) = world();
        advance(&mut m, &mut b, at(100, 1_000), &px(PX, 100)).unwrap();
        order(&m, &mut b, 1, UP, 99, 10);
        let s = b.bell_slot;
        advance(&mut m, &mut b, at(103, s), &px(PX, 103)).unwrap();
        for (ts, want) in [(154, Step::Cleared), (170, Step::Waiting), (180, Step::Settled)] {
            assert_eq!(advance(&mut m, &mut b, at(ts, 9_000), &px(PX, 110)).unwrap(), want);
        }
        assert_eq!(m.history[0].outcome, outcome::VOID);
    }

    #[test]
    fn the_house_does_not_quote_on_a_stale_price() {
        let (mut m, mut b) = world();
        advance(&mut m, &mut b, at(100, 1_000), &px(PX, 100)).unwrap();
        order(&m, &mut b, 1, UP, 99, 10);
        let s = b.bell_slot;
        advance(&mut m, &mut b, at(110, s), &px(PX, 104)).unwrap();
        assert_eq!((b.entries[0].up, b.house_down), (0, 0));
    }

    /// Hundreds of rounds of random orders, moves, withdrawals and dead feeds. Solvency is asserted
    /// inside every bell and settlement, so finishing at all is most of the proof.
    #[test]
    fn random_trading_never_loses_a_cent() {
        let (mut m, mut b) = world();
        let mut r = Rng(0xDEAD_BEEF_CAFE_F00D);
        let (mut ts, mut slot, mut price) = (100i64, 1_000u64, PX);
        let (mut bells, mut traded, mut voids) = (0, 0u64, 0);
        for step in 0..120_000u32 {
            slot += r.below(60);
            ts += (r.below(4) == 0) as i64;
            price += r.below(4_000_001) as i64 - 2_000_000;
            let dead = (step / 700) % 9 == 8;
            let quoted = if dead { ts - 30 } else { ts };
            if m.phase == phase::OPEN && r.below(3) == 0 {
                let (who, side) = (1 + r.below(120) as u8, r.below(2) as u8);
                if b.find(&Pubkey::new_from_array([who; 32])).is_some()
                    || b.entries.iter().any(|e| e.is_free())
                {
                    order(&m, &mut b, who, side, 1 + r.below(99) as u8, 1 + r.below(900) as u32);
                }
            }
            if b.next_ready == 0 && r.below(20) == 0 {
                b.next_ready = 1;
                b.next_seed = [r.below(256) as u8; 32];
            }
            if r.below(5) == 0 {
                let i = r.below(MAX_ENTRIES as u64) as usize;
                b.total_out += b.entries[i].credit;
                b.entries[i].credit = 0;
            }
            let before = m.volume;
            match advance(&mut m, &mut b, at(ts, slot), &px(price, quoted)).unwrap() {
                Step::Cleared => bells += 1,
                Step::Settled => {
                    let last = m.history[(m.history_len as usize - 1) % HISTORY];
                    voids += (last.outcome == outcome::VOID) as u32;
                }
                _ => {}
            }
            traded += m.volume - before;
        }
        assert!(m.round > 100 && bells > 1_000 && traded > 100_000 && voids > 0,
            "rounds {} bells {bells} traded {traded} voids {voids}", m.round);
        println!("{} rounds, {bells} bells, {traded} shares, {voids} voided", m.round);
    }
}
