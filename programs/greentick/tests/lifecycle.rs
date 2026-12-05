use anchor_lang::{
    prelude::*,
    solana_program::instruction::{AccountMeta, Instruction},
    InstructionData, ToAccountMetas,
};
use greentick::{accounts, instruction, Milestone, COLLATERAL_MINT, ID, NO, PM_AMM, YES};
use litesvm::LiteSVM;
use solana_account::Account;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_keypair::Keypair;
use solana_message::{Message, VersionedMessage};
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;
use std::path::PathBuf;

const TOKEN: Pubkey = pubkey!("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const METADATA: Pubkey = pubkey!("metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s");
const DAO: Pubkey = pubkey!("4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph");
const CLOSE: i64 = 1600;
const DEADLINE: i64 = 1900;

fn clock(svm: &mut LiteSVM, time: i64) {
    let mut clock = svm.get_sysvar::<Clock>();
    clock.unix_timestamp = time;
    svm.set_sysvar(&clock);
}

fn runtime() -> LiteSVM {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target");
    let mut svm = LiteSVM::new();
    for (id, name) in [
        (ID, "deploy/greentick.so"),
        (PM_AMM, "fixtures/greentick-predict.so"),
        (METADATA, "fixtures/greentick-metadata.so"),
    ] {
        svm.add_program_from_file(id, root.join(name))
            .unwrap_or_else(|error| panic!("{name}: {error:?}"));
    }
    let mut mint = vec![0; 82];
    mint[36..44].copy_from_slice(&1_000_000_000u64.to_le_bytes());
    mint[44] = 6;
    mint[45] = 1;
    svm.set_account(
        COLLATERAL_MINT,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(mint.len()),
            data: mint,
            owner: TOKEN,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
    clock(&mut svm, 1000);
    svm
}

fn funded_wallet(svm: &mut LiteSVM) -> Keypair {
    let key = Keypair::new();
    svm.airdrop(&key.pubkey(), 3_000_000_000).unwrap();
    key
}

fn token_account(svm: &mut LiteSVM, mint: Pubkey, owner: Pubkey, amount: u64) -> Pubkey {
    let key = Pubkey::new_unique();
    let mut data = vec![0; 165];
    data[0..32].copy_from_slice(mint.as_ref());
    data[32..64].copy_from_slice(owner.as_ref());
    data[64..72].copy_from_slice(&amount.to_le_bytes());
    data[108] = 1;
    svm.set_account(
        key,
        Account {
            lamports: svm.minimum_balance_for_rent_exemption(data.len()),
            data,
            owner: TOKEN,
            executable: false,
            rent_epoch: 0,
        },
    )
    .unwrap();
    key
}

fn token_balance(svm: &LiteSVM, key: Pubkey) -> u64 {
    u64::from_le_bytes(
        svm.get_account(&key).unwrap().data[64..72]
            .try_into()
            .unwrap(),
    )
}

fn send(
    svm: &mut LiteSVM,
    payer: &Keypair,
    instructions: &[Instruction],
) -> litesvm::types::TransactionResult {
    svm.expire_blockhash();
    let tx = VersionedTransaction::try_new(
        VersionedMessage::Legacy(Message::new_with_blockhash(
            instructions,
            Some(&payer.pubkey()),
            &svm.latest_blockhash(),
        )),
        &[payer],
    )
    .unwrap();
    let bytes = wincode::serialize(&tx).unwrap().len();
    assert!(bytes <= 1232, "legacy transaction is {bytes} bytes");
    svm.send_transaction(tx)
}

fn pda(program: Pubkey, seed: &[u8], key: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[seed, key.as_ref()], &program).0
}
fn metadata(mint: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"metadata", METADATA.as_ref(), mint.as_ref()], &METADATA).0
}

struct Market {
    rule: Pubkey,
    market: Pubkey,
    authority: Pubkey,
    vault: Pubkey,
    yes: Pubkey,
    no: Pubkey,
}

