//! The matching engine: a uniform-price call auction for a binary outcome.
//!
//! Prices are whole cents. An UP share bought at `p` and a DOWN share bought at `100 - p` together
//! cost exactly one dollar and redeem for exactly one dollar, so a trade never needs a seller: it
//! mints a pair. Two orders can trade when their limits add up to a dollar or more.
//!
//! Nothing here touches accounts, so the whole file is tested as ordinary Rust.

/// Limits index straight into a depth array. Index 0 is unused; valid limits are `1..=99`.
pub const LEVELS: usize = 100;
pub const MIN_LIMIT: u8 = 1;
pub const MAX_LIMIT: u8 = 99;

pub type Depth = [u32; LEVELS];

/// Where the two curves meet: every fill in the batch happens at `price`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cross {
    pub price: u8,
    pub volume: u32,
}

/// Finds the single price that trades the most shares.
///
/// Ties follow the order real opening auctions use: most volume, then smallest leftover imbalance,
/// then closest to the reference price.
pub fn find_cross(up: &Depth, down: &Depth, reference: u8) -> Option<Cross> {
    // `want_up` counts UP orders willing to pay `p` or more; `want_down` counts DOWN orders willing
    // to pay `100 - p` or more. As `p` rises the first only falls and the second only grows.
    let mut want_up: u64 = up[1..].iter().map(|q| *q as u64).sum();
    let mut want_down: u64 = 0;
    let mut best: Option<(u64, u64, u8, u8)> = None;

    for p in MIN_LIMIT..=MAX_LIMIT {
        want_down += down[100 - p as usize] as u64;
        let volume = want_up.min(want_down);
        if volume > 0 {
            let imbalance = want_up.abs_diff(want_down);
            let distance = p.abs_diff(reference);
            let better = match best {
                None => true,
                Some((v, i, d, _)) => {
                    volume > v
                        || (volume == v && (imbalance < i || (imbalance == i && distance < d)))
                }
            };
            if better {
                best = Some((volume, imbalance, distance, p));
            }
        }
        want_up -= up[p as usize] as u64;
    }

    best.map(|(volume, _, _, price)| Cross {
        price,
        volume: volume.min(u32::MAX as u64) as u32,
    })
}

/// How one side's volume is shared out. Better limits fill first. The level where volume runs out
/// is shared pro rata among traders; the house only takes what traders leave behind.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Allocation {
    /// The level that is only partly filled, or 0 when every eligible level fills completely.
    pub marginal: u8,
    /// Shares available to traders at the marginal level.
    pub available: u32,
    /// Shares traders asked for at the marginal level.
    pub requested: u32,
    /// Lowest limit that trades at all.
    pub floor: u8,
    /// Shares bought by the house.
    pub house: u32,
}

/// Splits `volume` across one side. `total` includes the house; `house` is its own ladder.
pub fn allocate(total: &Depth, house: &[(u8, u32)], floor: u8, volume: u32) -> Allocation {
    let mut left = volume;
    let mut out = Allocation {
        floor,
        ..Allocation::default()
    };
    for level in (floor..=MAX_LIMIT).rev() {
        let at_level = total[level as usize];
        if at_level == 0 {
            continue;
        }
        let from_house: u32 = house
            .iter()
            .filter(|(limit, _)| *limit == level)
            .map(|(_, qty)| *qty)
            .sum();
        let from_traders = at_level - from_house;
        if from_traders > left {
            out.marginal = level;
            out.available = left;
            out.requested = from_traders;
            return out;
        }
        left -= from_traders;
        let house_takes = from_house.min(left);
        out.house += house_takes;
        left -= house_takes;
        if left == 0 {
            // Everything below this level gets nothing.
            out.floor = level;
            return out;
        }
    }
    out
}

impl Allocation {
    /// Whole shares an order is certain to get, before leftovers are handed out.
    pub fn fill(&self, limit: u8, qty: u32) -> u32 {
        if limit < self.floor {
            0
        } else if self.marginal == 0 || limit > self.marginal {
            qty
        } else if limit == self.marginal {
            (qty as u64 * self.available as u64 / self.requested as u64) as u32
        } else {
            0
        }
    }

