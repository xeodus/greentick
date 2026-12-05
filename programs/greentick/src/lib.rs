use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{get_stack_height, AccountMeta, Instruction, TRANSACTION_LEVEL_STACK_HEIGHT},
        program::invoke_signed,
    },
    system_program::{self, Transfer},
};
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};

include!(concat!(env!("OUT_DIR"), "/deployment.rs"));

const TOKEN_PROGRAM: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const INITIALIZE: [u8; 8] = [35, 35, 189, 193, 155, 48, 170, 203];
const DEPOSIT: [u8; 8] = [245, 99, 59, 25, 151, 71, 233, 249];
const RESOLVE: [u8; 8] = [155, 23, 80, 173, 46, 74, 23, 239];
const MAX_PAYER_FUNDING: u64 = 1_000_000_000;

pub const PENDING: u8 = 0;
pub const YES: u8 = 1;
pub const NO: u8 = 2;

#[program]
pub mod greentick {
    use super::*;

    pub fn create_milestone(
        ctx: Context<CreateMilestone>,
        market_id: u64,
        trading_close: i64,
        review_deadline: i64,
        title: String,
        criterion: String,
        reviewers: [Pubkey; 3],
        authority_funding: u64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        require!(
            trading_close > now.saturating_add(300) && review_deadline > trading_close,
            DemoError::InvalidWindow
        );
        require!(
            !title.trim().is_empty()
                && title.len() <= 64
                && !criterion.trim().is_empty()
                && criterion.len() <= 240,
            DemoError::InvalidText
        );
        require!(
            reviewers.iter().all(|key| *key != Pubkey::default())
                && reviewers[0] != reviewers[1]
                && reviewers[0] != reviewers[2]
                && reviewers[1] != reviewers[2],
            DemoError::InvalidReviewers
        );
        require!(
            authority_funding > 0 && authority_funding <= MAX_PAYER_FUNDING,
            DemoError::Funding
        );
        let a = &ctx.accounts;
        require_next_seed(
            &a.instructions.to_account_info(),
            a.organizer.key(),
            a.market.key(),
            a.vault.key(),
        )?;

        let initial_authority_balance = a.authority.lamports();
        system_program::transfer(
            CpiContext::new(
                a.system_program.key(),
                Transfer {
                    from: a.organizer.to_account_info(),
                    to: a.authority.to_account_info(),
                },
            ),
            authority_funding,
        )?;

        let rule_key = a.rule.key();
        let bump = [ctx.bumps.authority];
        let signer: &[&[u8]] = &[b"authority", rule_key.as_ref(), &bump];
        let infos = [
            a.authority.to_account_info(),
            a.market.to_account_info(),
            a.collateral_mint.to_account_info(),
            a.yes_mint.to_account_info(),
            a.no_mint.to_account_info(),
            a.vault.to_account_info(),
            a.yes_metadata.to_account_info(),
            a.no_metadata.to_account_info(),
            a.token_metadata_program.to_account_info(),
            a.system_program.to_account_info(),
            a.token_program.to_account_info(),
            a.rent.to_account_info(),
        ];
        let metas = infos
            .iter()
            .enumerate()
            .map(|(index, info)| {
                if info.is_writable && !matches!(index, 2 | 8..=11) {
                    AccountMeta::new(*info.key, index == 0)
                } else {
                    AccountMeta::new_readonly(*info.key, false)
                }
            })
            .collect();
        let mut data = INITIALIZE.to_vec();
        (market_id, trading_close, &title, 5000u16).serialize(&mut data)?;
        invoke_signed(
            &Instruction {
                program_id: PM_AMM,
                accounts: metas,
                data,
            },
            &infos,
            &[signer],
        )?;

        let unused_funding = a
            .authority
            .lamports()
            .saturating_sub(initial_authority_balance);
        if unused_funding > 0 {
            system_program::transfer(
                CpiContext::new_with_signer(
                    a.system_program.key(),
                    Transfer {
                        from: a.authority.to_account_info(),
                        to: a.organizer.to_account_info(),
                    },
                    &[signer],
                ),
                unused_funding,
            )?;
        }

        ctx.accounts.rule.set_inner(Milestone {
            organizer: a.organizer.key(),
            market: a.market.key(),
            reviewers,
            trading_close,
            review_deadline,
            title,
            criterion,
            approvals: Default::default(),
            outcome: PENDING,
        });
        Ok(())
    }

