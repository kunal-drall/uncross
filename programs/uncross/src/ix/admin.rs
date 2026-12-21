use crate::error::UncrossError;
use crate::ix::privacy::*;
use crate::round::advance_is_idle;
use crate::state::*;
use crate::TEE_VALIDATOR;
use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{mint_to, transfer, Mint, MintTo, Token, TokenAccount, Transfer};
use ephemeral_rollups_sdk::access_control::structs::EphemeralPermission;
use ephemeral_rollups_sdk::anchor::{commit, delegate};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

/// Rent for this account's own access list, and for the crank that keeps the market alive.
pub fn rollup_rent() -> u64 {
    use ephemeral_rollups_sdk::ephemeral_accounts::rent;
    rent(EphemeralPermission::size_of(4) as u32) + rent(1_200)
}

pub fn check_params(p: &Params) -> Result<()> {
    let ok = p.min_slots >= 20
        && p.jitter_slots >= 1
        && p.jitter_slots <= 100_000
        && p.round_secs >= 20
        && p.lock_secs >= 1
        && p.lock_secs < p.round_secs
        // One percent. Above that, closing at 99 cents could cost more than it returns.
        && p.fee_bps <= 100
        && (1..=20).contains(&p.half_spread)
        && p.house_max <= 1_000_000
        && p.var_floor > 0
        && p.var_floor <= p.var_ceil
        && p.var_ceil <= 1_000_000_000_000_000;
    require!(ok, UncrossError::BadParams);
    Ok(())
}

pub fn init_exchange(ctx: Context<InitExchange>, faucet: u64) -> Result<()> {
    let x = &mut ctx.accounts.exchange;
    x.admin = ctx.accounts.admin.key();
    x.mint = ctx.accounts.mint.key();
    x.vault = ctx.accounts.vault.key();
    x.faucet = faucet;
    x.bump = ctx.bumps.exchange;
    Ok(())
}

pub fn init_market(
    ctx: Context<InitMarket>,
    id: u8,
    symbol: [u8; 8],
    oracle: Pubkey,
    params: Params,
    house: u64,
    reserve: u64,
) -> Result<()> {
    require!((id as usize) < MAX_MARKETS, UncrossError::BadParams);
    check_params(&params)?;
    let x = &ctx.accounts.exchange;
    // The house is funded with test money here. A real deployment would take deposits instead.
    require!(x.faucet > 0, UncrossError::FaucetOff);
    let total = house.checked_add(reserve).ok_or(UncrossError::Overflow)?;
    mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: x.to_account_info(),
            },
            &[&[EXCHANGE_SEED, &[x.bump]]],
        ),
        total,
    )?;

    let mut m = ctx.accounts.market.load_init()?;
    m.admin = ctx.accounts.admin.key();
    m.book = ctx.accounts.book.key();
    m.oracle = oracle;
    m.symbol = symbol;
    m.params = params;
    m.house_equity = house;
    m.last_price = 50;
    m.id = id;
    m.bump = ctx.bumps.market;

    let mut b = ctx.accounts.book.load_init()?;
    b.market = ctx.accounts.market.key();
    b.house_cash = house;
    b.reserve = reserve;
    b.total_in = total;
    b.variance = params.var_floor;
    b.id = id;
    b.bump = ctx.bumps.book;
    drop((m, b));

    for to in [ctx.accounts.market.to_account_info(), ctx.accounts.book.to_account_info()] {
        fund_rollup_rent(&ctx.accounts.admin, to, &ctx.accounts.system_program)?;
    }
    Ok(())
}

pub fn fund_rollup_rent<'info>(
    from: &Signer<'info>,
    to: AccountInfo<'info>,
    system: &Program<'info, System>,
) -> Result<()> {
    anchor_lang::system_program::transfer(
        CpiContext::new(
            system.to_account_info(),
            anchor_lang::system_program::Transfer { from: from.to_account_info(), to },
        ),
        rollup_rent(),
    )
}

pub fn delegate_market(ctx: Context<DelegateMarket>, id: u8) -> Result<()> {
    let config = || DelegateConfig { validator: Some(TEE_VALIDATOR), ..Default::default() };
    ctx.accounts.delegate_market(&ctx.accounts.admin, &[MARKET_SEED, &[id]], config())?;
    ctx.accounts.delegate_book(&ctx.accounts.admin, &[BOOK_SEED, &[id]], config())?;
    Ok(())
}

/// Runs on the rollup. The admin can tune or pause new rounds, never touch a live one.
pub fn configure(ctx: Context<Configure>, params: Params, halted: bool) -> Result<()> {
    check_params(&params)?;
    let mut m = ctx.accounts.market.load_mut()?;
    require!(m.phase == phase::IDLE || m.params.same_round_rules(&params), UncrossError::PositionOpen);
    m.params = params;
    m.halted = halted as u8;
    Ok(())
}

impl Params {
    fn same_round_rules(&self, other: &Params) -> bool {
        bytemuck::bytes_of(self) == bytemuck::bytes_of(other)
    }
}

