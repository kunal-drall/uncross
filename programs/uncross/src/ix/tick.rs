//! The heartbeat. A crank stored on the rollup calls this several times a second, so no server has
//! to be running for a market to ring its bells and settle. Anyone else may call it too: the program
//! decides when something is due, and an early call simply does nothing.

use crate::error::UncrossError;
use crate::oracle;
use crate::round::{self, Now};
use crate::state::*;
use crate::{instruction, ID};
use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program::invoke_signed;
use anchor_lang::Discriminator;
use ephemeral_rollups_sdk::anchor::{vrf, vrf_callback};
use ephemeral_rollups_sdk::consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID};
use ephemeral_rollups_sdk::vrf::{
    consts::{program_identity_pda, program_identity_pubkey, DEFAULT_EPHEMERAL_QUEUE, IDENTITY},
    instructions::{create_request_randomness_ix_const, RequestRandomnessParams},
    types::SerializableAccountMeta,
};
use hydra_api::instruction::{CreateArgs, SchedMeta, ScheduledIx, CREATE_FIXED_PREFIX_LEN};

const PROGRAM_IDENTITY: Pubkey = program_identity_pubkey(&ID);
const IDENTITY_BUMP: u8 = program_identity_pda(&ID).1;
/// Ask again if an answer has not arrived by then. A late first answer is ignored.
const VRF_RETRY_SECS: i64 = 15;
const HYDRA: Pubkey = pubkey!("eHyd5BU8QffvHi4GnXwxrK4WpS7pM2x9UGKHBWii7mf");
const CRANK_SEED: [u8; 32] = *b"uncross heartbeat, one a market.";

pub fn tick(ctx: Context<Tick>) -> Result<()> {
    let clock = Clock::get()?;
    let now = Now { slot: clock.slot, ts: clock.unix_timestamp };
    let ask = {
        let mut m = ctx.accounts.market.load_mut()?;
        let mut b = ctx.accounts.book.load_mut()?;
        let price = oracle::read(&ctx.accounts.oracle, &{ m.oracle })?;
        round::advance(&mut m, &mut b, now, &price)?;

        // Always hold a seed for the round after this one.
        let stuck = b.vrf_pending == 1 && now.ts >= b.vrf_since + VRF_RETRY_SECS;
        if m.halted == 0 && b.sealed == 1 && b.next_ready == 0 && (b.vrf_pending == 0 || stuck) {
            b.vrf_nonce += 1;
            b.vrf_pending = 1;
            b.vrf_since = now.ts;
            Some((b.vrf_nonce, m.id, m.bump))
        } else {
            None
        }
    };
    match ask {
        Some((nonce, id, bump)) => ctx.accounts.request_seed(nonce, id, bump),
        None => Ok(()),
    }
}

impl<'info> Tick<'info> {
    /// The market itself signs as requester, so no person or server key is involved.
    fn request_seed(&self, nonce: u64, id: u8, bump: u8) -> Result<()> {
        let mut caller_seed = [id; 32];
        caller_seed[..8].copy_from_slice(&nonce.to_le_bytes());
        let ix = create_request_randomness_ix_const(
            RequestRandomnessParams {
                payer: self.market.key(),
                oracle_queue: self.oracle_queue.key(),
                callback_program_id: ID,
                callback_discriminator: instruction::ReceiveSeed::DISCRIMINATOR.to_vec(),
                caller_seed,
                accounts_metas: Some(vec![SerializableAccountMeta {
                    pubkey: self.book.key(),
                    is_signer: false,
                    is_writable: true,
                }]),
                callback_args: Some(nonce.to_le_bytes().to_vec()),
                ..Default::default()
            },
            PROGRAM_IDENTITY,
        );
        invoke_signed(
            &ix,
            &[
                self.market.to_account_info(),
                self.program_identity.to_account_info(),
                self.oracle_queue.to_account_info(),
                self.system_program.to_account_info(),
                self.slot_hashes.to_account_info(),
            ],
            &[&[IDENTITY, &[IDENTITY_BUMP]], &[MARKET_SEED, &[id], &[bump]]],
        )?;
        Ok(())
    }
}