    pub fn attest(ctx: Context<Attest>, evidence: String) -> Result<()> {
        let rule = &mut ctx.accounts.rule;
        let reviewer = ctx.accounts.reviewer.key();
        let now = Clock::get()?.unix_timestamp;
        require!(rule.outcome == PENDING, DemoError::AlreadySettled);
        require!(
            now >= rule.trading_close && now < rule.review_deadline,
            DemoError::ReviewClosed
        );

        let index = rule
            .reviewers
            .iter()
            .position(|key| *key == reviewer)
            .ok_or(DemoError::UnknownReviewer)?;
        require!(rule.approvals[index].is_empty(), DemoError::AlreadyApproved);
        require!(
            evidence.len() <= 192
                && evidence
                    .strip_prefix("https://")
                    .is_some_and(|url| !url.is_empty())
                && !evidence.chars().any(char::is_whitespace)
                && !evidence.chars().any(char::is_control),
            DemoError::InvalidEvidence
        );
        rule.approvals[index] = evidence;
        Ok(())
    }

    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        let a = ctx.accounts;
        require!(a.rule.outcome == PENDING, DemoError::AlreadySettled);
        let outcome = a.rule.outcome_at(Clock::get()?.unix_timestamp)?;
        let mut data = RESOLVE.to_vec();
        data.push(if outcome == YES { 0 } else { 1 });

        let rule_key = a.rule.key();
        let bump = [ctx.bumps.authority];
        let signer: &[&[u8]] = &[b"authority", rule_key.as_ref(), &bump];
        invoke_signed(
            &Instruction {
                program_id: PM_AMM,
                accounts: vec![
                    AccountMeta::new_readonly(a.authority.key(), true),
                    AccountMeta::new(a.market.key(), false),
                ],
                data,
            },
            &[a.authority.to_account_info(), a.market.to_account_info()],
            &[signer],
        )?;
        a.rule.outcome = outcome;
        Ok(())
    }
}

/// A successful launch must be immediately followed by the organizer's real
/// liquidity deposit. If the upstream deposit fails, both instructions revert.
fn require_next_seed(
    sysvar: &AccountInfo,
    organizer: Pubkey,
    market: Pubkey,
    vault: Pubkey,
) -> Result<()> {
    require_eq!(
        get_stack_height(),
        TRANSACTION_LEVEL_STACK_HEIGHT,
        DemoError::SeedRequired
    );
    let index = usize::from(load_current_index_checked(sysvar)?);
    let seed = load_instruction_at_checked(index + 1, sysvar)
        .map_err(|_| error!(DemoError::SeedRequired))?;
    require!(
        seed.program_id == PM_AMM
            && seed.data.len() == 16
            && seed.data.starts_with(&DEPOSIT)
            && seed.accounts.len() == 8
            && seed.accounts[0].pubkey == organizer
            && seed.accounts[0].is_signer
            && seed.accounts[1].pubkey == market
            && seed.accounts[2].pubkey == COLLATERAL_MINT
            && seed.accounts[3].pubkey == vault,
        DemoError::SeedRequired
    );
    Ok(())
}

#[account]
#[derive(InitSpace)]
pub struct Milestone {
    pub organizer: Pubkey,
    pub market: Pubkey,
    pub reviewers: [Pubkey; 3],
    pub trading_close: i64,
    pub review_deadline: i64,
    #[max_len(64)]
    pub title: String,
    #[max_len(240)]
    pub criterion: String,
    #[max_len(192)]
    pub approvals: [String; 3],
    pub outcome: u8,
}

impl Milestone {
    pub fn outcome_at(&self, now: i64) -> Result<u8> {
        require!(now >= self.trading_close, DemoError::TradingOpen);
        if self
            .approvals
            .iter()
            .filter(|approval| !approval.is_empty())
            .count()
            >= 2
        {
            return Ok(YES);
        }
        require!(now >= self.review_deadline, DemoError::WaitingForReview);
        Ok(NO)
    }
}

