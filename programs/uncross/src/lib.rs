//! Uncross: sealed-batch micro-markets.
//!
//! Every few seconds a bell rings at a moment nobody can predict. All orders in the batch open at
//! once and trade at one price, so being faster than everyone else is worth nothing.
//!
//! * [`engine`] finds the crossing price and shares out the volume.
//! * [`pricing`] values an UP share and builds the house's quotes at the bell.
//! * [`round`] moves a market through open, bells, lock and settlement.
//! * [`oracle`] reads the price feed.
//! * [`ix`] is the instruction layer.

use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::ephemeral;

pub mod engine;
pub mod error;
pub mod ix;
pub mod oracle;
pub mod pricing;
pub mod round;
pub mod state;

use ix::*;
use state::Params;

declare_id!("F5n1ViD1FE1PTuxBY5v4hsoc4VG1sfDLkCiFPtbFntpg");

/// The enclave every private account is delegated to.
pub const TEE_VALIDATOR: Pubkey = pubkey!("MTEWGuqxUpYZGFJQcp8tLN7x5v9BSeoFHYWQQ3n3xzo");

#[ephemeral]
#[program]
pub mod uncross {
    use super::*;

    // On Solana

    pub fn init_exchange(ctx: Context<InitExchange>, faucet: u64) -> Result<()> {
        ix::admin::init_exchange(ctx, faucet)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn init_market(
        ctx: Context<InitMarket>,
        id: u8,
        symbol: [u8; 8],
        oracle: Pubkey,
        params: Params,
        house: u64,
        reserve: u64,
    ) -> Result<()> {
        ix::admin::init_market(ctx, id, symbol, oracle, params, house, reserve)
    }

    pub fn delegate_market(ctx: Context<DelegateMarket>, id: u8) -> Result<()> {
        ix::admin::delegate_market(ctx, id)
    }

    pub fn open_seat(ctx: Context<OpenSeat>, session: Pubkey, session_expires: i64) -> Result<()> {
        ix::seat::open_seat(ctx, session, session_expires)
    }

    pub fn renew_session(ctx: Context<OwnSeat>, session: Pubkey, session_expires: i64) -> Result<()> {
        ix::seat::renew_session(ctx, session, session_expires)
    }

    pub fn delegate_seat(ctx: Context<DelegateSeat>) -> Result<()> {
        ix::seat::delegate_seat(ctx)
    }

    pub fn deposit(ctx: Context<MoveMoney>, amount: u64) -> Result<()> {
        ix::seat::deposit(ctx, amount)
    }

    pub fn withdraw(ctx: Context<MoveMoney>, amount: u64) -> Result<()> {
        ix::seat::withdraw(ctx, amount)
    }

    pub fn fund_market(ctx: Context<FundMarket>, house: u64, reserve: u64) -> Result<()> {
        ix::admin::fund_market(ctx, house, reserve)
    }

    pub fn claim(ctx: Context<Claim>, house: u64) -> Result<()> {
        ix::admin::claim(ctx, house)
    }

    // On the private rollup

    pub fn seal_book(ctx: Context<SealBook>) -> Result<()> {
        ix::privacy::seal_book(ctx)
    }

    pub fn seal_seat(ctx: Context<SealSeat>) -> Result<()> {
        ix::privacy::seal_seat(ctx)
    }

    pub fn start_heartbeat(ctx: Context<StartHeartbeat>, every_slots: u64) -> Result<()> {
        ix::tick::start_heartbeat(ctx, every_slots)
    }

    pub fn tick(ctx: Context<Tick>) -> Result<()> {
        ix::tick::tick(ctx)
    }

    pub fn receive_seed(ctx: Context<ReceiveSeed>, randomness: [u8; 32], nonce: u64) -> Result<()> {
        ix::tick::receive_seed(ctx, randomness, nonce)
    }

    pub fn place_order(ctx: Context<Trade>, side: u8, limit: u8, qty: u32) -> Result<()> {
        ix::trade::place_order(ctx, side, limit, qty)
    }

    pub fn cancel_order(ctx: Context<Trade>) -> Result<()> {
        ix::trade::cancel_order(ctx)
    }

    pub fn sync_seat(ctx: Context<Sync>) -> Result<()> {
        ix::trade::sync_seat(ctx)
    }

    pub fn rebuy(ctx: Context<Rebuy>) -> Result<()> {
        ix::trade::rebuy(ctx)
    }

    pub fn exit(ctx: Context<Exit>) -> Result<()> {
        ix::seat::exit(ctx)
    }

    pub fn configure(ctx: Context<Configure>, params: Params, halted: bool) -> Result<()> {
        ix::admin::configure(ctx, params, halted)
    }

    pub fn retire_market(ctx: Context<RetireMarket>) -> Result<()> {
        ix::admin::retire_market(ctx)
    }
}
