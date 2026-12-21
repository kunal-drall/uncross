use anchor_lang::prelude::*;

#[error_code]
pub enum UncrossError {
    #[msg("Trading is closed right now")]
    Closed,
    #[msg("This market is paused")]
    Halted,
    #[msg("Limit must be between 1 and 99 cents")]
    BadLimit,
    #[msg("Order size is out of range")]
    BadSize,
    #[msg("Side must be up or down")]
    BadSide,
    #[msg("Not enough balance for this order")]
    InsufficientBalance,
    #[msg("The book is full, try the next round")]
    BookFull,
    #[msg("There is no sealed order to cancel")]
    NoOrder,
    #[msg("This key may not trade for that seat")]
    NotAuthorized,
    #[msg("The seat must be sealed before it can trade")]
    NotSealed,
    #[msg("Finish open positions first")]
    PositionOpen,
    #[msg("The account does not match this market")]
    WrongAccount,
    #[msg("The price feed is not usable")]
    BadOracle,
    #[msg("Accounting does not balance")]
    Insolvent,
    #[msg("Not available on this deployment")]
    FaucetOff,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Parameters are out of range")]
    BadParams,
    #[msg("Unexpected randomness")]
    UnexpectedRandomness,
}