/// The oracle's answer. It goes straight into the private book.
pub fn receive_seed(ctx: Context<ReceiveSeed>, randomness: [u8; 32], nonce: u64) -> Result<()> {
    let mut b = ctx.accounts.book.load_mut()?;
    require!(b.vrf_pending == 1 && b.vrf_nonce == nonce, UncrossError::UnexpectedRandomness);
    b.next_seed = randomness;
    b.next_ready = 1;
    b.vrf_pending = 0;
    Ok(())
}

/// Stores the heartbeat on the rollup. The market pays its rent; the admin can cancel it.
pub fn start_heartbeat(ctx: Context<StartHeartbeat>, every_slots: u64) -> Result<()> {
    require!((1..=1_000).contains(&every_slots), UncrossError::BadParams);
    let (id, bump) = {
        let m = ctx.accounts.market.load()?;
        (m.id, m.bump)
    };
    let market = ctx.accounts.market.key();
    let (expected, _) =
        Pubkey::find_program_address(&[b"crank", market.as_ref(), &CRANK_SEED], &HYDRA);
    require_keys_eq!(ctx.accounts.crank.key(), expected, UncrossError::WrongAccount);

    let t = &ctx.accounts;
    let metas = [
        SchedMeta::writable(market.to_bytes()),
        SchedMeta::writable(t.book.key().to_bytes()),
        SchedMeta::readonly(t.oracle.key().to_bytes()),
        SchedMeta::writable(DEFAULT_EPHEMERAL_QUEUE.to_bytes()),
        SchedMeta::readonly(PROGRAM_IDENTITY.to_bytes()),
        SchedMeta::readonly(ephemeral_rollups_sdk::vrf::consts::VRF_PROGRAM_ID.to_bytes()),
        SchedMeta::readonly(anchor_lang::solana_program::sysvar::slot_hashes::ID.to_bytes()),
        SchedMeta::readonly(System::id().to_bytes()),
    ];
    let args = CreateArgs {
        seed: CRANK_SEED,
        authority: t.admin.key().to_bytes(),
        start_slot: Clock::get()?.slot + every_slots,
        interval_slots: every_slots,
        remaining: 0, // forever
        priority_tip: 0,
        cu_limit: 0,
        scheduled: &[ScheduledIx {
            program_id: ID.to_bytes(),
            metas: &metas,
            data: instruction::Tick::DISCRIMINATOR,
        }],
    };
    let mut data = vec![0; 1 + CREATE_FIXED_PREFIX_LEN + args.body_len()];
    args.write_to(&mut data);
    invoke_signed(
        &Instruction {
            program_id: HYDRA,
            accounts: vec![
                AccountMeta::new(market, true),
                AccountMeta::new(t.crank.key(), false),
                AccountMeta::new(EPHEMERAL_VAULT_ID, false),
                AccountMeta::new_readonly(MAGIC_PROGRAM_ID, false),
            ],
            data,
        },
        &[
            t.market.to_account_info(),
            t.crank.to_account_info(),
            t.ephemeral_vault.to_account_info(),
            t.magic.to_account_info(),
        ],
        &[&[MARKET_SEED, &[id], &[bump]]],
    )?;
    Ok(())
}

#[vrf]
#[derive(Accounts)]
pub struct Tick<'info> {
    #[account(mut, has_one = book @ UncrossError::WrongAccount)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
    /// CHECK: address and owner are checked when it is read
    pub oracle: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(mut, address = DEFAULT_EPHEMERAL_QUEUE)]
    pub oracle_queue: UncheckedAccount<'info>,
    /// CHECK: this program's identity for randomness requests
    #[account(address = PROGRAM_IDENTITY)]
    pub program_identity: UncheckedAccount<'info>,
}

#[vrf_callback]
#[derive(Accounts)]
pub struct ReceiveSeed<'info> {
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
}

#[derive(Accounts)]
pub struct StartHeartbeat<'info> {
    pub admin: Signer<'info>,
    #[account(
        mut,
        has_one = admin @ UncrossError::NotAuthorized,
        has_one = book @ UncrossError::WrongAccount,
        has_one = oracle @ UncrossError::BadOracle
    )]
    pub market: AccountLoader<'info, Market>,
    pub book: AccountLoader<'info, Book>,
    /// CHECK: matches the market
    pub oracle: UncheckedAccount<'info>,
    /// CHECK: derived in the handler
    #[account(mut)]
    pub crank: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(address = HYDRA)]
    pub hydra_program: UncheckedAccount<'info>,
}