#[derive(Accounts)]
#[instruction(market_id: u64)]
pub struct CreateMilestone<'info> {
    #[account(mut)]
    pub organizer: Signer<'info>,
    #[account(init, payer = organizer, space = 8 + Milestone::INIT_SPACE,
        seeds = [b"milestone", market.key().as_ref()], bump)]
    pub rule: Account<'info, Milestone>,
    #[account(mut, seeds = [b"authority", rule.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    /// CHECK: Executable ID pinned to the deployed integration.
    #[account(address = PM_AMM, executable)]
    pub pm_amm: UncheckedAccount<'info>,
    /// CHECK: Created by PREDICT, which also validates its canonical address.
    #[account(mut, seeds = [b"market", &market_id.to_le_bytes()], bump, seeds::program = PM_AMM)]
    pub market: UncheckedAccount<'info>,
    /// CHECK: PREDICT validates mint ownership/layout, and GreenTick pins the mint.
    #[account(address = COLLATERAL_MINT)]
    pub collateral_mint: UncheckedAccount<'info>,
    /// CHECK: PREDICT validates and creates this PDA.
    #[account(mut)]
    pub yes_mint: UncheckedAccount<'info>,
    /// CHECK: PREDICT validates and creates this PDA.
    #[account(mut)]
    pub no_mint: UncheckedAccount<'info>,
    /// CHECK: PREDICT validates and creates this PDA.
    #[account(mut)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: Metaplex validates its canonical metadata PDA during creation.
    #[account(mut)]
    pub yes_metadata: UncheckedAccount<'info>,
    /// CHECK: Metaplex validates its canonical metadata PDA during creation.
    #[account(mut)]
    pub no_metadata: UncheckedAccount<'info>,
    /// CHECK: Canonical executable Metaplex program.
    #[account(address = METADATA_PROGRAM, executable)]
    pub token_metadata_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    /// CHECK: Canonical executable SPL Token program.
    #[account(address = TOKEN_PROGRAM, executable)]
    pub token_program: UncheckedAccount<'info>,
    pub rent: Sysvar<'info, Rent>,
    /// CHECK: The Instructions sysvar is read through its checked deserializer.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions: UncheckedAccount<'info>,
}

#[derive(Accounts)]
pub struct Attest<'info> {
    pub reviewer: Signer<'info>,
    #[account(mut, seeds = [b"milestone", rule.market.as_ref()], bump)]
    pub rule: Account<'info, Milestone>,
}

#[derive(Accounts)]
pub struct Settle<'info> {
    #[account(mut, has_one = market, seeds = [b"milestone", market.key().as_ref()], bump)]
    pub rule: Account<'info, Milestone>,
    #[account(seeds = [b"authority", rule.key().as_ref()], bump)]
    pub authority: SystemAccount<'info>,
    /// CHECK: Executable ID pinned to the deployed integration.
    #[account(address = PM_AMM, executable)]
    pub pm_amm: UncheckedAccount<'info>,
    /// CHECK: Bound to the rule above; PREDICT validates authority and state.
    #[account(mut, owner = PM_AMM)]
    pub market: UncheckedAccount<'info>,
}

#[error_code]
pub enum DemoError {
    #[msg("The review deadline must follow trading close, and trading must run for more than five minutes.")]
    InvalidWindow,
    #[msg("Enter a title and acceptance criterion within their byte limits.")]
    InvalidText,
    #[msg("Choose three distinct reviewer wallets.")]
    InvalidReviewers,
    #[msg("Market authority funding is outside the supported range.")]
    Funding,
    #[msg("Market creation must be followed by the organizer's liquidity deposit in the same transaction.")]
    SeedRequired,
    #[msg("The market has settled.")]
    AlreadySettled,
    #[msg("Approvals are accepted only during the review window.")]
    ReviewClosed,
    #[msg("This wallet is not a reviewer on this market.")]
    UnknownReviewer,
    #[msg("This reviewer has already approved.")]
    AlreadyApproved,
    #[msg("Provide a public HTTPS evidence link under 193 bytes.")]
    InvalidEvidence,
    #[msg("Trading is still open.")]
    TradingOpen,
    #[msg("Wait for two approvals or the review deadline.")]
    WaitingForReview,
}
