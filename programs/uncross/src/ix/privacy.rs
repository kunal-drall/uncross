//! Access lists. These run on the rollup, where the enclave enforces them on every read.

use crate::error::UncrossError;
use crate::state::*;
use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::access_control::instructions::{
    CloseEphemeralPermissionCpi, CreateEphemeralPermissionCpi,
};
use ephemeral_rollups_sdk::access_control::structs::{
    EphemeralMembersArgs, Member, ACCOUNT_SIGNATURES_FLAG, PERMISSION_SEED, TX_BALANCES_FLAG,
    TX_LOGS_FLAG, TX_MESSAGE_FLAG,
};
use ephemeral_rollups_sdk::consts::{EPHEMERAL_VAULT_ID, MAGIC_PROGRAM_ID, PERMISSION_PROGRAM_ID};

/// Makes the book private with nobody on the list: not traders, not the admin, not the operator.
/// Rounds cannot start until this has run.
pub fn seal_book(ctx: Context<SealBook>) -> Result<()> {
    let (id, bump, sealed) = {
        let b = ctx.accounts.book.load()?;
        (b.id, b.bump, b.sealed)
    };
    if sealed == 1 {
        return Ok(());
    }
    ctx.accounts.access.create(
        ctx.accounts.book.to_account_info(),
        vec![],
        &[BOOK_SEED, &[id], &[bump]],
    )?;
    ctx.accounts.book.load_mut()?.sealed = 1;
    Ok(())
}

/// Lets only the owner and their session key read this seat.
pub fn seal_seat(ctx: Context<SealSeat>) -> Result<()> {
    let seat = &ctx.accounts.seat;
    if seat.sealed {
        return Ok(());
    }
    let (owner, session, bump) = (seat.owner, seat.session, seat.bump);
    let flags = TX_LOGS_FLAG | TX_BALANCES_FLAG | TX_MESSAGE_FLAG | ACCOUNT_SIGNATURES_FLAG;
    let mut members = vec![Member { flags, pubkey: owner }];
    if session != owner {
        members.push(Member { flags, pubkey: session });
    }
    ctx.accounts.access.create(
        ctx.accounts.seat.to_account_info(),
        members,
        &[SEAT_SEED, owner.as_ref(), &[bump]],
    )?;
    ctx.accounts.seat.sealed = true;
    Ok(())
}

#[derive(Accounts)]
pub struct Access<'info> {
    /// CHECK: derived and checked by the permission program
    #[account(mut)]
    pub permission: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(address = PERMISSION_PROGRAM_ID)]
    pub permission_program: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(mut, address = EPHEMERAL_VAULT_ID)]
    pub ephemeral_vault: UncheckedAccount<'info>,
    /// CHECK: fixed address
    #[account(address = MAGIC_PROGRAM_ID)]
    pub magic: UncheckedAccount<'info>,
}

impl<'info> Access<'info> {
    fn check(&self, subject: &Pubkey) -> Result<()> {
        let (expected, _) =
            Pubkey::find_program_address(&[PERMISSION_SEED, subject.as_ref()], &PERMISSION_PROGRAM_ID);
        require_keys_eq!(self.permission.key(), expected, UncrossError::WrongAccount);
        Ok(())
    }

    pub fn create(&self, subject: AccountInfo<'info>, members: Vec<Member>, seeds: &[&[u8]]) -> Result<()> {
        self.check(subject.key)?;
        CreateEphemeralPermissionCpi {
            payer: subject.clone(),
            permissioned_account: subject,
            permission: self.permission.to_account_info(),
            vault: self.ephemeral_vault.to_account_info(),
            magic_program: self.magic.to_account_info(),
            permission_program: self.permission_program.to_account_info(),
            args: EphemeralMembersArgs { is_private: true, members },
        }
        .invoke_signed(&[seeds])?;
        Ok(())
    }

    pub fn close(&self, subject: AccountInfo<'info>, seeds: &[&[u8]]) -> Result<()> {
        self.check(subject.key)?;
        CloseEphemeralPermissionCpi {
            payer: subject.clone(),
            authority: subject.clone(),
            permissioned_account: subject,
            permission: self.permission.to_account_info(),
            vault: self.ephemeral_vault.to_account_info(),
            magic_program: self.magic.to_account_info(),
            permission_program: self.permission_program.to_account_info(),
            authority_is_signer: false,
        }
        .invoke_signed(&[seeds])?;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct SealBook<'info> {
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
    pub access: Access<'info>,
}

#[derive(Accounts)]
pub struct SealSeat<'info> {
    #[account(mut)]
    pub seat: Account<'info, Seat>,
    pub access: Access<'info>,
}