    pub fn is_marginal(&self, limit: u8) -> bool {
        self.marginal != 0 && limit == self.marginal
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn depth(orders: &[(u8, u32)]) -> Depth {
        let mut d = [0; LEVELS];
        for (limit, qty) in orders {
            d[*limit as usize] += qty;
        }
        d
    }

    /// A tiny deterministic generator, so failures reproduce.
    struct Rng(u64);
    impl Rng {
        fn next(&mut self, bound: u32) -> u32 {
            self.0 ^= self.0 << 13;
            self.0 ^= self.0 >> 7;
            self.0 ^= self.0 << 17;
            (self.0 % bound as u64) as u32
        }
    }

    #[test]
    fn no_trade_when_limits_do_not_reach_a_dollar() {
        assert_eq!(find_cross(&depth(&[(40, 10)]), &depth(&[(59, 10)]), 50), None);
        assert_eq!(find_cross(&depth(&[]), &depth(&[(59, 10)]), 50), None);
    }

    #[test]
    fn a_generous_bid_pays_the_crossing_price_not_its_limit() {
        // Willing to pay 62, but the other side only needs 48: trades near the reference.
        let cross = find_cross(&depth(&[(62, 10)]), &depth(&[(48, 10)]), 50).unwrap();
        assert_eq!(cross, Cross { price: 52, volume: 10 });
    }

    #[test]
    fn picks_the_price_with_the_most_volume() {
        let up = depth(&[(70, 5), (60, 10), (50, 40)]);
        let down = depth(&[(55, 30), (45, 10), (35, 5)]);
        // At 45..=50: 55 UP against 30 DOWN trades 30. No other price does better.
        assert_eq!(find_cross(&up, &down, 48).unwrap().volume, 30);
    }

    #[test]
    fn arrival_order_is_not_an_input() {
        let a = depth(&[(60, 3), (55, 9), (60, 4)]);
        let b = depth(&[(60, 4), (60, 3), (55, 9)]);
        let down = depth(&[(45, 12)]);
        assert_eq!(find_cross(&a, &down, 50), find_cross(&b, &down, 50));
    }

    #[test]
    fn traders_come_before_the_house_at_the_same_limit() {
        let house = [(50u8, 100u32)];
        let total = depth(&[(50, 100), (50, 30)]);
        let a = allocate(&total, &house, 50, 60);
        assert_eq!((a.fill(50, 30), a.house), (30, 30));
    }

    #[test]
    fn the_marginal_level_is_shared_pro_rata() {
        let total = depth(&[(60, 10), (55, 30), (55, 10)]);
        let a = allocate(&total, &[], 50, 30);
        assert_eq!((a.fill(60, 10), a.fill(55, 30), a.fill(55, 10)), (10, 15, 5));
        assert!(a.is_marginal(55) && !a.is_marginal(60));
    }

    /// 200,000 random books: volume balances, nobody pays more than their limit, nobody who
    /// should have traded at that price is skipped, and no other price would trade more.
    #[test]
    fn random_books_always_balance() {
        let mut rng = Rng(0x9E37_79B9_7F4A_7C15);
        for _ in 0..200_000 {
            let side = |rng: &mut Rng| -> Vec<(u8, u32)> {
                (0..rng.next(9))
                    .map(|_| (1 + rng.next(99) as u8, 1 + rng.next(500)))
                    .collect()
            };
            let (ups, downs) = (side(&mut rng), side(&mut rng));
            let house_up = [(1 + rng.next(99) as u8, rng.next(200))];
            let house_down = [(1 + rng.next(99) as u8, rng.next(200))];
            let up = depth(&[ups.clone(), house_up.to_vec()].concat());
            let down = depth(&[downs.clone(), house_down.to_vec()].concat());
            let reference = 1 + rng.next(99) as u8;

            let traded_at = |p: usize| -> u64 {
                let u: u64 = up[p..].iter().map(|q| *q as u64).sum();
                let d: u64 = down[100 - p..].iter().map(|q| *q as u64).sum();
                u.min(d)
            };
            let best = (1..=99).map(traded_at).max().unwrap();

            let Some(cross) = find_cross(&up, &down, reference) else {
                assert_eq!(best, 0);
                continue;
            };
            assert_eq!(cross.volume as u64, best);
            assert_eq!(traded_at(cross.price as usize), best);

            for (orders, house, total, floor) in [
                (&ups, &house_up, &up, cross.price),
                (&downs, &house_down, &down, 100 - cross.price),
            ] {
                let a = allocate(total, house, floor, cross.volume);
                let mut filled = a.house;
                let mut leftover_slots = 0;
                for (limit, qty) in orders {
                    let f = a.fill(*limit, *qty);
                    assert!(f <= *qty);
                    assert!(f == 0 || *limit >= floor, "filled above its limit");
                    filled += f;
                    if a.is_marginal(*limit) && f < *qty {
                        leftover_slots += 1;
                    }
                }
                let short = cross.volume - filled;
                assert!(short <= leftover_slots, "leftover shares must fit one per order");
            }
        }
    }
}
