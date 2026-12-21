use crate::error::UncrossError;
use crate::ix::admin::fund_rollup_rent;
use crate::ix::privacy::*;
use crate::state::*;
use crate::TEE_VALIDATOR;
use anchor_lang::prelude::*;
use anchor_spl::associated_token::AssociatedToken;
use anchor_spl::token::{mint_to, transfer, Mint, MintTo, Token, TokenAccount, Transfer};
use ephemeral_rollups_sdk::anchor::{commit, delegate};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::{FoldableIntentBuilder, MagicIntentBundleBuilder};

const MAX_SESSION_SECS: i64 = 30 * 24 * 60 * 60;

/// Opens a seat and, where the faucet is on, starts it with test money.
/// `payer` can be a sponsor, so the trader needs no SOL at all.
pub fn open_seat(ctx: Context<OpenSeat>, session: Pubkey, session_expires: i64) -> Result<()> {
    check_session(session_expires)?;
    let x = &ctx.accounts.exchange;
    if x.faucet > 0 {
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
            x.faucet,
        )?;
    }
    let seat = &mut ctx.accounts.seat;
    seat.owner = ctx.accounts.owner.key();
    seat.session = session;
    seat.session_expires = session_expires;
    seat.balance = x.faucet;
    seat.deposited = x.faucet;
    seat.bump = ctx.bumps.seat;
    fund_rollup_rent(&ctx.accounts.payer, ctx.accounts.seat.to_account_info(), &ctx.accounts.system_program)
}

fn check_session(expires: i64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(expires > now && expires <= now + MAX_SESSION_SECS, UncrossError::NotAuthorized);
    Ok(())
}

/// Replaces the session key. Only possible on Solana, where only the owner can sign for it.
pub fn renew_session(ctx: Context<OwnSeat>, session: Pubkey, session_expires: i64) -> Result<()> {
    check_session(session_expires)?;
    ctx.accounts.seat.session = session;
    ctx.accounts.seat.session_expires = session_expires;
    Ok(())
}

pub fn delegate_seat(ctx: Context<DelegateSeat>) -> Result<()> {
    ctx.accounts.delegate_seat(
        &ctx.accounts.payer,
        &[SEAT_SEED, ctx.accounts.owner.key().as_ref()],
        DelegateConfig { validator: Some(TEE_VALIDATOR), ..Default::default() },
    )?;
    Ok(())
}

/// Adds real collateral. The seat has to be on Solana, not on the rollup.
pub fn deposit(ctx: Context<MoveMoney>, amount: u64) -> Result<()> {
    transfer(
        CpiContext::new(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.wallet.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.owner.to_account_info(),
            },
        ),
        amount,
    )?;
    let seat = &mut ctx.accounts.seat;
    seat.balance = seat.balance.checked_add(amount).ok_or(UncrossError::Overflow)?;
    seat.deposited = seat.deposited.saturating_add(amount);
    Ok(())
}

/// Pays the seat's balance out of the vault. Only the owner can sign this, never a session key.
pub fn withdraw(ctx: Context<MoveMoney>, amount: u64) -> Result<()> {
    let seat = &mut ctx.accounts.seat;
    seat.balance = seat.balance.checked_sub(amount).ok_or(UncrossError::InsufficientBalance)?;
    seat.deposited = seat.deposited.saturating_sub(amount);
    let bump = ctx.accounts.exchange.bump;
    transfer(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.to_account_info(),
            Transfer {
                from: ctx.accounts.vault.to_account_info(),
                to: ctx.accounts.wallet.to_account_info(),
                authority: ctx.accounts.exchange.to_account_info(),
            },
            &[&[EXCHANGE_SEED, &[bump]]],
        ),
        amount,
    )
}

/// Leaves the rollup: drops the access list and writes the final balance back to Solana.
pub fn exit(ctx: Context<Exit>) -> Result<()> {
    let seat = &mut ctx.accounts.seat;
    require_keys_eq!(ctx.accounts.signer.key(), seat.trader(&ctx.accounts.signer)?, UncrossError::NotAuthorized);
    require!(seat.open_mask == 0, UncrossError::PositionOpen);
    let (owner, bump, sealed) = (seat.owner, seat.bump, seat.sealed);
    seat.sealed = false;
    // Trade details stay private: only the balance reaches Solana.
    seat.views = [View::default(); MAX_MARKETS];
    if sealed {
        ctx.accounts.access.close(
            ctx.accounts.seat.to_account_info(),
            &[SEAT_SEED, owner.as_ref(), &[bump]],
        )?;
    }
    ctx.accounts.seat.exit(&crate::ID)?;
    MagicIntentBundleBuilder::new(
        ctx.accounts.signer.to_account_info(),
        ctx.accounts.magic_context.to_account_info(),
        ctx.accounts.magic_program.to_account_info(),
    )
    .commit_and_undelegate(&[ctx.accounts.seat.to_account_info()])
    .build_and_invoke()?;
    Ok(())
}

impl Seat {
    /// The signer, if it is the owner or a session key that is still valid.
    pub fn trader(&self, signer: &Signer) -> Result<Pubkey> {
        let key = signer.key();
        let live = Clock::get()?.unix_timestamp < self.session_expires;
        require!(key == self.owner || (key == self.session && live), UncrossError::NotAuthorized);
        Ok(key)
    }
}

#[derive(Accounts)]
pub struct OpenSeat<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    #[account(seeds = [EXCHANGE_SEED], bump = exchange.bump, has_one = mint, has_one = vault)]
    pub exchange: Account<'info, Exchange>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(init, payer = payer, space = 8 + Seat::INIT_SPACE, seeds = [SEAT_SEED, owner.key().as_ref()], bump)]
    pub seat: Account<'info, Seat>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct OwnSeat<'info> {
    pub owner: Signer<'info>,
    #[account(mut, seeds = [SEAT_SEED, owner.key().as_ref()], bump = seat.bump)]
    pub seat: Account<'info, Seat>,
}

#[delegate]
#[derive(Accounts)]
pub struct DelegateSeat<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    /// CHECK: bound to its owner by its seeds
    #[account(mut, del, seeds = [SEAT_SEED, owner.key().as_ref()], bump)]
    pub seat: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct MoveMoney<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    pub owner: Signer<'info>,
    #[account(seeds = [EXCHANGE_SEED], bump = exchange.bump, has_one = mint, has_one = vault)]
    pub exchange: Account<'info, Exchange>,
    pub mint: Account<'info, Mint>,
    #[account(mut)]
    pub vault: Account<'info, TokenAccount>,
    #[account(mut, seeds = [SEAT_SEED, owner.key().as_ref()], bump = seat.bump)]
    pub seat: Account<'info, Seat>,
    #[account(init_if_needed, payer = payer, associated_token::mint = mint, associated_token::authority = owner)]
    pub wallet: Account<'info, TokenAccount>,
    pub token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[commit]
#[derive(Accounts)]
pub struct Exit<'info> {
    #[account(mut)]
    pub signer: Signer<'info>,
    #[account(mut)]
    pub seat: Account<'info, Seat>,
    pub access: Access<'info>,
}