/// Brings a paused, empty market back to Solana so fees can be claimed or its layout changed.
/// The book becomes readable there, so everything secret in it is wiped first.
pub fn retire_market(ctx: Context<RetireMarket>) -> Result<()> {
    let (id, bump, sealed) = {
        let (m, mut b) = (ctx.accounts.market.load()?, ctx.accounts.book.load_mut()?);
        require!(m.halted == 1 && advance_is_idle(&m, &b), UncrossError::PositionOpen);
        b.entries = [bytemuck::Zeroable::zeroed(); MAX_ENTRIES];
        b.seed = [0; 32];
        b.next_seed = [0; 32];
        b.next_ready = 0;
        b.vrf_pending = 0;
        // It has to be sealed again before it can trade.
        let sealed = core::mem::take(&mut b.sealed) == 1;
        (b.id, b.bump, sealed)
    };
    if sealed {
        ctx.accounts
            .access
            .close(ctx.accounts.book.to_account_info(), &[BOOK_SEED, &[id], &[bump]])?;
    }
    MagicIntentBundleBuilder::new(
        ctx.accounts.admin.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[
        ctx.accounts.market.to_account_info(),
        ctx.accounts.book.to_account_info(),
    ])
    .build_and_invoke()?;
    Ok(())
}

/// Adds test money to a market that is back on Solana, for the house and for refills.
pub fn fund_market(ctx: Context<FundMarket>, house: u64, reserve: u64) -> Result<()> {
    let x = &ctx.accounts.exchange;
    require!(x.faucet > 0, UncrossError::FaucetOff);
    let total = house.checked_add(reserve).ok_or(UncrossError::Overflow)?;
    {
        let (mut m, mut b) = (ctx.accounts.market.load_mut()?, ctx.accounts.book.load_mut()?);
        b.house_cash = b.house_cash.checked_add(house).ok_or(UncrossError::Overflow)?;
        b.reserve = b.reserve.checked_add(reserve).ok_or(UncrossError::Overflow)?;
        b.total_in = b.total_in.checked_add(total).ok_or(UncrossError::Overflow)?;
        m.house_equity = b.house_cash;
        b.check_solvent()?;
    }
    mint_to(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            MintTo {
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: x.to_account_info(),
            },
            &[&[EXCHANGE_SEED, &[x.bump]]],
        ),
        total,
    )
}

/// Pays out collected fees, and optionally house money, from a retired market.
pub fn claim(ctx: Context<Claim>, house: u64) -> Result<()> {
    let amount = {
        let (mut m, mut b) = (ctx.accounts.market.load_mut()?, ctx.accounts.book.load_mut()?);
        let fees = core::mem::take(&mut b.fees);
        b.house_cash = b.house_cash.checked_sub(house).ok_or(UncrossError::InsufficientBalance)?;
        b.total_out += fees + house;
        m.fees = 0;
        m.house_equity = b.house_cash;
        b.check_solvent()?;
        fees + house
    };
    transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.wallet.to_account_info(),
                authority: ctx.accounts.exchange.to_account_info(),
            },
            &[&[EXCHANGE_SEED, &[ctx.accounts.exchange.bump]]],
        ),
        amount,
    )
}

#[derive(Accounts)]
pub struct InitExchange<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(init, payer = admin, space = 8 + Exchange::INIT_SPACE, seeds = [EXCHANGE_SEED], bump)]
    pub exchange: Account<'info, Exchange>,
    #[account(mint::authority = exchange, mint::decimals = 6)]
    pub mint: Account<'info, Mint>,
    #[account(init, payer = admin, associated_token::mint = mint, associated_token::authority = exchange)]
    pub vault: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(id: u8)]
pub struct InitMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [EXCHANGE_SEED], bump = exchange.bump, has_one = admin, has_one = mint, has_one = vault)]
    pub exchange: Account<'info, Exchange>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(init, payer = admin, space = 8 + core::mem::size_of::<Market>(), seeds = [MARKET_SEED, &[id]], bump)]
    pub market: AccountLoader<'info, Market>,
    #[account(init, payer = admin, space = 8 + core::mem::size_of::<Book>(), seeds = [BOOK_SEED, &[id]], bump)]
    pub book: AccountLoader<'info, Book>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[delegate]
#[derive(Accounts)]
#[instruction(id: u8)]
pub struct DelegateMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(seeds = [EXCHANGE_SEED], bump = exchange.bump, has_one = admin)]
    pub exchange: Account<'info, Exchange>,
    /// CHECK: bound by its seeds
    #[account(mut, del, seeds = [MARKET_SEED, &[id]], bump)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: bound by its seeds
    #[account(mut, del, seeds = [BOOK_SEED, &[id]], bump)]
    pub book: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Configure<'info> {
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin @ UncrossError::NotAuthorized)]
    pub market: AccountLoader<'info, Market>,
}

#[commit]
#[derive(Accounts)]
pub struct RetireMarket<'info> {
    #[account(mut)]
    pub admin: Signer<'info>,
    #[account(mut, has_one = admin @ UncrossError::NotAuthorized, has_one = book @ UncrossError::WrongAccount)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
    pub access: Access<'info>,
}

#[derive(Accounts)]
pub struct FundMarket<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [EXCHANGE_SEED], bump = exchange.bump, has_one = admin, has_one = mint, has_one = vault)]
    pub exchange: Account<'info, Exchange>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, has_one = admin, has_one = book @ UncrossError::WrongAccount)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Claim<'info> {
    pub admin: Signer<'info>,
    #[account(seeds = [EXCHANGE_SEED], bump = exchange.bump, has_one = admin, has_one = vault)]
    pub exchange: Account<'info, Exchange>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut)]
    pub wallet: Account<'info, TokenAccount>,
    #[account(mut, has_one = admin, has_one = book @ UncrossError::WrongAccount)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
    pub token_program: Program<'info, Token>,
}
