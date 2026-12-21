use crate::error::UncrossError;
use crate::round::required_lock;
use crate::state::*;
use anchor_lang::prelude::*;

/// Seals an order for the next bell. It replaces any order the seat already has waiting.
pub fn place_order(ctx: Context<Trade>, side: u8, limit: u8, qty: u32) -> Result<()> {
    require!(side == UP || side == DOWN, UncrossError::BadSide);
    require!((1..=99).contains(&limit), UncrossError::BadLimit);
    require!((1..=MAX_ORDER).contains(&qty), UncrossError::BadSize);
    let key = ctx.accounts.seat.key();
    let seat = &mut ctx.accounts.seat;
    seat.trader(&ctx.accounts.signer)?;
    require!(seat.sealed, UncrossError::NotSealed);

    let mut m = ctx.accounts.market.load_mut()?;
    let mut b = ctx.accounts.book.load_mut()?;
    require!(m.phase == phase::OPEN, UncrossError::Closed);
    require!(Clock::get()?.unix_timestamp < m.lock_ts, UncrossError::Closed);

    let i = b.find_or_add(&key)?;
    let opposite = if side == UP { b.entries[i].down } else { b.entries[i].up };
    let need = required_lock(qty, limit, opposite, m.params.fee_bps);

    // Everything owed to the trader is available for this order.
    collect(seat, &mut b, i)?;
    seat.balance = seat.balance.checked_sub(need).ok_or(UncrossError::InsufficientBalance)?;
    b.total_in += need;
    let e = &mut b.entries[i];
    if e.order_qty == 0 {
        m.sealed_orders += 1;
    }
    e.lock = need;
    e.order_qty = qty;
    e.order_limit = limit;
    e.order_side = side;
    seat.refresh(m.id, Some(e));
    Ok(())
}

pub fn cancel_order(ctx: Context<Trade>) -> Result<()> {
    let key = ctx.accounts.seat.key();
    let seat = &mut ctx.accounts.seat;
    seat.trader(&ctx.accounts.signer)?;
    let mut m = ctx.accounts.market.load_mut()?;
    let mut b = ctx.accounts.book.load_mut()?;
    let i = b.find(&key).ok_or(UncrossError::NoOrder)?;
    require!(b.entries[i].order_qty > 0, UncrossError::NoOrder);
    collect(seat, &mut b, i)?;
    b.entries[i].order_qty = 0;
    m.sealed_orders = m.sealed_orders.saturating_sub(1);
    seat.refresh(m.id, Some(&b.entries[i]));
    Ok(())
}

/// Copies a trader's line out of the book into their own seat and pays out what they are owed.
/// Anyone may call it, since money only ever moves to its owner.
pub fn sync_seat(ctx: Context<Sync>) -> Result<()> {
    let key = ctx.accounts.seat.key();
    let seat = &mut ctx.accounts.seat;
    let m = ctx.accounts.market.load()?;
    let mut b = ctx.accounts.book.load_mut()?;
    let Some(i) = b.find(&key) else {
        seat.refresh(m.id, None);
        return Ok(());
    };
    seat.balance = seat.balance.checked_add(b.entries[i].credit).ok_or(UncrossError::Overflow)?;
    b.total_out += b.entries[i].credit;
    b.entries[i].credit = 0;
    if b.entries[i].is_settled() && b.entries[i].spent == 0 {
        // Keep the last fill and result in the seat, and give the line back.
        seat.refresh(m.id, Some(&b.entries[i]));
        seat.open_mask &= !(1 << m.id);
        b.entries[i] = bytemuck::Zeroable::zeroed();
    } else {
        seat.refresh(m.id, Some(&b.entries[i]));
    }
    Ok(())
}

/// Tops a broke seat back up with test money that was set aside when the market opened.
pub fn rebuy(ctx: Context<Rebuy>) -> Result<()> {
    let seat = &mut ctx.accounts.seat;
    seat.trader(&ctx.accounts.signer)?;
    require!(seat.open_mask == 0, UncrossError::PositionOpen);
    require!(seat.balance < 25 * DOLLAR, UncrossError::FaucetOff);
    let mut b = ctx.accounts.book.load_mut()?;
    let grant = 1_000 * DOLLAR;
    b.reserve = b.reserve.checked_sub(grant).ok_or(UncrossError::FaucetOff)?;
    b.total_out += grant;
    seat.balance += grant;
    seat.deposited += grant;
    Ok(())
}

/// Moves free money and the old order's lock from the book to the seat.
fn collect(seat: &mut Seat, b: &mut Book, i: usize) -> Result<()> {
    let e = &mut b.entries[i];
    let amount = e.credit + e.lock;
    e.credit = 0;
    e.lock = 0;
    b.total_out += amount;
    seat.balance = seat.balance.checked_add(amount).ok_or(UncrossError::Overflow)?;
    Ok(())
}

impl Seat {
    fn refresh(&mut self, market: u8, entry: Option<&Entry>) {
        match entry {
            Some(e) => {
                self.views[market as usize] = e.view();
                self.open_mask |= 1 << market;
            }
            None => {
                // The line was recycled after a settled round. Only the open amounts are stale.
                let v = &mut self.views[market as usize];
                (v.up, v.down, v.order_qty, v.spent) = (0, 0, 0, 0);
                self.open_mask &= !(1 << market);
            }
        }
    }
}

#[derive(Accounts)]
pub struct Trade<'info> {
    pub signer: Signer<'info>,
    #[account(mut)]
    pub seat: Account<'info, Seat>,
    #[account(mut, has_one = book @ UncrossError::WrongAccount)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
}

#[derive(Accounts)]
pub struct Sync<'info> {
    #[account(mut)]
    pub seat: Account<'info, Seat>,
    #[account(has_one = book @ UncrossError::WrongAccount)]
    pub market: AccountLoader<'info, Market>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
}

#[derive(Accounts)]
pub struct Rebuy<'info> {
    pub signer: Signer<'info>,
    #[account(mut)]
    pub seat: Account<'info, Seat>,
    #[account(mut)]
    pub book: AccountLoader<'info, Book>,
}
