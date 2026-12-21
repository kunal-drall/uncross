//! What the house thinks an UP share is worth, computed at the bell from the live oracle price.
//!
//! The house never leaves a quote resting. It prices itself in the same instruction that clears the
//! batch, so there is no stale quote for a faster trader to hit. Integer arithmetic throughout.

/// Returns are measured in billionths.
const BILLION: i128 = 1_000_000_000;

/// Normal CDF at z = 0.0, 0.1, … 3.0, in hundredths of a percent.
const PHI: [u32; 31] = [
    5000, 5398, 5793, 6179, 6554, 6915, 7257, 7580, 7881, 8159, 8413, 8643, 8849, 9032, 9192, 9332,
    9452, 9554, 9641, 9713, 9772, 9821, 9861, 9893, 9918, 9938, 9953, 9965, 9974, 9981, 9987,
];

pub const RUNGS: usize = 4;
pub type Ladder = [(u8, u32); RUNGS];

pub fn isqrt(n: u128) -> u128 {
    if n < 2 {
        return n;
    }
    let mut x = 1u128 << ((128 - n.leading_zeros()).div_ceil(2));
    loop {
        let y = (x + n / x) >> 1;
        if y >= x {
            return x;
        }
        x = y;
    }
}

/// Normal CDF in hundredths of a percent, for z in thousandths.
fn phi(z_milli: i128) -> u32 {
    let z = z_milli.unsigned_abs().min(2_999) as usize;
    let (step, rest) = (z / 100, (z % 100) as u32);
    let upper = PHI[step] + (PHI[step + 1] - PHI[step]) * rest / 100;
    if z_milli >= 0 {
        upper
    } else {
        10_000 - upper
    }
}

/// Chance, in cents, that the price finishes at or above the strike.
///
/// `var_per_sec` is the variance of one second's return, in billionths squared.
pub fn fair_cents(price: i64, strike: i64, var_per_sec: u64, ms_left: i64) -> u8 {
    if strike <= 0 || price <= 0 {
        return 50;
    }
    if ms_left <= 0 {
        return if price >= strike { 99 } else { 1 };
    }
    let distance = (price as i128 - strike as i128) * BILLION / strike as i128;
    let spread = isqrt(var_per_sec as u128 * ms_left as u128 / 1_000).max(1) as i128;
    ((phi(distance * 1_000 / spread) + 50) / 100).clamp(1, 99) as u8
}

/// Exponentially weighted variance, fed one oracle move at a time.
pub fn update_variance(var: u64, from: i64, to: i64, ms: i64, floor: u64, ceil: u64) -> u64 {
    if from <= 0 || ms <= 0 {
        return var.clamp(floor, ceil);
    }
    let r = (to as i128 - from as i128) * BILLION / from as i128;
    let sample = ((r * r) as u128 * 1_000 / ms as u128).min(ceil as u128 * 16) as i128;
    let next = var as i128 + (sample - var as i128) / 32;
    (next.max(0) as u64).clamp(floor, ceil)
}

pub struct HouseState {
    pub cash: u64,
    pub up: u32,
    pub down: u32,
    /// Most shares the house will hold on one side in a round.
    pub max_position: u32,
    pub half_spread: u8,
}

/// The house's bids for both sides. It leans its price against whatever it already holds, stops
/// buying a side once full, and never bids more than it can pay for.
pub fn house_ladders(fair: u8, house: &HouseState, unit: u64) -> (Ladder, Ladder) {
    const MAX_LEAN: i64 = 12;
    let cap = house.max_position.max(1) as i64;
    let net = house.up as i64 - house.down as i64;
    let lean = (net * MAX_LEAN / cap).clamp(-MAX_LEAN, MAX_LEAN);
    let mid = (fair as i64 - lean).clamp(1, 99);
    let hs = house.half_spread as i64;

    let rung = (house.max_position / RUNGS as u32 / 2).max(1);
    let mut cash = house.cash;
    let mut ladder = |top: i64, held: u32| -> Ladder {
        let mut room = house.max_position.saturating_sub(held);
        let mut out = [(0u8, 0u32); RUNGS];
        for (k, slot) in out.iter_mut().enumerate() {
            let limit = top - k as i64;
            if !(1..=98).contains(&limit) {
                continue;
            }
            let affordable = (cash / 2 / (limit as u64 * unit)).min(u32::MAX as u64) as u32;
            let qty = rung.min(room).min(affordable);
            if qty == 0 {
                continue;
            }
            cash -= qty as u64 * limit as u64 * unit;
            room -= qty;
            *slot = (limit as u8, qty);
        }
        out
    };
    (ladder(mid - hs, house.up), ladder(100 - mid - hs, house.down))
}

