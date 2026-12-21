//! Reads a Pyth Lazer price as MagicBlock republishes it on the rollup.
//!
//! The account is a `PriceUpdateV3`. Its first 133 bytes match Pyth's `PriceUpdateV2`, followed by a
//! publish time in milliseconds. Pyth's own type rejects the newer discriminator, and its stored
//! exponent is wrong on every feed, so the few fields needed are read directly and the exponent is
//! left to the client. Every price in a market comes from one feed, so the program never needs it.

use crate::error::UncrossError;
use anchor_lang::prelude::*;

pub const ORACLE_PROGRAM: Pubkey = pubkey!("PriCems5tHihc6UDXDjzjeawomAwBduWMGAi8ZUjppd");

const VERIFICATION: usize = 40;
const FEED_ID: usize = 41;
const PRICE: usize = 73;
const PUBLISH_TIME: usize = 93;
const POSTED_SLOT: usize = 125;
const PUBLISH_MS: usize = 133;
const LEN: usize = 141;
const FULL: u8 = 1;

#[derive(Clone, Copy, Debug)]
pub struct Tick {
    pub price: i64,
    pub ts: i64,
    pub ms: i64,
}

pub fn read(feed: &AccountInfo, expected: &Pubkey) -> Result<Tick> {
    require_keys_eq!(*feed.key, *expected, UncrossError::BadOracle);
    require_keys_eq!(*feed.owner, ORACLE_PROGRAM, UncrossError::BadOracle);
    parse(&feed.try_borrow_data()?, expected).ok_or_else(|| error!(UncrossError::BadOracle))
}

fn parse(data: &[u8], key: &Pubkey) -> Option<Tick> {
    let word = |at: usize| Some(i64::from_le_bytes(data.get(at..at + 8)?.try_into().ok()?));
    if data.len() < LEN || data[VERIFICATION] != FULL || &data[FEED_ID..PRICE] != key.as_ref() {
        return None;
    }
    let (price, ts, ms) = (word(PRICE)?, word(PUBLISH_TIME)?, word(PUBLISH_MS)?);
    // A feed that was created but never written has no posted slot. The two clocks must also agree,
    // which catches a layout change before it can misprice anything.
    let sane = price > 0 && word(POSTED_SLOT)? > 0 && (ms / 1_000 - ts).abs() <= 2;
    sane.then_some(Tick { price, ts, ms })
}

#[cfg(test)]
mod tests {
    use super::*;

    // SOL/USD exactly as read from devnet-tee on 21 December 2026.
    const KEY: Pubkey = pubkey!("ENYwebBThHzmzwPLAQvCucUTsjyfBSZdD9ViXksS4jPu");

    fn live() -> Vec<u8> {
        let mut d = vec![0u8; 144];
        d[VERIFICATION] = FULL;
        d[FEED_ID..PRICE].copy_from_slice(KEY.as_ref());
        d[PRICE..PRICE + 8].copy_from_slice(&5_757_239_031i64.to_le_bytes());
        d[PUBLISH_TIME..PUBLISH_TIME + 8].copy_from_slice(&1_797_871_237i64.to_le_bytes());
        d[POSTED_SLOT..POSTED_SLOT + 8].copy_from_slice(&1_111_300_311i64.to_le_bytes());
        d[PUBLISH_MS..PUBLISH_MS + 8].copy_from_slice(&1_797_871_237_120i64.to_le_bytes());
        d
    }

    #[test]
    fn reads_a_live_feed_and_rejects_bad_ones() {
        assert_eq!(parse(&live(), &KEY).unwrap().price, 5_757_239_031);
        assert!(parse(&live(), &Pubkey::new_unique()).is_none(), "wrong feed");
        for (at, value) in [(PRICE, 0i64), (PRICE, -5), (POSTED_SLOT, 0), (PUBLISH_MS, 9)] {
            let mut d = live();
            d[at..at + 8].copy_from_slice(&value.to_le_bytes());
            assert!(parse(&d, &KEY).is_none(), "field at {at}");
        }
        assert!(parse(&live()[..100], &KEY).is_none(), "short");
    }
}