fn bootstrap(svm: &mut LiteSVM, organizer: &Keypair, reviewers: [Pubkey; 3]) -> Market {
    let market_id = 42u64;
    let market = Pubkey::find_program_address(&[b"market", &market_id.to_le_bytes()], &PM_AMM).0;
    let rule = pda(ID, b"milestone", market);
    let authority = pda(ID, b"authority", rule);
    let yes = pda(PM_AMM, b"yes_mint", market);
    let no = pda(PM_AMM, b"no_mint", market);
    let vault = pda(PM_AMM, b"vault", market);
    let user_collateral = token_account(svm, COLLATERAL_MINT, organizer.pubkey(), 100_000_000);
    let lp_position = Pubkey::find_program_address(
        &[b"lp", market.as_ref(), organizer.pubkey().as_ref()],
        &PM_AMM,
    )
    .0;
    let create = Instruction {
        program_id: ID,
        accounts: accounts::CreateMilestone {
            organizer: organizer.pubkey(),
            rule,
            authority,
            pm_amm: PM_AMM,
            market,
            collateral_mint: COLLATERAL_MINT,
            yes_mint: yes,
            no_mint: no,
            vault,
            yes_metadata: metadata(yes),
            no_metadata: metadata(no),
            token_metadata_program: METADATA,
            system_program: anchor_lang::system_program::ID,
            token_program: TOKEN,
            rent: pubkey!("SysvarRent111111111111111111111111111111111"),
            instructions: solana_instructions_sysvar::ID,
        }
        .to_account_metas(None),
        data: instruction::CreateMilestone {
            market_id,
            trading_close: CLOSE,
            review_deadline: DEADLINE,
            title: "Verify GreenTick on mobile".into(),
            criterion: "Two reviewers confirm a mobile user can forecast and recover a receipt."
                .into(),
            reviewers,
            authority_funding: 90_000_000,
        }
        .data(),
    };

    let mut seed_data = vec![245, 99, 59, 25, 151, 71, 233, 249];
    seed_data.extend(50_000_000u64.to_le_bytes());
    let seed = Instruction {
        program_id: PM_AMM,
        accounts: vec![
            AccountMeta::new(organizer.pubkey(), true),
            AccountMeta::new(market, false),
            AccountMeta::new_readonly(COLLATERAL_MINT, false),
            AccountMeta::new(vault, false),
            AccountMeta::new(user_collateral, false),
            AccountMeta::new(lp_position, false),
            AccountMeta::new_readonly(anchor_lang::system_program::ID, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
        data: seed_data,
    };
    let units = ComputeBudgetInstruction::set_compute_unit_limit(1_400_000);
    assert!(send(svm, organizer, &[units.clone(), create.clone()]).is_err());
    assert!(svm.get_account(&rule).is_none());
    let mut too_large = seed.clone();
    too_large.data[8..].copy_from_slice(&101_000_000u64.to_le_bytes());
    assert!(send(svm, organizer, &[units.clone(), create.clone(), too_large]).is_err());
    assert!(svm.get_account(&rule).is_none());
    assert!(svm.get_account(&market).is_none());
    assert_eq!(token_balance(svm, user_collateral), 100_000_000);
    let launch = send(svm, organizer, &[units, create, seed]).expect("bound atomic launch");
    eprintln!(
        "Launch consumed {} compute units",
        launch.compute_units_consumed
    );
    assert_eq!(token_balance(svm, vault), 50_000_000);
    assert_eq!(token_balance(svm, user_collateral), 50_000_000);
    assert_eq!(svm.get_balance(&authority).unwrap_or_default(), 0);
    Market {
        rule,
        market,
        authority,
        vault,
        yes,
        no,
    }
}

fn attest(market: &Market, signer: &Keypair) -> Instruction {
    Instruction {
        program_id: ID,
        accounts: accounts::Attest {
            reviewer: signer.pubkey(),
            rule: market.rule,
        }
        .to_account_metas(None),
        data: instruction::Attest {
            evidence: "https://example.com/evidence".into(),
        }
        .data(),
    }
}

fn settle(market: &Market) -> Instruction {
    Instruction {
        program_id: ID,
        accounts: accounts::Settle {
            rule: market.rule,
            authority: market.authority,
            pm_amm: PM_AMM,
            market: market.market,
        }
        .to_account_metas(None),
        data: instruction::Settle {}.data(),
    }
}

fn outcome(svm: &LiteSVM, market: &Market) -> u8 {
    Milestone::try_deserialize(&mut svm.get_account(&market.rule).unwrap().data.as_slice())
        .unwrap()
        .outcome
}

#[test]
fn real_devnet_binaries_launch_trade_approve_settle_and_claim() {
    let mut svm = runtime();
    let organizer = funded_wallet(&mut svm);
    let reviewer = funded_wallet(&mut svm);
    let reviewer_two = funded_wallet(&mut svm);
    let reviewer_three = funded_wallet(&mut svm);
    let trader = funded_wallet(&mut svm);
    let market = bootstrap(
        &mut svm,
        &organizer,
        [
            reviewer.pubkey(),
            reviewer_two.pubkey(),
            reviewer_three.pubkey(),
        ],
    );
    let collateral = token_account(&mut svm, COLLATERAL_MINT, trader.pubkey(), 10_000_000);
    let yes = token_account(&mut svm, market.yes, trader.pubkey(), 0);
    let no = token_account(&mut svm, market.no, trader.pubkey(), 0);
    let creator = token_account(&mut svm, COLLATERAL_MINT, market.authority, 0);
    let dao = token_account(&mut svm, COLLATERAL_MINT, DAO, 0);
    let mut data = vec![248, 198, 158, 145, 225, 117, 135, 200, 0];
    data.extend(5_000_000u64.to_le_bytes());
    data.extend(1u64.to_le_bytes());
    let swap = Instruction {
        program_id: PM_AMM,
        accounts: vec![
            AccountMeta::new(trader.pubkey(), true),
            AccountMeta::new(market.market, false),
            AccountMeta::new_readonly(COLLATERAL_MINT, false),
            AccountMeta::new(market.yes, false),
            AccountMeta::new(market.no, false),
            AccountMeta::new(market.vault, false),
            AccountMeta::new(collateral, false),
            AccountMeta::new(yes, false),
            AccountMeta::new(no, false),
            AccountMeta::new(dao, false),
            AccountMeta::new(creator, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
        data,
    };
    send(
        &mut svm,
        &trader,
        &[
            ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            swap,
        ],
    )
    .unwrap();
    assert_eq!(token_balance(&svm, collateral), 5_000_000);
    assert_eq!(token_balance(&svm, dao), 50_000);
    assert_eq!(token_balance(&svm, creator), 50_000);
    let tokens = token_balance(&svm, yes);
    assert!(tokens > 0);

    clock(&mut svm, CLOSE - 1);
    assert!(send(&mut svm, &reviewer, &[attest(&market, &reviewer)]).is_err());
    clock(&mut svm, CLOSE);
    assert!(send(&mut svm, &organizer, &[attest(&market, &organizer)]).is_err());
    send(&mut svm, &reviewer, &[attest(&market, &reviewer)]).unwrap();
    assert!(send(&mut svm, &reviewer, &[attest(&market, &reviewer)]).is_err());
    assert!(send(&mut svm, &trader, &[settle(&market)]).is_err());
    send(&mut svm, &reviewer_two, &[attest(&market, &reviewer_two)]).unwrap();
    let mut wrong_market = settle(&market);
    wrong_market.accounts[3].pubkey = Pubkey::new_unique();
    assert!(send(&mut svm, &trader, &[wrong_market]).is_err());
    let settlement = send(
        &mut svm,
        &trader,
        &[
            ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            settle(&market),
        ],
    )
    .unwrap();
    eprintln!(
        "Settlement consumed {} compute units",
        settlement.compute_units_consumed
    );
    assert_eq!(outcome(&svm, &market), YES);
    assert!(send(&mut svm, &trader, &[settle(&market)]).is_err());

    let mut claim_data = vec![161, 215, 24, 59, 14, 236, 242, 221];
    claim_data.extend(tokens.to_le_bytes());
    send(
        &mut svm,
        &trader,
        &[Instruction {
            program_id: PM_AMM,
            accounts: vec![
                AccountMeta::new(trader.pubkey(), true),
                AccountMeta::new_readonly(market.market, false),
                AccountMeta::new_readonly(COLLATERAL_MINT, false),
                AccountMeta::new(market.yes, false),
                AccountMeta::new(market.no, false),
                AccountMeta::new(market.vault, false),
                AccountMeta::new(yes, false),
                AccountMeta::new(no, false),
                AccountMeta::new(collateral, false),
                AccountMeta::new_readonly(TOKEN, false),
            ],
            data: claim_data,
        }],
    )
    .unwrap();
    assert_eq!(token_balance(&svm, collateral), 5_000_000 + tokens);
}

#[test]
fn missed_deadline_closes_review_and_allows_permissionless_no() {
    let mut svm = runtime();
    let organizer = funded_wallet(&mut svm);
    let reviewer = funded_wallet(&mut svm);
    let market = bootstrap(
        &mut svm,
        &organizer,
        [
            reviewer.pubkey(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        ],
    );
    clock(&mut svm, DEADLINE - 1);
    assert!(send(&mut svm, &reviewer, &[settle(&market)]).is_err());
    clock(&mut svm, DEADLINE);
    assert!(send(&mut svm, &reviewer, &[attest(&market, &reviewer)]).is_err());
    send(
        &mut svm,
        &reviewer,
        &[
            ComputeBudgetInstruction::set_compute_unit_limit(1_400_000),
            settle(&market),
        ],
    )
    .unwrap();
    assert_eq!(outcome(&svm, &market), NO);
}