#[cfg(test)]
mod tests {
    use super::*;

    // About 0.8 bps per root second, close to SOL on an ordinary day.
    const VAR: u64 = 80_000 * 80_000;

    fn house() -> HouseState {
        HouseState { cash: 1_000_000_000_000, up: 0, down: 0, max_position: 4_000, half_spread: 1 }
    }

    #[test]
    fn square_roots_are_exact() {
        for n in 0..5_000u128 {
            let r = isqrt(n);
            assert!(r * r <= n && (r + 1) * (r + 1) > n, "{n}");
        }
        assert_eq!(isqrt(u64::MAX as u128 * u64::MAX as u128), u64::MAX as u128);
    }

    #[test]
    fn fair_value_behaves_like_a_digital_option() {
        assert_eq!(fair_cents(100_000, 100_000, VAR, 60_000), 50);
        let near = fair_cents(100_030, 100_000, VAR, 60_000);
        let late = fair_cents(100_030, 100_000, VAR, 5_000);
        assert!(near > 60 && late > near, "certainty grows as time runs out: {near} {late}");
        let below = fair_cents(99_970, 100_000, VAR, 60_000);
        assert!((near + below).abs_diff(100) <= 1, "both sides add up to a dollar");
        assert_eq!(fair_cents(100_001, 100_000, VAR, 0), 99);
        assert_eq!(fair_cents(99_999, 100_000, VAR, 0), 1);
    }

    #[test]
    fn variance_tracks_the_market_and_stays_in_bounds() {
        let (floor, ceil) = (1_000_000, VAR * 100);
        let mut quiet = VAR;
        let mut wild = VAR;
        for i in 0..400i64 {
            quiet = update_variance(quiet, 100_000_000, 100_000_100, 1_000, floor, ceil);
            let to = if i % 2 == 0 { 100_050_000 } else { 99_950_000 };
            wild = update_variance(wild, 100_000_000, to, 1_000, floor, ceil);
        }
        assert!(quiet < VAR && quiet >= floor);
        assert!(wild > VAR && wild <= ceil);
    }

    #[test]
    fn the_house_never_crosses_itself() {
        for fair in 1..=99u8 {
            for up in (0..=4_000).step_by(500) {
                let (u, d) = house_ladders(fair, &HouseState { up, ..house() }, 10_000);
                let best = |l: &Ladder| l.iter().filter(|r| r.1 > 0).map(|r| r.0).max().unwrap_or(0);
                assert!(best(&u) + best(&d) < 100, "fair {fair} up {up}");
            }
        }
    }

    #[test]
    fn a_long_house_bids_less_and_stops_when_full() {
        let flat = house_ladders(50, &house(), 10_000).0;
        let long = house_ladders(50, &HouseState { up: 2_000, ..house() }, 10_000).0;
        let full = house_ladders(50, &HouseState { up: 4_000, ..house() }, 10_000).0;
        assert!(long[0].0 < flat[0].0);
        assert_eq!(full.iter().map(|r| r.1).sum::<u32>(), 0);
    }

    #[test]
    fn a_poor_house_only_bids_what_it_can_pay() {
        for cash in [0u64, 9_999, 250_000, 5_000_000] {
            let (u, d) = house_ladders(50, &HouseState { cash, ..house() }, 10_000);
            let cost: u64 = u.iter().chain(&d).map(|(l, q)| *l as u64 * *q as u64 * 10_000).sum();
            assert!(cost <= cash);
        }
    }
}
